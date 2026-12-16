// `killSessions` is what the session-memory panel and project deletion use to end a session on a
// HOST by name. It is the only leg of that kill nothing else covers: the argv builders are pinned in
// core/remote-ssh/control-master.test.ts, but "the manager actually runs every argv the builder
// returned" lives here — and a mutation that fired only the first socket survived the whole suite
// until this file existed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/nodeterm-test' },
  ipcMain: { handle: () => undefined, on: () => undefined }
}))

import { SshProjectManager } from './ssh-project'
import { remoteTmuxPathPrologue } from '../../shared/ssh'
import { SESSION_SOCKET_REF, sessionSocketProbe } from '../../core/remote-ssh/control-master'
import { initPlatform, resetPlatformForTests } from '../../core/platform'
import { fakePlatform } from '../../core/platform-fake'
import { pendingRemoteKillsFor, readPendingRemoteKills } from '../../core/pending-remote-kills'

/** The PATH-append prologue every remote tmux line now starts with (issue #449). */
const TP = remoteTmuxPathPrologue()

const conn = { host: 'h.example.com', user: 'deploy', port: 22 }

/** A manager with one connected project and a recording runner. `conns` is private; a test is the
 *  one caller allowed to seed it, since `connect()` would need a real ssh. */
function managerWithConn(): { mgr: SshProjectManager; runs: string[][] } {
  const runs: string[][] = []
  const run = async (args: string[]): Promise<{ code: number; stdout: string }> => {
    runs.push(args)
    // tmux exits non-zero with "can't find session" on whichever socket does not hold it. The
    // contract is best-effort, so a rejection must not stop the sibling kill.
    if (args.at(-1)?.includes('node-terminal')) throw new Error("can't find session")
    return { code: 0, stdout: '' }
  }
  const mgr = new SshProjectManager({ run } as never)
  ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
    conn,
    controlPath: '/s.sock',
    master: { kill: () => undefined }
  })
  return { mgr, runs }
}

const commands = (runs: string[][]): string[] => runs.map((r) => r.at(-1)!).sort()
const PROBED_KILL = `${TP}${sessionSocketProbe('nt-abc')}tmux -L ${SESSION_SOCKET_REF} kill-session -t '=nt-abc'`

// Every test here can end in a recorded debt, so each one gets its own data dir.
let dataDir: string
beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-kill-'))
  initPlatform(fakePlatform({ userDataDir: dataDir }))
})
afterEach(async () => {
  resetPlatformForTests()
  await fs.rm(dataDir, { recursive: true, force: true })
})

describe('SshProjectManager.killSessions', () => {
  it('kills the name on EVERY tmux socket when the caller opts in', async () => {
    // The session-memory sweep lists both sockets, so its rows can come off either — including
    // the legacy `nodeterm-rmt` a pre-unification build left sessions on. A kill aimed at one
    // socket left every row off the other running, after a confirm that said otherwise.
    const { mgr, runs } = managerWithConn()
    await mgr.killSessions('p1', ['abc'], { everySocket: true })
    expect(commands(runs)).toEqual([
      `${TP}tmux -L node-terminal kill-session -t '=nt-abc'`,
      `${TP}tmux -L nodeterm-rmt kill-session -t '=nt-abc'`
    ])
  })

  it('kills ONE session by default: the one the node is attached to, on whichever socket holds it', async () => {
    // Project deletion knows its own nodes. Each lives on the host's `node-terminal` — or, when an
    // older build left it there and it was adopted, on the legacy `nodeterm-rmt`. The host decides
    // (`sessionSocketProbe`); a delete still fires exactly one kill and never fans out.
    const { mgr, runs } = managerWithConn()
    await mgr.killSessions('p1', ['abc'])
    expect(commands(runs)).toEqual([PROBED_KILL])
  })

  it('demands a literal true — the flag comes off the wire', async () => {
    const { mgr, runs } = managerWithConn()
    await mgr.killSessions('p1', ['abc'], { everySocket: 'yes' as unknown as boolean })
    expect(commands(runs)).toEqual([PROBED_KILL])
  })

  it('is best-effort: a socket that refuses does not spare the others', async () => {
    // The `node-terminal` run above throws. `killSessions` must still resolve, and the sibling
    // kill must still have gone out.
    const { mgr, runs } = managerWithConn()
    await expect(mgr.killSessions('p1', ['abc'], { everySocket: true })).resolves.toBeUndefined()
    expect(runs).toHaveLength(2)
  })

  it('covers every id it was given', async () => {
    const { mgr, runs } = managerWithConn()
    await mgr.killSessions('p1', ['a', 'b'], { everySocket: true })
    expect(commands(runs)).toEqual([
      `${TP}tmux -L node-terminal kill-session -t '=nt-a'`,
      `${TP}tmux -L node-terminal kill-session -t '=nt-b'`,
      `${TP}tmux -L nodeterm-rmt kill-session -t '=nt-a'`,
      `${TP}tmux -L nodeterm-rmt kill-session -t '=nt-b'`
    ])
  })

  it('opens no connection for a project with no live master', async () => {
    // No connection ⇒ no ssh to run over, and inventing a run would open a fresh direct connection
    // per id. What it must NOT be is silent: see the debt tests below.
    const { mgr, runs } = managerWithConn()
    await mgr.killSessions('not-connected', ['abc'])
    expect(runs).toEqual([])
  })
})

