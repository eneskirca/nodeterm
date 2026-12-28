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
import {
  claimPendingRemoteKill,
  drainPendingRemoteKills,
  pendingRemoteKillsFor,
  readPendingRemoteKills,
  recordPendingRemoteKill
} from '../../core/pending-remote-kills'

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

  // The port is part of where a kill is owed: `user@host` alone can be several machines, one
  // behind each forwarded port, and the debt must wait for the one it was about.
  describe('the debt names the port', () => {
    const OTHER_PORT = { ...conn, port: 2222 }
    const onFile = async (): Promise<Array<{ session: string; port?: number }>> =>
      (await readPendingRemoteKills()).map(({ session, port }) => ({ session, port }))

    it('of the persisted endpoint, when there is no master', async () => {
      const { mgr } = manager(() => 0, false)
      mgr.setScopeHostKey((scopeId) => (scopeId === 'p1' ? { hostKey: HOST, port: 2222 } : undefined))

      await mgr.killSessions('p1', ['abc'])

      expect(await onFile()).toEqual([{ session: 'nt-abc', port: 2222 }])
      // Invisible to a connect on the default port, and to a node starting there.
      expect(await pendingRemoteKillsFor({ hostKey: HOST, port: 22 })).toEqual([])
    })

    it('of the endpoint it dialed, for a scope with no project row', async () => {
      const { mgr } = manager(() => 0, false)
      await mgr.connect('attached-p9-0badc0de', OTHER_PORT).catch(() => undefined)

      await mgr.killSessions('attached-p9-0badc0de', ['abc'])

      expect(await onFile()).toEqual([{ session: 'nt-abc', port: 2222 }])
    })

    it('of the live connection, when the host gave no answer over it', async () => {
      const runs: string[][] = []
      const mgr = new SshProjectManager({
        run: async (args: string[]) => (runs.push(args), { code: 255, stdout: '' })
      } as never)
      ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
        conn: OTHER_PORT,
        controlPath: '/s.sock',
        master: { kill: () => undefined }
      })
      // The persisted answer is not consulted while a master is up: the live one is where the
      // session runs.
      mgr.setScopeHostKey(() => ({ hostKey: HOST, port: 22 }))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

      await mgr.killSessions('p1', ['abc'])

      expect(runs).toHaveLength(1)
      expect(await onFile()).toEqual([{ session: 'nt-abc', port: 2222 }])
      // The log names the endpoint a reader has to look at.
      expect(warn.mock.calls.some(([line]) => String(line).includes(`${HOST}:2222`))).toBe(true)
      warn.mockRestore()
    })

    it('a resolver that still answers with a bare user@host records a host-wide debt, as before', async () => {
      const { mgr } = manager(() => 0, false)
      mgr.setScopeHostKey(() => HOST)

      await mgr.killSessions('p1', ['abc'])

      expect(await onFile()).toEqual([{ session: 'nt-abc', port: undefined }])
    })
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

