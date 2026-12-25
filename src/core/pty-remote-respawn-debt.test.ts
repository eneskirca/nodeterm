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
  let invalidated: string[]
  let killTimeouts: Array<number | undefined>
  /** One ControlPath per test: the remote spawn gate is a module singleton keyed by it, and the
   *  mocked pty never prints, so a slot taken by one test would be waited on by a later one. */
  let controlPath: string
  let serial = 0

  beforeEach(async () => {
    controlPath = `/tmp/nt-test-cm-respawn-debt-${++serial}`
    events.length = 0
    killFails = null
    invalidated = []
    killTimeouts = []
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-respawn-debt-'))
    fake = fakePlatform({ userDataDir: dir })
    initPlatform(fake)
    const { PtyManager } = await import('./pty-manager')
    manager = new PtyManager({
      confirmedProcessRun: async (_file: string, args: readonly string[], opts?: object) => {
        const command = args.at(-1) ?? ''
        if (command.includes('kill-session')) {
          killTimeouts.push((opts as { timeout?: number } | undefined)?.timeout)
          events.push(`kill ${command.includes(`=${SESSION}`) ? SESSION : command}`)
          const error = killFails?.()
          if (error) throw error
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
    await owe()
    expect(await manager.remoteSessionConfirmed(NODE, remote)).toBe(false)
  })
})
