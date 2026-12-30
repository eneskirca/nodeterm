/**
 * The phone's relay `pty.attach` must never spawn an SSH project's node LOCALLY.
 *
 * The bug: the relay host attached with `attachDetached(nodeId)` → `tmux new-session -A` on the
 * LOCAL socket, for whatever id the phone named. A node of an SSH project, opened on the phone
 * before the desktop mounted it, therefore became a local shell in this machine's `$HOME` wearing
 * the remote node's id — work typed there ran on the wrong machine, its hooks reported nothing the
 * node could use, and the desktop's later mount created a SECOND session of the same name on the
 * host. And a local node the phone created first got only the base hook env (no agent id, no
 * canvas-control grant, no account dir, no cwd), which tmux ignores on every later attach.
 *
 * These drive the real `PtyManager.prepareRelayAttach` with node-pty mocked, so a spawn is
 * observable and nothing real is started.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { RMT_TMUX_SOCKET } from './remote-ssh/control-master'
import { existsSync } from 'fs'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform } from './platform-fake'
import { DEFAULT_SETTINGS } from '../shared/types'
import { sessionName } from './tmux-naming'
import type { RelayNodeResolver } from './pty-manager'

const spawned: Array<{ file: string; args: string[]; opts: { cwd?: string; env?: Record<string, string> } }> = []

vi.mock('./session-host-backend', async () =>
  (await import('./__fixtures__/no-session-host')).noSessionHost()
)
vi.mock('node-pty', () => ({
  spawn: (file: string, args: string[], opts: { cwd?: string; env?: Record<string, string> }) => {
    spawned.push({ file, args, opts })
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

const HAS_SSH = ['/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh'].some((p) =>
  existsSync(p)
)
const SERVER = { host: 'box.test', user: 'deploy' }
const SSH_NODE = 'node-ssh-1'
const LOCAL_NODE = 'node-local-1'
const sinks = { onData: () => {}, onExit: () => {} }

function resolver(opts: { master?: boolean; setupDone?: boolean } = {}): RelayNodeResolver {
  return {
    placements: (nodeId) =>
      nodeId === SSH_NODE
        ? [
            {
              projectId: 'p-ssh',
              projectServer: SERVER,
              node: { kind: 'terminal', cwd: '/srv/app', agentId: 'claude', ssh: SERVER, sshRemoteTmux: true }
            }
          ]
        : nodeId === LOCAL_NODE
          ? [{ projectId: 'p-local', node: { kind: 'terminal', cwd: '/var/tmp', agentId: 'claude' } }]
          : [],
    refFor: (scope) =>
      opts.master && scope === 'p-ssh'
        ? { conn: SERVER, controlPath: '/var/tmp/nt-test-cm-p1', setupDone: opts.setupDone ?? true }
        : undefined,
    projectIsRemote: (id) => id === 'p-ssh'
  }
}

describe('relay attach routes by this machine’s records, never to a local shell for a remote node', () => {
  beforeEach(() => {
    spawned.length = 0
    initPlatform(fakePlatform())
  })
  afterEach(() => {
    resetPlatformForTests()
    vi.restoreAllMocks()
  })

  async function manager(r?: RelayNodeResolver) {
    const { PtyManager } = await import('./pty-manager')
    const m = new PtyManager()
    m.init(() => DEFAULT_SETTINGS)
    if (r) m.setRelayNodeResolver(r)
    return m
  }

  it('an SSH-project node with no live master is refused and NOTHING is spawned', async () => {
    const m = await manager(resolver())
    const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
    expect(prep.kind).toBe('refused')
    if (prep.kind !== 'refused') return
    expect(prep.reason).toBe('not-connected')
    expect(prep.message).toContain('deploy@box.test')
    expect(spawned).toHaveLength(0) // ← the whole point: no local `nt-<id>` wearing a remote id
  })

  it('a master still setting up only JOINS a listed session — it never creates one', async () => {
    // The fake control path answers nothing, so the host's listing is `unknown`: not `present`.
    const m = await manager(resolver({ master: true, setupDone: false }))
    const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
    expect(prep).toMatchObject({ kind: 'refused', reason: 'still-connecting' })
    expect(spawned).toHaveLength(0)
  })

  it.skipIf(!HAS_SSH)(
    'a master still setting up does not join a listed session whose kill is still OWED',
    async () => {
      // Issue #1420. The spawn that follows a join ends an owed session first and creates a new
      // one — which, this early, would be a session with no hook env for life. So an owed name
      // waits for the full connect, exactly like a session the host does not list.
      const { recordPendingRemoteKill } = await import('./pending-remote-kills')
      const m = await manager(resolver({ master: true, setupDone: false }))
      vi.spyOn(
        m as unknown as { remoteSessionVerdict: () => Promise<string> },
        'remoteSessionVerdict'
      ).mockResolvedValue('present')
      // The control: a listed session with nothing owed is the ordinary early join.
      expect((await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })).kind).toBe('ready')

      await recordPendingRemoteKill({
        hostKey: 'deploy@box.test',
        session: sessionName(SSH_NODE),
        reason: 'not-connected'
      })
      const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
      expect(prep).toMatchObject({ kind: 'refused', reason: 'still-connecting' })
      expect(spawned).toHaveLength(0)
    }
  )

  it.skipIf(!HAS_SSH)(
    'a kill owed for the same name on ANOTHER PORT of that user@host does not keep the phone waiting',
    async () => {
      // Issue #1420: another port is another machine. Its debt is neither this node's to wait
      // for nor to pay.
      const { recordPendingRemoteKill, readPendingRemoteKills } = await import('./pending-remote-kills')
      const m = await manager(resolver({ master: true, setupDone: false }))
      vi.spyOn(
        m as unknown as { remoteSessionVerdict: () => Promise<string> },
        'remoteSessionVerdict'
      ).mockResolvedValue('present')
      await recordPendingRemoteKill({
        hostKey: 'deploy@box.test',
        port: 2222,
        session: sessionName(SSH_NODE),
        reason: 'not-connected'
      })

      expect((await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })).kind).toBe('ready')
      expect(await readPendingRemoteKills()).toHaveLength(1)
    }
  )

  // Issue #1420. The phone starts a remote node through here, never through `spawnNew`, so the rule
  // "a spawn settles its own name first" has to hold on this path too: otherwise a phone user enters
  // a session whose pending kill then lands under them.
  describe.skipIf(!HAS_SSH)('a kill still owed for the name is settled before the phone gets in', () => {
    const HOST = 'deploy@box.test'
    const SESSION = sessionName(SSH_NODE)

    async function setup(killAnswer: () => unknown) {
      const { recordPendingRemoteKill, pendingRemoteKillsFor } = await import('./pending-remote-kills')
      const { PtyManager } = await import('./pty-manager')
      const events: string[] = []
      const m = new PtyManager({
        confirmedProcessRun: async (_file: string, args: readonly string[]) => {
          if ((args.at(-1) ?? '').includes('kill-session')) {
            events.push('kill')
            const error = killAnswer()
            if (error) throw error
          }
          return { stdout: '', stderr: '' }
        }
      })
      m.init(() => DEFAULT_SETTINGS)
      m.setRelayNodeResolver(resolver({ master: true }))
      vi.spyOn(
        m as unknown as { remoteSessionVerdict: () => Promise<string> },
        'remoteSessionVerdict'
      ).mockImplementation(async () => {
        events.push('freshness read')
        return events.includes('kill') ? 'absent' : 'present'
      })
      const owed = async (): Promise<string[]> => (await pendingRemoteKillsFor(HOST)).map((e) => e.session)
      const owe = (): Promise<void> =>
        recordPendingRemoteKill({ hostKey: HOST, session: SESSION, reason: 'not-connected' })
      return { m, events, owe, owed }
    }

    it('a kill owed on another port of that user@host is neither sent nor dropped', async () => {
      const { recordPendingRemoteKill, readPendingRemoteKills } = await import('./pending-remote-kills')
      const { m, events } = await setup(() => undefined)
      await recordPendingRemoteKill({ hostKey: HOST, port: 2222, session: SESSION, reason: 'not-connected' })

      const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })

      expect(prep.kind).toBe('ready')
      expect(events).not.toContain('kill')
      expect(await readPendingRemoteKills()).toMatchObject([{ port: 2222, session: SESSION }])
    })

    it('the old session is ended first, so the phone is told this one is fresh', async () => {
      const { m, events, owe, owed } = await setup(() => undefined)
      await owe()
      const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
      if (prep.kind !== 'ready') throw new Error('refused')
      expect(await prep.sessionExists()).toBe(false)
      expect(events).toEqual(['kill', 'freshness read'])
      expect(await owed()).toEqual([])
    })

    it('a host that gives no answer drops the debt rather than keep it for later', async () => {
      const { m, owe, owed } = await setup(() => Object.assign(new Error('mux'), { code: 255 }))
      await owe()
      expect((await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })).kind).toBe('ready')
      expect(await owed()).toEqual([])
    })

    it('a kill the host refused keeps the phone out, says why, and keeps the request', async () => {
      const { m, events, owe, owed } = await setup(() =>
        Object.assign(new Error('mux'), { code: 255, stderr: 'Session open refused by peer' })
      )
      await owe()
      expect(await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })).toMatchObject({
        kind: 'refused',
        reason: 'end-refused',
        message: expect.stringContaining('still running')
      })
      expect(events).toEqual(['kill'])
      expect(await owed()).toEqual([SESSION])
    })

    it('a session this process already holds is joined, never ended', async () => {
      const { m, events, owe } = await setup(() => undefined)
      const first = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
      if (first.kind !== 'ready') throw new Error('refused')
      await first.attach(sinks)
      await owe()
      events.length = 0
      expect((await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })).kind).toBe('ready')
      expect(events).toEqual([])
    }, 20_000)

    it('a delete of the node that is still on the wire is waited for, like a desktop open does', async () => {
      // The delete writes its debt only once its kill has gone unanswered. Entering before that
      // would leave the phone in a session with a debt recorded a moment later.
      let fail!: (e: unknown) => void
      const { m, events, owed } = await setup(() => undefined)
      const internals = m as unknown as {
        confirmedProcessRun: (file: string, args: readonly string[]) => Promise<unknown>
      }
      const run = internals.confirmedProcessRun
      internals.confirmedProcessRun = () => {
        internals.confirmedProcessRun = run // only the delete's own kill hangs
        return new Promise((_r, reject) => (fail = reject))
      }
      m.setRemoteNodeOwner(() => ({
        projectId: 'p-ssh',
        hostKey: HOST,
        remote: { conn: SERVER, controlPath: '/var/tmp/nt-test-cm-p1' }
      }))
      const end = m.destroySession(null, SSH_NODE)
      await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
      let ready = false
      const attach = m
        .prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
        .then((p) => ((ready = true), p))
      await new Promise((r) => setTimeout(r, 50))
      expect(ready).toBe(false)
      fail(Object.assign(new Error('timeout'), { code: null, killed: true }))
      await end
      expect((await attach).kind).toBe('ready')
      expect(events).toContain('kill') // the debt the delete left, paid before the attach
      expect(await owed()).toEqual([])
    }, 20_000)
  })

  it.skipIf(!HAS_SSH)('with a live master the session runs over it on the HOST', async () => {
    const m = await manager(resolver({ master: true }))
    const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
    expect(prep.kind).toBe('ready')
    if (prep.kind !== 'ready') return
    expect(prep.remote).toBe(true)
    await prep.attach(sinks)
    expect(spawned).toHaveLength(1)
    const { file, args } = spawned[0]
    expect(file).toMatch(/ssh$/) // an ssh client, never the local tmux
    const line = args.join(' ')
    expect(line).toContain('/var/tmp/nt-test-cm-p1')
    expect(line).toContain(sessionName(SSH_NODE))
    expect(line).toContain(`-L ${RMT_TMUX_SOCKET} `) // the HOST's socket, over ssh
  }, 20_000)

  it('a local node is created with the env the desktop gives it, via the one env builder', async () => {
    const { hookServer } = await import('./agents/hook-server')
    const build = vi.spyOn(hookServer, 'buildPtyEnv')
    const m = await manager(resolver())
    const prep = await m.prepareRelayAttach(LOCAL_NODE, { cols: 80, rows: 24 })
    expect(prep).toMatchObject({ kind: 'ready', remote: false })
    if (prep.kind !== 'ready') return
    await prep.attach(sinks)
    expect(spawned).toHaveLength(1)
    // The agent id reaches the SAME builder the desktop's create uses (agent id, canvas-control
    // grant and permission wait all hang off it) — not a second relay-only env.
    expect(build).toHaveBeenCalledWith(LOCAL_NODE, 'claude', expect.any(Number))
    const { args, opts } = spawned[0]
    // The node's cwd: on tmux as the new session's `-c`, on a plain shell as the pty's cwd.
    expect(args.includes('/var/tmp') || opts.cwd === '/var/tmp').toBe(true)
  })

  it('with no resolver wired (Server Edition) the attach is the bare local one it always was', async () => {
    const m = await manager()
    const prep = await m.prepareRelayAttach(SSH_NODE, { cols: 80, rows: 24 })
    expect(prep).toMatchObject({ kind: 'ready', remote: false })
  })
})