// Issue #1420, review of PR #1520. A respawn settles its own name before it starts, but that only
// protects it from debts that are ALREADY on file. `killSessions` used to write the debt after its
// kill went unanswered, up to a command timeout later, so a node reopened in between had nothing to
// settle, and the late record then ended its new session at the next connect. The request is now
// reserved and written down BEFORE the kill goes out, and nothing is written after it.
describe('SshProjectManager.killSessions against a respawn of the same name', () => {
  const HOST = 'deploy@h.example.com'
  const owedNames = async (): Promise<string[]> =>
    (await pendingRemoteKillsFor(HOST)).map((e) => e.session)

  /** A connected manager whose commands hang until the test answers them. */
  function hangingManager(): {
    mgr: SshProjectManager
    commands: string[]
    sent: (n: number) => Promise<void>
    answer: (code: number, extra?: { refused: true }) => void
  } {
    const commands: string[] = []
    const pending: Array<(r: { code: number; stdout: string; refused?: boolean }) => void> = []
    const mgr = new SshProjectManager({
      run: (args: string[]) => {
        commands.push(args.at(-1) ?? '')
        return new Promise((resolve) => pending.push(resolve))
      }
    } as never)
    ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
      conn,
      controlPath: '/s.sock',
      master: { kill: () => undefined }
    })
    return {
      mgr,
      commands,
      sent: (n) => vi.waitFor(() => expect(commands.length).toBeGreaterThanOrEqual(n)),
      answer: (code, extra) => pending.splice(0).forEach((resolve) => resolve({ code, stdout: '', ...extra }))
    }
  }
  const settle = (mgr: SshProjectManager): Promise<void> =>
    (mgr as unknown as { settleOwedKills: (id: string) => Promise<void> }).settleOwedKills('p1')

  it('a kill that times out AFTER the respawn settled its name leaves no debt behind', async () => {
    const { mgr, commands, sent, answer } = hangingManager()
    const kill = mgr.killSessions('p1', ['a'])
    await sent(1)
    // The node's own delete gave up first and recorded; the reopened node now settles its name.
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'delivery-failed' })
    const claim = claimPendingRemoteKill(HOST, 'nt-a', async () => false)
    // Give a claim that does NOT wait for the kill every chance to finish first.
    await new Promise((r) => setTimeout(r, 50))
    answer(124)

    await kill
    expect(await claim).toBe('voided')
    expect(await owedNames()).toEqual([])
    commands.length = 0
    await settle(mgr)
    expect(commands).toEqual([]) // the respawned session is not ended by the next connect
  })

  it('a respawn that arrives while the kill is on the wire waits for its answer', async () => {
    const { mgr, sent, answer } = hangingManager()
    const kill = mgr.killSessions('p1', ['a'])
    await sent(1)
    let claimed: string | undefined
    const own = vi.fn(async () => true)
    const claim = claimPendingRemoteKill(HOST, 'nt-a', own).then((r) => (claimed = r))
    await new Promise((r) => setTimeout(r, 50))
    expect(claimed).toBeUndefined() // starting now would put the new session under that kill

    answer(0)
    await Promise.all([kill, claim])
    expect(claimed).toBe('paid')
    expect(own).not.toHaveBeenCalled()
    expect(await owedNames()).toEqual([])
  })

  it('a respawn in the same tick, before anything was sent, waits too', async () => {
    const { mgr, sent, answer } = hangingManager()
    const kill = mgr.killSessions('p1', ['a', 'b'])
    let claimed: string | undefined
    const claim = claimPendingRemoteKill(HOST, 'nt-b', async () => true).then((r) => (claimed = r))
    await sent(2)
    await new Promise((r) => setTimeout(r, 20))
    expect(claimed).toBeUndefined()
    answer(1)
    await Promise.all([kill, claim])
    expect(claimed).toBe('paid')
  })

  it('a respawn after the kill was answered learns the session is gone', async () => {
    // Its cached session list may still show the name; `paid` is what drops that cache.
    const { mgr, sent, answer } = hangingManager()
    const kill = mgr.killSessions('p1', ['a'])
    await sent(1)
    answer(0)
    await kill
    expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => true)).toBe('paid')
  })

  it('a respawn after the kill went unanswered settles the debt it left', async () => {
    const { mgr, sent, answer } = hangingManager()
    const kill = mgr.killSessions('p1', ['a'])
    await sent(1)
    answer(255)
    await kill
    expect(await owedNames()).toEqual(['nt-a'])
    expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => true)).toBe('paid')
    expect(await owedNames()).toEqual([])
  })

  it.each(['killSessions', 'the connect-time payment'])(
    'a respawn that waited for %s learns the host REFUSED it, and the request stays',
    async (sender) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const { mgr, sent, answer } = hangingManager()
      if (sender !== 'killSessions')
        await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      const kill = sender === 'killSessions' ? mgr.killSessions('p1', ['a']) : settle(mgr)
      await sent(1)
      const claim = claimPendingRemoteKill(HOST, 'nt-a', async () => true)
      await new Promise((r) => setTimeout(r, 20))
      answer(255, { refused: true })
      await kill
      expect(await claim).toBe('refused')
      expect(await owedNames()).toEqual(['nt-a'])
      if (sender === 'killSessions') expect(warn).toHaveBeenCalledWith(expect.stringContaining('were refused; owed until'))
      warn.mockRestore()
    }
  )

  it('every-socket: one refused and one unanswered is unanswered, because that one may still land', async () => {
    const runs: string[] = []
    const mgr = new SshProjectManager({
      run: async (args: string[]) => {
        runs.push(args.at(-1) ?? '')
        await new Promise((r) => setTimeout(r, 20))
        return args.at(-1)?.includes('nodeterm-rmt')
          ? { code: 124, stdout: '' }
          : { code: 255, stdout: '', refused: true }
      }
    } as never)
    ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', { conn, controlPath: '/s.sock' })
    const kill = mgr.killSessions('p1', ['a'], { everySocket: true })
    expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => true)).toBe('voided')
    await kill
    expect(runs).toHaveLength(2)
  })

  it('the request is on file before the kill is sent, so quitting in between loses nothing', async () => {
    const { mgr, sent, answer } = hangingManager()
    const kill = mgr.killSessions('p1', ['a'])
    await sent(1)
    // What the next run of the app would read.
    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'pending-remote-kills.json'), 'utf8'))
    expect(onDisk).toMatchObject([{ hostKey: HOST, session: 'nt-a', projectId: 'p1' }])
    answer(0)
    await kill
    expect(await owedNames()).toEqual([])
  })

  it('without a master every name is on file before a respawn in the same tick can look', async () => {
    const mgr = new SshProjectManager({ run: async () => ({ code: 0, stdout: '' }) } as never)
    mgr.setScopeHostKey(() => HOST)
    const kill = mgr.killSessions('p1', ['a', 'b', 'c'])
    const claim = claimPendingRemoteKill(HOST, 'nt-c', async () => true)
    expect(await claim).toBe('paid')
    await kill
    expect(await owedNames()).toEqual(['nt-a', 'nt-b'])
  })

  it('a request made while a drain is paying the name still sends its own kill, after it', async () => {
    // The panel's kill covers both sockets and a payment only one, so joining would drop a half.
    const { mgr, commands, sent, answer } = hangingManager()
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
    let pay!: (ok: boolean) => void
    const paying = vi.fn(() => new Promise<boolean>((r) => (pay = r)))
    const drain = drainPendingRemoteKills(HOST, paying)
    await vi.waitFor(() => expect(paying).toHaveBeenCalled())

    const kill = mgr.killSessions('p1', ['a'], { everySocket: true })
    // A respawn that arrives now waits for BOTH.
    let claimed: string | undefined
    const claim = claimPendingRemoteKill(HOST, 'nt-a', async () => true).then((r) => (claimed = r))
    await new Promise((r) => setTimeout(r, 20))
    expect(commands).toEqual([])
    pay(true)
    await sent(2)
    await new Promise((r) => setTimeout(r, 20))
    expect(claimed).toBeUndefined()
    answer(1)
    await Promise.all([drain, kill, claim])
    expect(claimed).toBe('paid')
    expect(await owedNames()).toEqual([])
  })

  it('a respawn already waiting for a payment also waits for a request made meanwhile', async () => {
    const { mgr, sent, answer } = hangingManager()
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
    let pay!: (ok: boolean) => void
    const own = vi.fn(() => new Promise<boolean>((r) => (pay = r)))
    let claimed: string | undefined
    const claim = claimPendingRemoteKill(HOST, 'nt-a', own).then((r) => (claimed = r))
    await vi.waitFor(() => expect(own).toHaveBeenCalled())

    const kill = mgr.killSessions('p1', ['a'])
    pay(true)
    await sent(1)
    await new Promise((r) => setTimeout(r, 20))
    expect(claimed).toBeUndefined() // that kill would land on the session it is about to start
    answer(0)
    await Promise.all([kill, claim])
    expect(claimed).toBe('paid')
    expect(await owedNames()).toEqual([])
  })
})

