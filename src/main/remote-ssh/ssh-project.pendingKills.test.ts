// Paying off the remote `kill-session`s a node delete could not deliver.
//
// The delete itself never blocks on an unreachable host — the node is going, and refusing would
// strand it on the canvas with the session still running. That is only defensible because the kill
// is written down and settled here, so this file covers the half that makes the trade honest: the
// debt is keyed by HOST (several projects share one host's tmux server), an entry is dropped ONLY
// on tmux's own answer, and a transport failure leaves it owed for the next connect.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/nodeterm-test' },
  ipcMain: { handle: () => undefined, on: () => undefined }
}))

import { SshProjectManager } from './ssh-project'
import { sshRunExitCode } from './ssh-run-exit'
import {
  REMOTE_KILL_AGE_MARGIN_S,
  REMOTE_KILL_SPARED_EXIT,
  REMOTE_KILL_UNREAD_EXIT,
  remoteTmuxKillOwedArgs
} from '../../core/remote-ssh/control-master'
import { initPlatform, resetPlatformForTests } from '../../core/platform'
import { fakePlatform } from '../../core/platform-fake'
import { pendingRemoteKillsFor, recordPendingRemoteKill } from '../../core/pending-remote-kills'

const conn = { host: 'h.example.com', user: 'deploy', port: 22 }
const HOST = 'deploy@h.example.com'

/** `conns` is private; a test is the one caller allowed to seed it, since `connect()` would need a
 *  real ssh. Same pattern as ssh-project.killSessions.test.ts. */
function managerWithConn(
  code: (session: string) => number,
  on: { host: string; user: string; port?: number } = conn
): {
  mgr: SshProjectManager
  runs: string[][]
} {
  const runs: string[][] = []
  const run = async (args: string[]): Promise<{ code: number; stdout: string }> => {
    runs.push(args)
    return { code: code(args.at(-1) ?? ''), stdout: '' }
  }
  const mgr = new SshProjectManager({ run } as never)
  ;(mgr as unknown as { conns: Map<string, unknown> }).conns.set('p1', {
    conn: on,
    controlPath: '/s.sock',
    master: { kill: () => undefined }
  })
  return { mgr, runs }
}

const settle = (mgr: SshProjectManager, projectId = 'p1'): Promise<void> =>
  (mgr as unknown as { settleOwedKills: (id: string) => Promise<void> }).settleOwedKills(projectId)

