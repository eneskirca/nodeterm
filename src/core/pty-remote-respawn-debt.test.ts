/**
 * A kill this machine still OWES a remote session never outlives a respawn of that session's name
 * (issue #1420).
 *
 * A debt in `pending-remote-kills.json` says "kill `nt-<id>` on that host whenever you next can".
 * That is unconditionally right only while no node runs under the name, and a debt can belong to a
 * node that still exists: "close project and end its sessions" on a disconnected SSH project keeps
 * every node, and an undo brings a deleted node back. Both respawn `nt-<id>` on the next open —
 * while the connect that made the open possible is draining the same debts, fire-and-forget. So the
 * kill either landed on a session the node had just attached to, or (when that payment failed)
 * stayed owed and ended live work at some later reconnect.
 *
 * These pin the order from the outside: the spawn settles its own name first — old session ended,
 * then the new one created — and leaves no entry behind either way.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { IPC } from '../shared/ipc'
import type { PtyCreateOptions, PtyCreateResult } from '../shared/types'
import { pendingRemoteKillsFor, recordPendingRemoteKill } from './pending-remote-kills'
import { sshChildGate, SSH_CHILD_CONCURRENCY } from './remote-ssh/ssh-child-gate'
import {
  REMOTE_KILL_SPARED_EXIT,
  REMOTE_KILL_UNREAD_EXIT,
  remoteTmuxKillOwedArgs
} from './remote-ssh/control-master'

const events: string[] = []

vi.mock('./session-host-backend', async () =>
  (await import('./__fixtures__/no-session-host')).noSessionHost()
)
vi.mock('node-pty', () => ({
  spawn: (file: string) => {
    events.push(`spawn ${file}`)
    return {
      onData: () => {},
      onExit: () => {},
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      pid: 4321
    }
  }
}))
vi.mock('./pty-devices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pty-devices')>()),
  readPtyDevices: () => ({ ceiling: 511, inUse: 8 })
}))
// The remote branch needs `findSsh` to resolve, and its agent-socket probe would run a real
// `ssh -G`. Every other executable lookup is the real one.
vi.mock('./exec-path', async (importOriginal) => {
  const real = await importOriginal<typeof import('./exec-path')>()
  return {
    ...real,
    findExecutableSync: (bin: string, fallbacks?: string[]) =>
      bin === 'ssh' ? '/usr/bin/ssh' : real.findExecutableSync(bin, fallbacks)
  }
})
vi.mock('./remote-ssh/agent-probe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./remote-ssh/agent-probe')>()),
  probeAgentSockToPin: async () => undefined
}))

const NODE = 'node-1'
const SESSION = 'nt-node-1'
const HOST = 'u@h1'
const CONN = { host: 'h1', user: 'u' }

describe('a remote spawn settles the kill owed for its own name first', () => {
  let fake: FakePlatform
  let dir: string
  let manager: import('./pty-manager').PtyManager
  /** What the host answers a `kill-session` with; `null` = it ran and killed the session. */
  let killFails: (() => unknown) | null
  /** Kill children running right now, and what holds each one open (`null` = answers at once). */
  let killsRunning: number
  let killWait: (() => Promise<void>) | null
  let killEnvs: Array<NodeJS.ProcessEnv | undefined>
  let invalidated: string[]
  let killTimeouts: Array<number | undefined>
  /** The remote command line of every kill, as it was sent. */
  let killLines: string[]
  /** One ControlPath per test: the remote spawn gate is a module singleton keyed by it, and the
   *  mocked pty never prints, so a slot taken by one test would be waited on by a later one. */
  let controlPath: string
  let serial = 0

  beforeEach(async () => {
    controlPath = `/tmp/nt-test-cm-respawn-debt-${++serial}`
    events.length = 0
    killFails = null
    killsRunning = 0
    killWait = null
    killEnvs = []
    invalidated = []
    killTimeouts = []
    killLines = []
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-respawn-debt-'))
    fake = fakePlatform({ userDataDir: dir })
    initPlatform(fake)
    const { PtyManager } = await import('./pty-manager')
    manager = new PtyManager({
      confirmedProcessRun: async (_file: string, args: readonly string[], opts?: object) => {
        const command = args.at(-1) ?? ''
        if (command.includes('kill-session')) {
          killTimeouts.push((opts as { timeout?: number } | undefined)?.timeout)
          killLines.push(command)
          events.push(`kill ${command.includes(`=${SESSION}`) ? SESSION : command}`)
          killEnvs.push((opts as { env?: NodeJS.ProcessEnv } | undefined)?.env)
          killsRunning++
          try {
            const error = killFails?.()
            await killWait?.()
            if (error) throw error
          } finally {
            killsRunning--
          }
        }
        return { stdout: '', stderr: '' }
      }
    })
    manager.registerIpc()
    const internals = manager as unknown as {
      remoteSessionVerdict: () => Promise<string>
      remoteSessions: { invalidate: (controlPath: string) => void }
    }
    // No host to ask. What matters here is WHEN the freshness read happens, not what it says.
    vi.spyOn(internals, 'remoteSessionVerdict').mockImplementation(async () => {
      events.push('freshness read')
      return 'absent'
    })
    const invalidate = internals.remoteSessions.invalidate.bind(internals.remoteSessions)
    vi.spyOn(internals.remoteSessions, 'invalidate').mockImplementation((controlPath) => {
      invalidated.push(controlPath)
      invalidate(controlPath)
    })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    resetPlatformForTests()
    await fs.rm(dir, { recursive: true, force: true })
  })

  const create = (options: Partial<PtyCreateOptions> = {}) =>
    fake.handlers[IPC.ptyCreate](1, {
      cols: 80,
      rows: 24,
      persistKey: NODE,
      requireRemote: true,
      sshRemote: { controlPath, conn: CONN, remoteCwd: '/srv/app' },
      ...options
    }) as Promise<PtyCreateResult>

  const owe = (hostKey = HOST): Promise<void> =>
    recordPendingRemoteKill({ hostKey, session: SESSION, reason: 'not-connected', projectId: 'p1' })

  it('ends the old session, THEN reads freshness, THEN starts the new one — and owes nothing after', async () => {
    await owe()

    const res = await create()

    expect(res.unavailable).toBeUndefined()
    expect(events).toEqual([`kill ${SESSION}`, 'freshness read', 'spawn /usr/bin/ssh'])
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    // The cached session list predates the kill: without this the node would read as warm and
    // nothing would resume its agent.
    expect(invalidated).toEqual([controlPath])
    // A terminal is waiting on this kill, so it is bounded well below the 15 s default.
    expect(killTimeouts).toEqual([6_000])
  })

  it("tmux's own \"can't find session\" pays the debt too", async () => {
    await owe()
    killFails = () => Object.assign(new Error("can't find session"), { code: 1 })

    await create()

    expect(events).toEqual([`kill ${SESSION}`, 'freshness read', 'spawn /usr/bin/ssh'])
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
  })

  it('a host that gives no answer VOIDS the debt — the spawn goes ahead and nothing is owed later', async () => {
    // ssh's 255: the old session may well be alive, and the node is about to attach to it. A debt
    // kept here is exactly the kill that would end that work at the next reconnect.
    await owe()
    killFails = () => Object.assign(new Error('ssh: Control socket connect: No such file'), { code: 255 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const res = await create()

    // The old session may still be running, and nothing on screen says the request was dropped.
    const dropped = warn.mock.calls.filter(([line]) => String(line).includes('was dropped'))
    expect(dropped).toHaveLength(1)
    expect(dropped[0][0]).toContain(SESSION)

    expect(res.unavailable).toBeUndefined()
    expect(events.at(-1)).toBe('spawn /usr/bin/ssh')
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
  })

  // The request is paid long after it was made, and an SSH project's file lives on the host: the
  // same `nt-<id>` may have been started again from another computer in between. So the kill is
  // sent with the request's AGE and the host ends only a session that is older than it.
  describe('the kill is dated: it ends only the session the request was about', () => {
    const file = (): string => path.join(dir, 'pending-remote-kills.json')
    /** A request recorded `seconds` ago, written the way the store writes it. */
    const owedSince = (seconds: number): Promise<void> =>
      fs.writeFile(
        file(),
        JSON.stringify([
          { hostKey: HOST, session: SESSION, reason: 'not-connected', projectId: 'p1', at: Date.now() - seconds * 1000 - 500 }
        ])
      )
    const exits = (code: number) => (): unknown => Object.assign(new Error('Command failed'), { code })

    it('sends the line that carries how long ago the request was made', async () => {
      await owedSince(100)

      await create()

      expect(killLines).toEqual([remoteTmuxKillOwedArgs(CONN, controlPath, SESSION, 100).at(-1)])
    })

    it('a session started after the request is left running: the node starts on it and owes nothing', async () => {
      await owedSince(100)
      killFails = exits(REMOTE_KILL_SPARED_EXIT)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

      const res = await create()

      expect(res.unavailable).toBeUndefined()
      expect(events).toEqual([`kill ${SESSION}`, 'freshness read', 'spawn /usr/bin/ssh'])
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
      // A session the user asked to end is still there, and only the log says why.
      const said = warn.mock.calls.filter(([line]) => String(line).includes('after the request, so it was left running'))
      expect(said).toHaveLength(1)
      expect(said[0][0]).toContain(SESSION)
    })

    it('a host that cannot say when the session started is no answer: nothing was ended', async () => {
      await owedSince(100)
      killFails = exits(REMOTE_KILL_UNREAD_EXIT)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

      const res = await create()

      // Same as silence: the node starts, the request is dropped, and the log says it may be on
      // the old session.
      expect(res.unavailable).toBeUndefined()
      expect(warn.mock.calls.filter(([line]) => String(line).includes('the host did not answer'))).toHaveLength(1)
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    })

    it('takes the age when the kill leaves the queue, not when it joined it', async () => {
      // Too small an age is the unsafe side: it makes a session started after the request look
      // older than it. A kill that waited 50 s for a slot must say 150, not 100.
      await owedSince(100)
      let free!: () => void
      const held = new Promise<void>((r) => (free = r))
      const args = ['-o', `ControlPath=${controlPath}`]
      const others = Array.from({ length: SSH_CHILD_CONCURRENCY }, () => sshChildGate.run(args, () => held))
      const created = create()
      await vi.waitFor(() => expect(sshChildGate.queued(controlPath)).toBe(1))
      const later = Date.now() + 50_000
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => later)
      free()
      await Promise.all(others)
      await created
      clock.mockRestore()

      expect(killLines).toEqual([remoteTmuxKillOwedArgs(CONN, controlPath, SESSION, 150).at(-1)])
    })

    it('a request dated in the future is never sent: it is dropped, and the node starts', async () => {
      await owedSince(-3600)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

      const res = await create()

      expect(res.unavailable).toBeUndefined()
      expect(killLines).toEqual([])
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
      expect(warn.mock.calls.filter(([line]) => String(line).includes('dated in the future'))).toHaveLength(1)
    })
  })

  // Issue #1420: `user@host` is not a machine. The same account and address behind another port
  // is another one, and its debts are not this node's to pay or to wait for.
  describe('a debt recorded for another port of the same user@host', () => {
    const oweOn = (port: number): Promise<void> =>
      recordPendingRemoteKill({ hostKey: HOST, port, session: SESSION, reason: 'not-connected', projectId: 'p9' })
    const owedOn = async (port: number): Promise<string[]> =>
      (await pendingRemoteKillsFor({ hostKey: HOST, port })).map((e) => e.session)

    it('is not paid by this spawn, does not hold it back, and is still owed afterwards', async () => {
      await oweOn(2222)

      const res = await create()

      expect(res.unavailable).toBeUndefined()
      // No kill at all, and the ordinary order of a spawn that owes nothing.
      expect(events.filter((e) => e.startsWith('kill'))).toEqual([])
      expect(killLines).toEqual([])
      expect(await owedOn(2222)).toEqual([SESSION])
    })

    it('is paid by a spawn on that port, over that connection', async () => {
      await oweOn(2222)
      const there = { ...CONN, port: 2222 }

      const res = await create({ sshRemote: { controlPath, conn: there, remoteCwd: '/srv/app' } })

      expect(res.unavailable).toBeUndefined()
      expect(events.slice(0, 2)).toEqual([`kill ${SESSION}`, 'freshness read'])
      expect(killLines).toHaveLength(1)
      expect(await owedOn(2222)).toEqual([])
    })

    it('a spawn on the default port pays what is owed on port 22, and leaves the other alone', async () => {
      await oweOn(22)
      await oweOn(2222)

      await create()

      expect(killLines).toHaveLength(1)
      expect(await owedOn(22)).toEqual([])
      expect(await owedOn(2222)).toEqual([SESSION])
    })
  })

  it('an ordinary spawn owes nothing and sends no kill', async () => {
    await create()
    expect(events).toEqual(['freshness read', 'spawn /usr/bin/ssh'])
    expect(invalidated).toEqual([])
  })

  it('a debt for the same name on ANOTHER host is not this spawn\'s to pay', async () => {
    await owe('u@other-host')

    await create()

    expect(events).toEqual(['freshness read', 'spawn /usr/bin/ssh'])
    expect((await pendingRemoteKillsFor('u@other-host')).map((e) => e.session)).toEqual([SESSION])
  })

  it('an owed name is never confirmed for an EARLY attach', async () => {
    // The early attach joins a session the host lists before the connect's setup has finished. An
    // owed name is about to be ended and recreated, and a session created then would carry no hook
    // env for life — so it waits for the full connect like any other cold start.
    const internals = manager as unknown as {
      remoteSessions: { verdict: () => Promise<string> }
    }
    vi.spyOn(internals.remoteSessions, 'verdict').mockResolvedValue('present')
    const remote = { controlPath, conn: CONN }

    expect(await manager.remoteSessionConfirmed(NODE, remote)).toBe(true)
    // A request recorded for another port of the same user@host is another machine's: no wait.
    await recordPendingRemoteKill({ hostKey: HOST, port: 2222, session: SESSION, reason: 'not-connected' })
    expect(await manager.remoteSessionConfirmed(NODE, remote)).toBe(true)
    expect(await manager.remoteSessionConfirmed(NODE, { controlPath, conn: { ...CONN, port: 2222 } })).toBe(false)
    await owe()
    expect(await manager.remoteSessionConfirmed(NODE, remote)).toBe(false)
  })

  // A stock sshd allows 10 sessions on one connection, and a reopened project settles every node in
  // the same tick. Measured against a real one before the queue: 40 nodes at once, 6 kills refused
  // ("Session open refused by peer"), 6 nodes back on the sessions the user had ended.
  const REFUSED = (): unknown =>
    Object.assign(new Error('Command failed'), {
      code: 255,
      stderr: 'mux_client_request_session: session request failed: Session open refused by peer\r\n'
    })
  const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `burst-${serial}-${i}`)

  it('a project of nodes reopened at once never overruns the host: every old session is ended', async () => {
    const nodes = ids(SSH_CHILD_CONCURRENCY * 4)
    for (const id of nodes)
      await recordPendingRemoteKill({ hostKey: HOST, session: `nt-${id}`, reason: 'not-connected' })
    let most = 0
    killWait = () => new Promise((r) => setTimeout(r, 5))
    killFails = () => {
      most = Math.max(most, killsRunning)
      return killsRunning > 10 ? REFUSED() : null
    }

    // Only the settling is under test; the terminals themselves are paced by their own gate.
    const internals = manager as unknown as {
      settleOwedKillBeforeSpawn: (r: object, id: string) => Promise<boolean>
    }
    const started = await Promise.all(
      nodes.map((id) => internals.settleOwedKillBeforeSpawn({ controlPath, conn: CONN }, id))
    )

    expect(started.every(Boolean)).toBe(true)
    expect(events).toHaveLength(nodes.length)
    expect(most).toBe(SSH_CHILD_CONCURRENCY)
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
  })

  it("waits in the SAME queue as main's ssh children, and its timeout starts only when it leaves it", async () => {
    await owe()
    let free!: () => void
    const held = new Promise<void>((r) => (free = r))
    const args = ['-o', `ControlPath=${controlPath}`]
    const others = Array.from({ length: SSH_CHILD_CONCURRENCY }, () => sshChildGate.run(args, () => held))
    const created = create()
    await vi.waitFor(() => expect(sshChildGate.queued(controlPath)).toBe(1))
    // The 6 s belong to the child, and there is no child yet.
    expect(events).toEqual([])
    expect(killTimeouts).toEqual([])
    free()
    await Promise.all(others)
    await created
    expect(events).toEqual([`kill ${SESSION}`, 'freshness read', 'spawn /usr/bin/ssh'])
    expect(killTimeouts).toEqual([6_000])
  })

  it('a REFUSED kill is not silence: nothing starts, the request is kept, and the next try honours it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await owe()
    killFails = REFUSED

    expect(await create()).toEqual({ sessionId: '', fresh: false, unavailable: 'end-refused' })
    expect(events).toEqual([`kill ${SESSION}`])
    expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual([SESSION])
    expect(warn.mock.calls.filter(([l]) => String(l).includes('was dropped'))).toEqual([])
    expect(warn.mock.calls.filter(([l]) => String(l).includes('was not started'))).toHaveLength(1)

    killFails = null
    events.length = 0
    expect((await create()).unavailable).toBeUndefined()
    expect(events).toEqual([`kill ${SESSION}`, 'freshness read', 'spawn /usr/bin/ssh'])
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
  })

  it("the kill's own login uses the app's ssh agent, like the terminal's does", async () => {
    vi.stubEnv('NODETERM_APP_AGENT_SOCK', '/tmp/app-agent.sock')
    try {
      await owe()
      await create()
      expect(killEnvs.map((e) => e?.SSH_AUTH_SOCK)).toEqual(['/tmp/app-agent.sock'])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('the node is ended while its create is still waiting on the host', () => {
    let release: () => void
    const endBy = async (client: number): Promise<void> => {
      manager.setRemoteNodeOwner(() => ({
        projectId: 'p1',
        hostKey: HOST,
        remote: { conn: CONN as never, controlPath }
      }))
      void fake.handlers[IPC.ptyDestroy](client, NODE)
      await new Promise((r) => setTimeout(r, 20))
    }
    beforeEach(async () => {
      await owe()
      const wait = new Promise<void>((r) => (release = r))
      killWait = () => wait
    })

    it('nothing is started: that end already went out, and nothing would close a new session', async () => {
      const created = create()
      await vi.waitFor(() => expect(events).toContain(`kill ${SESSION}`))
      await endBy(1)
      release()
      expect(await created).toEqual({ sessionId: '', fresh: false, unavailable: 'ended' })
      expect(events.filter((e) => e.startsWith('spawn'))).toEqual([])
    })

    it("another client's delete says who, as it does for a create that comes after it", async () => {
      const created = create()
      await vi.waitFor(() => expect(events).toContain(`kill ${SESSION}`))
      await endBy(2)
      release()
      expect(await created).toEqual({ sessionId: '', fresh: false, closed: { by: 2 } })
      expect(events.filter((e) => e.startsWith('spawn'))).toEqual([])
    })

    it('an end during the freshness read counts too, and its spawn slot is given back', async () => {
      release()
      const internals = manager as unknown as { remoteSessionVerdict: () => Promise<string> }
      let read!: () => void
      const reading = new Promise<void>((r) => (read = r))
      vi.spyOn(internals, 'remoteSessionVerdict').mockImplementation(async () => {
        events.push('freshness read')
        await reading
        return 'absent'
      })
      const created = create()
      await vi.waitFor(() => expect(events).toContain('freshness read'))
      await endBy(1)
      read()
      expect((await created).unavailable).toBe('ended')
      const { remotePtySpawnGate } = await import('./remote-ssh/pty-spawn-gate')
      expect(remotePtySpawnGate.inFlight(controlPath)).toBe(0)
    })

    it('an undo after the delete still restores the node', async () => {
      release()
      await endBy(1)
      expect((await create()).unavailable).toBeUndefined()
      expect(events.at(-1)).toBe('spawn /usr/bin/ssh')
    })
  })
})