// Removing an account restarts OTHER projects' sessions under a different login: their nodes stay,
// and may be live in this process, where the next open JOINS the session instead of respawning it.
// A join settles nothing, so a debt from here would end work in progress at some later connect. It
// is a recycle, and a recycle never owes (the rule `PtyManager.endRemoteSession` already follows).
describe('SshProjectManager.killSessions({ recordUndelivered: false })', () => {
  const HOST = 'deploy@h.example.com'

  it('a kill the host did not answer is not owed', async () => {
    const runs: string[] = []
    const mgr = new SshProjectManager({
      run: async (args: string[]) => {
        runs.push(args.at(-1) ?? '')
        return { code: 124, stdout: '' }
      }
    } as never)
    ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
      conn,
      controlPath: '/s.sock',
      master: { kill: () => undefined }
    })
    await mgr.killSessions('p1', ['abc'], { recordUndelivered: false })
    expect(runs).toHaveLength(1)
    expect(await readPendingRemoteKills()).toEqual([])
  })

  it('nor is one that had no master to go over', async () => {
    const mgr = new SshProjectManager({ run: async () => ({ code: 0, stdout: '' }) } as never)
    mgr.setScopeHostKey(() => HOST)
    await mgr.killSessions('p1', ['abc'], { recordUndelivered: false })
    expect(await readPendingRemoteKills()).toEqual([])
  })

  it('a respawn still waits for it', async () => {
    let answer!: (r: { code: number; stdout: string }) => void
    const run = vi.fn(() => new Promise<{ code: number; stdout: string }>((r) => (answer = r)))
    const mgr = new SshProjectManager({ run } as never)
    ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
      conn,
      controlPath: '/s.sock',
      master: { kill: () => undefined }
    })
    const kill = mgr.killSessions('p1', ['abc'], { recordUndelivered: false })
    await vi.waitFor(() => expect(run).toHaveBeenCalled())
    let claimed: string | undefined
    const claim = claimPendingRemoteKill(HOST, 'nt-abc', async () => true).then((r) => (claimed = r))
    await new Promise((r) => setTimeout(r, 30))
    expect(claimed).toBeUndefined()
    answer({ code: 0, stdout: '' })
    await Promise.all([kill, claim])
    expect(claimed).toBe('paid')
  })
})