describe('SshProjectManager: settling owed remote kills on connect', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-owed-'))
    initPlatform(fakePlatform({ userDataDir: dir }))
  })
  afterEach(async () => {
    resetPlatformForTests()
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('kills what is owed on this HOST and forgets it', async () => {
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-abc', reason: 'not-connected' })
    const { mgr, runs } = managerWithConn(() => 0)

    await settle(mgr)

    expect(runs.map((r) => r.at(-1))).toEqual([remoteTmuxKillOwedArgs(conn, '/s.sock', 'nt-abc', 0).at(-1)])
    expect(runs[0].at(-1)).toContain("kill-session -t '=nt-abc'")
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
  })

  // Issue #1420: `user@host` is not a machine. One address with a forwarded port per container or
  // VM puts several behind it, and a request recorded for one of them used to be paid to whichever
  // connected next.
  describe('a debt is paid only to the endpoint it was recorded for', () => {
    const OTHER_PORT = { ...conn, port: 2222 }
    const owedOn = (port: number): Promise<string[]> =>
      pendingRemoteKillsFor({ hostKey: HOST, port }).then((entries) => entries.map((e) => e.session))

    it('a debt for another port of the same user@host is not asked of this one, and stays owed', async () => {
      await recordPendingRemoteKill({ hostKey: HOST, port: 2222, session: 'nt-abc', reason: 'not-connected' })
      const { mgr, runs } = managerWithConn(() => 0)

      await settle(mgr)

      expect(runs).toEqual([])
      expect(await owedOn(2222)).toEqual(['nt-abc'])
    })

    it('and is paid when the port it was recorded for connects', async () => {
      await recordPendingRemoteKill({ hostKey: HOST, port: 2222, session: 'nt-abc', reason: 'not-connected' })
      const { mgr, runs } = managerWithConn(() => 0, OTHER_PORT)

      await settle(mgr)

      expect(runs.map((r) => r.at(-1))).toEqual([remoteTmuxKillOwedArgs(OTHER_PORT, '/s.sock', 'nt-abc', 0).at(-1)])
      expect(runs[0]).toEqual(expect.arrayContaining(['-p', '2222']))
      expect(await owedOn(2222)).toEqual([])
    })

    it('a connection that names no port is the default one', async () => {
      await recordPendingRemoteKill({ hostKey: HOST, port: 22, session: 'nt-abc', reason: 'not-connected' })
      await recordPendingRemoteKill({ hostKey: HOST, port: 2222, session: 'nt-def', reason: 'not-connected' })
      const { mgr, runs } = managerWithConn(() => 0, { host: conn.host, user: conn.user })

      await settle(mgr)

      expect(runs).toHaveLength(1)
      expect(await owedOn(22)).toEqual([])
      expect(await owedOn(2222)).toEqual(['nt-def'])
    })

    it('an entry from before ports were recorded is paid by whichever port of its host connects', async () => {
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-abc', reason: 'not-connected' })
      const { mgr, runs } = managerWithConn(() => 0, OTHER_PORT)

      await settle(mgr)

      expect(runs).toHaveLength(1)
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    })
  })

  // Issue #1420: the request is paid at some later connect, and the same `nt-<id>` may have been
  // started again from another computer since (an SSH project's file lives on the host).
  describe('a payment is dated, so it ends only the session the request was about', () => {
    /** A request recorded `seconds` ago, in the shape the store writes. */
    const owedSince = (seconds: number): Promise<void> =>
      fs.writeFile(
        path.join(dir, 'pending-remote-kills.json'),
        JSON.stringify([{ hostKey: HOST, session: 'nt-abc', reason: 'not-connected', at: Date.now() - seconds * 1000 - 500 }])
      )

    it("sends the request's age with the kill, for the host to compare by its own clock", async () => {
      await owedSince(3600)
      const { mgr, runs } = managerWithConn(() => 0)

      await settle(mgr)

      expect(runs.map((r) => r.at(-1))).toEqual([remoteTmuxKillOwedArgs(conn, '/s.sock', 'nt-abc', 3600).at(-1)])
      expect(runs[0].at(-1)).toContain(`-gt ${3600 + REMOTE_KILL_AGE_MARGIN_S} ]`)
    })

    it('a session started after the request is left running, and the request is void', async () => {
      await owedSince(3600)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const { mgr, runs } = managerWithConn(() => REMOTE_KILL_SPARED_EXIT)

      await settle(mgr)
      await settle(mgr)

      // Asked once, never again: the session it was about is gone.
      expect(runs).toHaveLength(1)
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
      expect(warn.mock.calls.filter(([l]) => String(l).includes('after the request, so it was left running'))).toHaveLength(1)
      warn.mockRestore()
    })

    it('a host that cannot say when the session started keeps the request for the next connect', async () => {
      await owedSince(3600)
      const { mgr, runs } = managerWithConn(() => REMOTE_KILL_UNREAD_EXIT)

      await settle(mgr)

      expect(runs).toHaveLength(1)
      expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-abc'])
    })

    it('a record written before this change is read, and paid with its date', async () => {
      // Byte for byte what the previous build wrote: no field was added that a payment needs.
      await fs.writeFile(
        path.join(dir, 'pending-remote-kills.json'),
        `[{"hostKey":"${HOST}","session":"nt-old","reason":"delivery-failed","projectId":"p1","at":${Date.now() - 86_400_500}}]`
      )
      const { mgr, runs } = managerWithConn(() => 0)

      await settle(mgr)

      expect(runs.map((r) => r.at(-1))).toEqual([remoteTmuxKillOwedArgs(conn, '/s.sock', 'nt-old', 86_400).at(-1)])
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    })
  })

  it("tmux's own exit 1 also settles it — the session was already gone", async () => {
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-abc', reason: 'not-connected' })
    const { mgr } = managerWithConn(() => 1)
    await settle(mgr)
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
  })

  it('an ssh transport failure (255) leaves it owed for the next connect', async () => {
    // A failed read is never evidence of absence: the session is almost certainly still running.
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-abc', reason: 'not-connected' })
    const { mgr } = managerWithConn(() => 255)
    await settle(mgr)
    expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-abc'])
  })

  it("touches nothing owed to a DIFFERENT host", async () => {
    await recordPendingRemoteKill({ hostKey: 'root@other.test', session: 'nt-xyz', reason: 'no-ssh' })
    const { mgr, runs } = managerWithConn(() => 0)
    await settle(mgr)
    expect(runs).toEqual([])
    expect((await pendingRemoteKillsFor('root@other.test')).map((e) => e.session)).toEqual(['nt-xyz'])
  })

  it('does nothing for a project with no live master', async () => {
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-abc', reason: 'not-connected' })
    const { mgr, runs } = managerWithConn(() => 0)
    await settle(mgr, 'p-unknown')
    expect(runs).toEqual([])
    expect(await pendingRemoteKillsFor(HOST)).toHaveLength(1)
  })

  it('is hung on the shared connect attempt, so the REUSE branch settles too', async () => {
    // `connectOnce`'s reuse branch returns long before the `connected` event, so wiring this to
    // that event would leave every reconnect-onto-a-live-master owing forever. Source-level
    // because driving `connect()` needs a real ssh.
    const src = fs.readFile(path.join(__dirname, 'ssh-project.ts'), 'utf8')
    const text = (await src).replace(/\r\n/g, '\n')
    const connectBody = text.slice(text.indexOf('const ticket = Symbol('), text.indexOf('private async connectOnce'))
    expect(connectBody).toContain('this.settleOwedKills(projectId)')
  })
})

// The manager's one-shot runner turns "the child ended" into a number, and the payment above
// believes exactly two numbers. It used to report a child killed by its own timeout as 1 — tmux's
// "can't find session" — so a drain over a hung link read every debt as already paid and deleted it
// while the sessions kept running (issue #1420: leaked sessions, and an empty debt file).
describe('sshRunExitCode: only a real exit status is an answer', () => {
  const answered = (code: number): boolean => code === 0 || code === 1

  it('passes a real exit status through', () => {
    expect(sshRunExitCode(null)).toBe(0)
    expect(sshRunExitCode(Object.assign(new Error('exit'), { code: 1 }))).toBe(1)
    expect(sshRunExitCode(Object.assign(new Error('exit'), { code: 255 }))).toBe(255)
  })

  it('a child killed by the timeout has NO exit status, and is never 0 or 1', () => {
    // What node hands the callback for `execFile(…, { timeout })`: code null, killed, SIGTERM.
    const timedOut = Object.assign(new Error('Command failed'), { code: null, killed: true, signal: 'SIGTERM' })
    expect(answered(sshRunExitCode(timedOut))).toBe(false)
  })

  it('a child that never started is not an answer either', () => {
    expect(answered(sshRunExitCode(Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' })))).toBe(false)
    expect(typeof sshRunExitCode(Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' }))).toBe('number')
  })
})

