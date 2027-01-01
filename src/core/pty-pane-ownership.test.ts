// Pane ownership across an app restart, AT THE CALLER (issue #1152).
//
// `agents/pane-ownership-persistence.test.ts` pins the signed record itself. This file pins where
// it is written and read: the real `pty:create` handler of a real `PtyManager`, with tmux, ssh and
// the session host faked at the process boundary. What it holds in place:
//
//  - a fresh spawn records the owner in memory at once (as before) and writes its record AFTER the
//    tmux client's first output, with one generation read, never on the spawn path;
//  - a warm attach restores the owner only from a record that names this node, this project and
//    the generation that is live NOW, and never writes one;
//  - SSH panes and session-host panes get a record without a generation; a plain shell gets none;
//  - a session-host warm attach records nothing. Before this change it did: the owner was
//    recorded on the placeholder `fresh` the host had not answered yet;
//  - delete and recycle remove the record, and a recycle's respawn writes a new one.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { IPC } from '../shared/ipc'
import { DEFAULT_SETTINGS } from '../shared/types'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { sessionName } from './tmux-naming'
import { hookServer } from './agents/hook-server'
import {
  TMUX_GENERATION_FORMAT,
  paneOwnerProject,
  paneOwnershipSettled,
  resetPaneOwnershipForTests
} from './agents/pane-ownership'

const NODE = 'node-1'
const PROJECT = 'proj-1'
const SECRET = Buffer.alloc(32, 9)

/** The fake tmux server: which sessions exist, and under which generation. */
const tmux = vi.hoisted(() => ({
  sessions: new Map<string, string>(),
  serverPid: '4242',
  generationReads: [] as string[],
  /** The `-t` of each generation read, as written. */
  generationTargets: [] as string[],
  killed: [] as string[]
}))
/** Every pty the manager spawned (a tmux client, an ssh client or a plain shell). */
const ptys = vi.hoisted(
  () => [] as Array<{ file: string; args: string[]; emit(data: string): void }>
)
const host = vi.hoisted(() => ({
  supported: vi.fn(() => false),
  create: vi.fn(),
  hasSession: vi.fn(async () => false),
  kill: vi.fn(async () => {})
}))

vi.mock('./session-host-backend', async () => ({
  ...(await import('./__fixtures__/no-session-host')).noSessionHost(),
  sessionHostSupported: host.supported,
  createSessionHostPty: host.create,
  sessionHostHasSession: host.hasSession,
  sessionHostKillSession: host.kill
}))

vi.mock('node-pty', () => ({
  spawn: (file: string, args: string[]) => {
    const listeners = new Set<(data: string) => void>()
    ptys.push({ file, args, emit: (data) => [...listeners].forEach((l) => l(data)) })
    return {
      onData: (cb: (data: string) => void) => {
        listeners.add(cb)
        return { dispose: () => listeners.delete(cb) }
      },
      onExit: () => ({ dispose: () => {} }),
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      pid: 1
    }
  }
}))

vi.mock('./remote-ssh/pty-spawn-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./remote-ssh/pty-spawn-gate')>()
  return { ...actual, remotePtySpawnGate: new actual.PtySpawnGate(Infinity) }
})

vi.mock('./pty-devices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pty-devices')>()),
  readPtyDevices: () => ({ ceiling: 511, inUse: 8 })
}))

vi.mock('./exec-path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./exec-path')>()),
  findExecutableSync: (bin: string) => (bin === 'ssh' ? '/usr/bin/ssh' : null),
  shellPathNow: () => '/usr/bin:/bin',
  resolveShellPath: async () => '/usr/bin:/bin'
}))