// Issue #1420. `killSessions` used to `return` when the project had no master and to discard every
// exit status when it had one, so "close project and end its sessions", a project delete and the
// session-memory panel's End all read as done while the host's `nt-<id>` kept running — with no
// record anywhere that a kill was still outstanding.
describe('SshProjectManager.killSessions: a kill that could not be delivered is owed', () => {
  const HOST = 'deploy@h.example.com'

  /** The real runner RESOLVES with an exit code (it never rejects), so this one does too. */
  function manager(
    code: (command: string) => number,
    connected = true
  ): { mgr: SshProjectManager; runs: string[][] } {
    const runs: string[][] = []
    const run = async (args: string[]): Promise<{ code: number; stdout: string }> => {
      runs.push(args)
      return { code: code(args.at(-1) ?? ''), stdout: '' }
    }
    const mgr = new SshProjectManager({ run } as never)
    if (connected)
      (mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
        conn,
        controlPath: '/s.sock',
        master: { kill: () => undefined }
      })
    return { mgr, runs }
  }

  it('records the kill when the project has no live master, keyed by its persisted host', async () => {
    const { mgr, runs } = manager(() => 0, false)
    mgr.setScopeHostKey((scopeId) => (scopeId === 'p1' ? HOST : undefined))

    await mgr.killSessions('p1', ['abc', 'def'])

    expect(runs).toEqual([])
    expect(await pendingRemoteKillsFor(HOST)).toMatchObject([
      { session: 'nt-abc', reason: 'not-connected', projectId: 'p1' },
      { session: 'nt-def', reason: 'not-connected', projectId: 'p1' }
    ])
  })

  it('names the host of a scope it dialed earlier in this run', async () => {
    // A host attachment has no project row to read an endpoint from: the only place its host is
    // written down is the connect that opened it. The dial below fails (there is no ssh here),
    // which is the case that matters — the master is gone and the kill still has to be keyed.
    const { mgr } = manager(() => 0, false)
    await mgr.connect('attached-p9-0badc0de', conn).catch(() => undefined)

    await mgr.killSessions('attached-p9-0badc0de', ['abc'])

    expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-abc'])
  })

  it('a kill the host did not answer is owed, a kill tmux answered is not', async () => {
    // 255 is ssh's own failure (dead master, network gone): the session is almost certainly still
    // running. tmux's 0 (killed) and 1 ("can't find session") are answers and owe nothing.
    const { mgr } = manager((command) =>
      command.includes('nt-gone') ? 1 : command.includes('nt-lost') ? 255 : 0
    )

    await mgr.killSessions('p1', ['killed', 'gone', 'lost'])

    expect(await readPendingRemoteKills()).toMatchObject([
      { hostKey: HOST, session: 'nt-lost', reason: 'delivery-failed', projectId: 'p1' }
    ])
  })

  it('every-socket: one socket that gave no answer leaves the name owed', async () => {
    const { mgr } = manager((command) => (command.includes('nodeterm-rmt') ? 255 : 1))
    await mgr.killSessions('p1', ['abc'], { everySocket: true })
    expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-abc'])
  })

  it('a runner that rejects is a non-answer too', async () => {
    const mgr = new SshProjectManager({
      run: async () => {
        throw new Error('spawn ssh ENOENT')
      }
    } as never)
    ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
      conn,
      controlPath: '/s.sock',
      master: { kill: () => undefined }
    })
    await expect(mgr.killSessions('p1', ['abc'])).resolves.toBeUndefined()
    expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-abc'])
  })

  it('with no way to name the host it records nothing, and still resolves', async () => {
    // A debt is keyed by host. An unknown scope has none, and a guessed key would be a kill aimed
    // at somebody else's machine.
    const { mgr } = manager(() => 0, false)
    await expect(mgr.killSessions('never-seen', ['abc'])).resolves.toBeUndefined()
    expect(await readPendingRemoteKills()).toEqual([])
  })
})
