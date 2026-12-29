/**
 * The pane's agent label, canvas-control grant and permission wait reach a session ONLY from the
 * node that owns it (Codex review of #1525; the realtmux half is
 * agents/pane-agent-env.realtmux.test.ts). Asserted on what node-pty is actually handed, on all
 * three spawn legs:
 *  - local tmux: every new-session names all three on `-e`, empty when the node has none — the
 *    shared server's global env (seeded by whichever client started it) can no longer fill them in;
 *  - plain in-process shell: a value the APP inherited (started from inside a nodeterm pane) is not
 *    handed to the pane;
 *  - SSH: the remote tmux command names them too (the host's socket is shared with a nodeterm
 *    running on the host, whose clients seed it).
 *
 * MUTATION: drop `withClearedPaneAgentEnv` from the local tmux args → the plain/tmux case reddens;
 * from the remote args → the SSH case; the base-env delete → the plain-shell case.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import os from 'os'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { IPC } from '../shared/ipc'
import { DEFAULT_SETTINGS } from '../shared/types'
import { hookServer } from './agents/hook-server'
import { testTmpDir } from './test-tmp'

interface SpawnCall {
  file: string
  args: string[]
  env: Record<string, string>
}
const spawns = vi.hoisted(() => [] as SpawnCall[])

vi.mock('./session-host-backend', async () =>
  (await import('./__fixtures__/no-session-host')).noSessionHost()
)
vi.mock('node-pty', () => ({
  spawn: (file: string, args: string[], opts: { env: Record<string, string> }) => {
    spawns.push({ file, args, env: { ...opts.env } })
    return {
      onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {},
      pause: () => {}, resume: () => {}, kill: () => {}, pid: 1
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
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  type Cb = (err: Error | null, res?: { stdout: string; stderr: string }) => void
  return {
    ...actual,
    execFile: (_file: string, _args: string[], a?: unknown, b?: unknown): unknown => {
      const cb = (typeof a === 'function' ? a : b) as Cb | undefined
      cb?.(null, { stdout: '', stderr: '' })
      return {}
    },
    execFileSync: (): string => ''
  }
})

const SCOPED = ['NODETERM_AGENT_ID', 'NODETERM_CANVAS_CONTROL', 'NODETERM_PERM_WAIT_SECS'] as const
let fake: FakePlatform

/** The `-e` values a spawn names for one variable (one entry per `-e NAME=…`). */
function eValues(args: string[], name: string): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '-e' && args[i + 1].startsWith(`${name}=`)) out.push(args[i + 1].slice(name.length + 1))
  }
  return out
}

async function manager(tmux: string | null) {
  const { PtyManager } = await import('./pty-manager')
  const mgr = new PtyManager()
  ;(mgr as unknown as { tmuxPath: string | null }).tmuxPath = tmux
  mgr.init(() => ({ ...DEFAULT_SETTINGS, tmuxEnabled: !!tmux }))
  mgr.registerIpc()
  return mgr
}
const create = (options: Record<string, unknown>): Promise<unknown> =>
  fake.handlers[IPC.ptyCreate](1, { cols: 80, rows: 24, cwd: os.tmpdir(), ...options }) as Promise<unknown>

beforeAll(async () => {
  fake = fakePlatform({ userDataDir: testTmpDir('nt-agent-scoped-env-') })
  initPlatform(fake)
  await hookServer.start()
})
afterAll(() => {
  hookServer.stop()
  resetPlatformForTests()
})
beforeEach(() => {
  spawns.length = 0
  // The app itself was started from inside a nodeterm Claude pane (this repo is developed that way).
  vi.stubEnv('NODETERM_AGENT_ID', 'claude')
  vi.stubEnv('NODETERM_CANVAS_CONTROL', '1')
  vi.stubEnv('NODETERM_PERM_WAIT_SECS', '45')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('local tmux: every session names the pane-agent vars', () => {
  it('a plain terminal names all three EMPTY, and its client carries none of the launcher\'s', async () => {
    await manager('/usr/bin/tmux')
    await create({ persistKey: 'plain-node' })
    const s = spawns.find((c) => c.args.includes('new-session'))!
    expect(s).toBeDefined()
    for (const name of SCOPED) {
      expect(eValues(s.args, name), name).toEqual([''])
      expect(s.env[name], name).toBeUndefined()
    }
  })

  it('an agent node keeps its own values and clears only what it lacks', async () => {
    await manager('/usr/bin/tmux')
    await create({ persistKey: 'codex-node', agentId: 'codex' })
    const s = spawns.find((c) => c.args.includes('new-session'))!
    expect(eValues(s.args, 'NODETERM_AGENT_ID')).toEqual(['codex'])
    expect(eValues(s.args, 'NODETERM_CANVAS_CONTROL')).toEqual(['1'])
    expect(eValues(s.args, 'NODETERM_PERM_WAIT_SECS')).toEqual([''])
    expect(s.env.NODETERM_AGENT_ID).toBe('codex')
    expect(s.env.NODETERM_PERM_WAIT_SECS).toBeUndefined()
  })
})

describe('plain in-process shell', () => {
  it('a value the app inherited never reaches a plain pane', async () => {
    await manager(null)
    await create({ persistKey: 'plain-shell' })
    expect(spawns).toHaveLength(1)
    for (const name of SCOPED) expect(spawns[0].env[name], name).toBeUndefined()
  })
})

describe('SSH: the remote tmux command names them as well', () => {
  const sshRemote = {
    controlPath: '/tmp/cm-agentenv',
    conn: { host: 'h', user: 'u' },
    remoteCwd: '/srv/app',
    remoteHome: '/home/u',
    hookEndpointPath: '/home/u/.nodeterm/hook-endpoint-p1.env'
  }

  it('a plain SSH terminal clears all three on the host', async () => {
    await manager(null)
    await create({ persistKey: 'ssh-plain', sshRemote })
    expect(spawns).toHaveLength(1)
    const cmd = spawns[0].args.join(' ')
    for (const name of SCOPED) expect(cmd, name).toMatch(new RegExp(`${name}=(?![\\w])`))
    expect(cmd).not.toContain('NODETERM_AGENT_ID=claude')
  })

  it('an SSH codex node keeps its label and grant and clears the wait', async () => {
    await manager(null)
    await create({ persistKey: 'ssh-codex', agentId: 'codex', sshRemote })
    const cmd = spawns[0].args.join(' ')
    expect(cmd).toContain('NODETERM_AGENT_ID=codex')
    expect(cmd).toContain('NODETERM_CANVAS_CONTROL=1')
    expect(cmd).toMatch(/NODETERM_PERM_WAIT_SECS=(?![\w])/)
  })
})