// tmux at the process boundary: `has-session`, the generation read and `kill-session` answer from
// the fake server above; every other side-call (set-option, ssh) answers "fine".
vi.mock('child_process', () => {
  type Cb = (err: Error | null, res?: { stdout: string; stderr: string }) => void
  const exact = (args: string[]): string => (args[args.indexOf('-t') + 1] ?? '').replace(/^=/, '').replace(/:$/, '')
  const execFile = (_file: string, args: string[], a?: unknown, b?: unknown): unknown => {
    const cb = (typeof a === 'function' ? a : b) as Cb | undefined
    const ok = (stdout = ''): void => cb?.(null, { stdout, stderr: '' })
    if (args.includes('has-session')) {
      if (tmux.sessions.has(exact(args))) ok()
      else cb?.(Object.assign(new Error("can't find session"), { code: 1 }))
    } else if (args.includes('display-message') && args.at(-1) === '#{pid}|#{session_id}|#{session_created}') {
      tmux.generationReads.push(exact(args))
      tmux.generationTargets.push(args[args.indexOf('-t') + 1])
      // An exact miss exits 0 with the session fields empty (measured on tmux 3.4).
      ok(`${tmux.sessions.get(exact(args)) ?? `${tmux.serverPid}||`}\n`)
    } else if (args.includes('kill-session')) {
      tmux.killed.push(exact(args))
      tmux.sessions.delete(exact(args))
      ok()
    } else ok()
    return {}
  }
  return { execFile, execFileSync: (): string => '' }
})

/** What the session host hands back: `ready` is the host's own word on `fresh`. */
function fakeSessionHostPty(fresh: boolean) {
  return {
    ready: Promise.resolve({ fresh }),
    onSize: vi.fn(),
    onData: vi.fn(),
    onExit: vi.fn(),
    onAttachError: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    kill: vi.fn(),
    destroy: vi.fn()
  }
}

describe('pane ownership across an app restart, through pty:create', () => {
  let PtyManagerCtor: typeof import('./pty-manager').PtyManager
  let fake: FakePlatform
  let dir: string
  const managers: Array<import('./pty-manager').PtyManager> = []

  beforeAll(async () => {
    PtyManagerCtor = (await import('./pty-manager')).PtyManager
  }, 60_000)

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-pane-own-'))
    fake = fakePlatform({ userDataDir: dir })
    initPlatform(fake)
    resetPaneOwnershipForTests()
    hookServer.setNodeAuthSecret(SECRET)
    tmux.sessions.clear()
    tmux.generationReads.length = 0
    tmux.generationTargets.length = 0
    tmux.killed.length = 0
    ptys.length = 0
    host.supported.mockReset().mockReturnValue(false)
    host.create.mockReset()
    host.hasSession.mockReset().mockResolvedValue(false)
    host.kill.mockReset().mockResolvedValue(undefined)
  })

  afterEach(async () => {
    await paneOwnershipSettled()
    for (const m of managers.splice(0)) await m.killAll()
    await paneOwnershipSettled()
    hookServer.clearNodeAuthSecretForTests()
    resetPaneOwnershipForTests()
    resetPlatformForTests()
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** One app run: a manager behind the real `pty:create` handler. */
  function boot(backend: 'tmux' | 'none'): import('./pty-manager').PtyManager {
    const mgr = new PtyManagerCtor()
    ;(mgr as unknown as { tmuxPath: string | null }).tmuxPath = backend === 'tmux' ? '/usr/bin/tmux' : null
    ;(mgr as unknown as { getSettings: () => typeof DEFAULT_SETTINGS }).getSettings = () => DEFAULT_SETTINGS
    mgr.registerIpc()
    managers.push(mgr)
    return mgr
  }
  /** An app restart: this run's manager and in-memory ledger are gone; tmux and the files stay. */
  async function restart(backend: 'tmux' | 'none'): Promise<import('./pty-manager').PtyManager> {
    await paneOwnershipSettled()
    for (const m of managers.splice(0)) await m.killAll()
    resetPaneOwnershipForTests()
    ptys.length = 0
    tmux.generationReads.length = 0
    return boot(backend)
  }
  const create = (options: Record<string, unknown> = {}): Promise<{ fresh: boolean; sessionId: string }> =>
    fake.handlers[IPC.ptyCreate](1, {
      cols: 80,
      rows: 24,
      persistKey: NODE,
      ownerProjectId: PROJECT,
      ...options
    }) as Promise<{ fresh: boolean; sessionId: string }>

  const recordDir = (): string => path.join(dir, 'pane-owners')
  const records = (): Array<Record<string, unknown>> =>
    fs.existsSync(recordDir())
      ? fs.readdirSync(recordDir()).map((f) => JSON.parse(fs.readFileSync(path.join(recordDir(), f), 'utf8')))
      : []
  /** The tmux server creates the session the client asked for; the client then paints. */
  const tmuxCreates = (generation: string, node = NODE): void => {
    tmux.sessions.set(sessionName(node), generation)
  }
  const firstOutput = async (): Promise<void> => {
    ptys.at(-1)?.emit('\x1b[?1049h')
    await vi.waitFor(async () => {
      await paneOwnershipSettled()
      expect(tmux.generationReads.length).toBeGreaterThan(0)
    })
    await paneOwnershipSettled()
  }
  const GEN_1 = '4242|$1|1700000000'
  const GEN_2 = '4242|$2|1700000050'

  describe('local tmux', () => {
    it('a fresh spawn records the owner at once and writes its record after the first output', async () => {
      boot('tmux')
      const result = await create()
      expect(result.fresh).toBe(true)
      // The spawn itself is the unchanged attach-or-create.
      expect(ptys).toHaveLength(1)
      expect(ptys[0].args).toContain('new-session')
      expect(ptys[0].args.slice(ptys[0].args.indexOf('new-session'), ptys[0].args.indexOf('new-session') + 2)).toEqual(['new-session', '-A'])
      // In memory right away, exactly as before the record existed.
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      // Nothing was read from tmux on the spawn path, and nothing is on disk yet.
      await paneOwnershipSettled()
      expect(tmux.generationReads).toEqual([])
      expect(records()).toEqual([])

      tmuxCreates(GEN_1)
      await firstOutput()
      expect(tmux.generationReads).toEqual([sessionName(NODE)])
      // By EXACT target: a bare name falls back to prefix matching and would read the generation
      // of a longer-named live session when this one is gone.
      expect(tmux.generationTargets).toEqual([`=${sessionName(NODE)}:`])
      expect(records()).toEqual([
        expect.objectContaining({ nodeId: NODE, projectId: PROJECT, binding: `tmux|${GEN_1}` })
      ])
      // One read, however much the pane goes on to print.
      ptys[0].emit('more')
      ptys[0].emit('output')
      await paneOwnershipSettled()
      expect(tmux.generationReads).toHaveLength(1)
    })

    it('after a restart, a warm attach to the SAME generation restores the owner', async () => {
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()

      await restart('tmux')
      expect(paneOwnerProject(NODE)).toBeUndefined()
      const result = await create()
      expect(result.fresh).toBe(false)
      // Restored by the time the create answered: no window in which a delivery is refused.
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      expect(tmux.generationReads).toEqual([sessionName(NODE)])
    })

    it('after a restart, a warm attach to a DIFFERENT generation of that name restores nothing', async () => {
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()

      // The recorded session died and something else created a session under its name.
      await restart('tmux')
      tmuxCreates(GEN_2)
      const result = await create()
      expect(result.fresh).toBe(false)
      expect(tmux.generationReads).toEqual([sessionName(NODE)])
      expect(paneOwnerProject(NODE)).toBeUndefined()
      // And the attach wrote nothing: the stale record is still the only one, still unusable.
      expect(records()).toEqual([expect.objectContaining({ binding: `tmux|${GEN_1}` })])
    })

    it('after a restart, another project attaching to the session restores nothing', async () => {
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()

      await restart('tmux')
      expect((await create({ ownerProjectId: 'proj-2' })).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBeUndefined()
      // The real owner opening it afterwards is still restored: the other project changed nothing.
      for (const m of managers.splice(0)) await m.killAll()
      boot('tmux')
      await create()
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
    })

    it('a warm attach never mints ownership: no record, no owner, nothing written', async () => {
      // A session this installation never spawned (or one that predates the record).
      tmuxCreates(GEN_1)
      boot('tmux')
      expect((await create()).fresh).toBe(false)
      ptys[0].emit('painted')
      await paneOwnershipSettled()
      expect(paneOwnerProject(NODE)).toBeUndefined()
      expect(records()).toEqual([])
    })

    it('a generation that cannot be read restores nothing and writes nothing', async () => {
      boot('tmux')
      await create()
      // The session is gone again by the time its generation is asked for.
      await firstOutput()
      expect(records()).toEqual([])
      expect(paneOwnerProject(NODE)).toBe(PROJECT) // this run still knows it spawned it

      tmuxCreates(GEN_1)
      await restart('tmux')
      await create()
      expect(paneOwnerProject(NODE)).toBeUndefined()
    })

    it('without a node-auth secret nothing is written and nothing is restored', async () => {
      hookServer.clearNodeAuthSecretForTests()
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      expect(records()).toEqual([])
      await restart('tmux')
      await create()
      expect(paneOwnerProject(NODE)).toBeUndefined()
    })

    it('an already proven node is not asked again on a remount', async () => {
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()
      tmux.generationReads.length = 0
      // The view goes away and comes back in the same run: a warm attach, owner still in memory.
      await fake.handlers[IPC.ptyKill]?.(1, 'pty-1')
      for (const m of managers.splice(0)) await m.killAll()
      boot('tmux')
      expect((await create()).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      expect(tmux.generationReads).toEqual([])
    })

    it('deleting the node removes its record; a recycle removes it and the respawn writes a new one', async () => {
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()
      expect(records()).toHaveLength(1)

      // "Restart agent and shell": the session is ended and a new one is spawned for the node.
      await fake.handlers[IPC.ptyRecycle](1, NODE)
      await paneOwnershipSettled()
      expect(tmux.killed).toContain(sessionName(NODE))
      expect(paneOwnerProject(NODE)).toBeUndefined()
      expect(records()).toEqual([])
      const respawn = await create()
      expect(respawn.fresh).toBe(true)
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      tmux.generationReads.length = 0
      tmuxCreates(GEN_2)
      await firstOutput()
      expect(records()).toEqual([expect.objectContaining({ binding: `tmux|${GEN_2}` })])

      await fake.handlers[IPC.ptyDestroy](1, NODE)
      await paneOwnershipSettled()
      expect(records()).toEqual([])
      expect(paneOwnerProject(NODE)).toBeUndefined()
    })

    it('a delete that lands before the first output leaves no record behind', async () => {
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      const client = ptys[0]
      await fake.handlers[IPC.ptyDestroy](1, NODE)
      // The dying client still prints; its deferred write must not resurrect the record.
      tmuxCreates(GEN_1)
      client.emit('late')
      await vi.waitFor(() => expect(tmux.generationReads.length).toBeGreaterThan(0))
      await paneOwnershipSettled()
      expect(records()).toEqual([])
    })
  })

  describe('an SSH project', () => {
    const sshRemote = {
      controlPath: '/tmp/cm-abc',
      conn: { host: 'build.example', user: 'dev' },
      remoteCwd: '/srv/app',
      remoteHome: '/home/dev'
    }
    const remote = (mgr: import('./pty-manager').PtyManager, verdict: 'present' | 'absent' | 'unknown'): void => {
      vi.spyOn(mgr as unknown as { remoteSessionVerdict: () => Promise<string> }, 'remoteSessionVerdict').mockResolvedValue(verdict)
    }

    it('a fresh spawn writes a record bound to the endpoint, with no generation read', async () => {
      remote(boot('tmux'), 'absent')
      expect((await create({ sshRemote })).fresh).toBe(true)
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      await paneOwnershipSettled()
      expect(records()).toEqual([
        expect.objectContaining({ nodeId: NODE, projectId: PROJECT, binding: 'ssh|dev@build.example:22' })
      ])
      expect(tmux.generationReads).toEqual([])
    })

    it('after a restart a warm attach restores the owner, for the same endpoint and project only', async () => {
      remote(boot('tmux'), 'absent')
      await create({ sshRemote })

      remote(await restart('tmux'), 'present')
      expect((await create({ sshRemote, ownerProjectId: 'proj-2' })).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBeUndefined()

      remote(await restart('tmux'), 'present')
      await create({ sshRemote: { ...sshRemote, conn: { host: 'other.example', user: 'dev' } } })
      expect(paneOwnerProject(NODE)).toBeUndefined()

      remote(await restart('tmux'), 'present')
      expect((await create({ sshRemote })).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      expect(tmux.generationReads).toEqual([])
    })

    it('a remote record never proves a LOCAL tmux session of the same node id', async () => {
      remote(boot('tmux'), 'absent')
      await create({ sshRemote })
      await restart('tmux')
      tmuxCreates(GEN_1)
      expect((await create()).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBeUndefined()
    })

    it('a freshness answer that could not be read is an attach: it records nothing', async () => {
      remote(boot('tmux'), 'unknown')
      await create({ sshRemote })
      await paneOwnershipSettled()
      expect(paneOwnerProject(NODE)).toBeUndefined()
      expect(records()).toEqual([])
    })
  })

  describe('the session host', () => {
    beforeEach(() => host.supported.mockReturnValue(true))

    it('a fresh spawn records the owner and writes a record without a generation', async () => {
      host.create.mockReturnValue(fakeSessionHostPty(true))
      boot('none')
      expect((await create()).fresh).toBe(true)
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      await paneOwnershipSettled()
      expect(records()).toEqual([
        expect.objectContaining({ nodeId: NODE, projectId: PROJECT, binding: 'session-host' })
      ])
    })

    it('a fresh spawn that names no project removes the record of the session it replaced', async () => {
      host.create.mockReturnValue(fakeSessionHostPty(true))
      boot('none')
      await create()
      await paneOwnershipSettled()
      expect(records()).toHaveLength(1)

      // The recorded session is gone, and the next one is created by a caller that claims nothing.
      await restart('none')
      expect((await create({ ownerProjectId: undefined })).fresh).toBe(true)
      await paneOwnershipSettled()
      expect(records()).toEqual([])
      expect(paneOwnerProject(NODE)).toBeUndefined()

      // So the old record cannot vouch for that session when its project attaches later.
      host.create.mockReturnValue(fakeSessionHostPty(false))
      await restart('none')
      expect((await create()).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBeUndefined()
    })

    it('a warm attach records NOTHING: ownership waits for the host to say the session is fresh', async () => {
      // The session already exists in the host and nothing on this machine recorded it.
      host.create.mockReturnValue(fakeSessionHostPty(false))
      boot('none')
      expect((await create()).fresh).toBe(false)
      await paneOwnershipSettled()
      expect(paneOwnerProject(NODE)).toBeUndefined()
      expect(records()).toEqual([])
    })

    it('after a restart a warm attach restores the owner from the record, for that project only', async () => {
      host.create.mockReturnValue(fakeSessionHostPty(true))
      boot('none')
      await create()

      host.create.mockReturnValue(fakeSessionHostPty(false))
      await restart('none')
      await create({ ownerProjectId: 'proj-2' })
      expect(paneOwnerProject(NODE)).toBeUndefined()

      await restart('none')
      expect((await create()).fresh).toBe(false)
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
    })
  })

  describe('a plain shell (no persistence at all)', () => {
    it('records the owner for this run, writes no record, and clears an older one', async () => {
      // An older session of this node left a record behind (tmux was available then).
      boot('tmux')
      await create()
      tmuxCreates(GEN_1)
      await firstOutput()
      expect(records()).toHaveLength(1)

      tmux.sessions.clear()
      await restart('none')
      const result = await create()
      expect(result.fresh).toBe(true)
      expect(ptys[0].args).not.toContain('new-session')
      expect(paneOwnerProject(NODE)).toBe(PROJECT)
      await paneOwnershipSettled()
      expect(records()).toEqual([])
    })
  })

  it('reads the generation with the format the parser expects', () => {
    // The fake above matches on this literal; if the constant moves, the fake must move with it.
    expect(TMUX_GENERATION_FORMAT).toBe('#{pid}|#{session_id}|#{session_created}')
  })
})
