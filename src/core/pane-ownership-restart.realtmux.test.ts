// Issue #1152 against the real thing: a real `PtyManager`, its real node-pty tmux client, a real
// tmux and a real shell — the restart story end to end.
//
//   create (fresh) → the app "restarts" (a new manager, an empty in-memory ledger; tmux and the
//   record file survive) → attach again → a message is delivered into the pane.
//
// pty-pane-ownership.test.ts pins the same decisions with tmux faked at the process boundary. What a
// fake cannot show is what tmux itself answers: that the generation read after the client's first
// output names the session the spawn created, that a session re-created under the same name reads
// differently, that a split or a respawned pane does NOT, and what `new-session -A` does when
// somebody else created the name first (the race the ledger has always had; measured here so the
// sentence about it in pane-ownership.ts is a measurement).
//
// WHERE IT BINDS. On a socket name of its OWN (`ntown-<pid>`), never the one the app runs on:
// `./tmux-naming` is mocked so the manager under test reads that name wherever production reads
// `TMUX_SOCKET`. `test/setup/tmux-sandbox.ts` also re-points `TMUX_TMPDIR` for the whole run, and
// the `beforeAll` below REFUSES to run without it (issue #629). So the server this suite talks to
// is one it started, in a directory of the run's own, and it is the only thing `afterAll` ends.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, promises as fs, readdirSync, readFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform } from './platform-fake'
import { DEFAULT_SETTINGS } from '../shared/types'
import { HEADLESS_COLS, HEADLESS_ROWS, localNodePtyOptions } from '../shared/node-pty-options'
import { MANAGED_SCRIPT_REVISION } from './agents/hooks/managed-script'
import { TMUX_SOCKET, sessionName } from './tmux-naming'
import { SANDBOX_ENV, tmuxSocketPath } from './tmux-test-socket'
import { hookServer } from './agents/hook-server'
import { deliverFromControl, type AgentMessagingDeps } from './agents/agent-messaging'
import { resetMessageFlow } from './agents/agent-message-flow'
import {
  TMUX_GENERATION_FORMAT,
  paneOwnerProject,
  paneOwnershipSettled,
  resetPaneOwnershipForTests
} from './agents/pane-ownership'

const run = promisify(execFile)
const TMUX =
  ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => existsSync(p)) ?? null
const SHELL = ['/bin/bash', '/bin/sh'].find((p) => existsSync(p)) ?? null

/** This suite's own tmux socket name. The manager reads it through the mocked `./tmux-naming`. */
const SOCKET = vi.hoisted(() => `ntown-${process.pid}`)
vi.mock('./tmux-naming', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tmux-naming')>()),
  TMUX_SOCKET: SOCKET
}))
vi.mock('./session-host-backend', async () => (await import('./__fixtures__/no-session-host')).noSessionHost())
vi.mock('./pty-devices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pty-devices')>()),
  readPtyDevices: () => ({ ceiling: 511, inUse: 8 })
}))

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const PROJECT = 'proj-restart'
const SENDER = 'sender-node'

describe.skipIf(!TMUX || !SHELL || process.platform === 'win32')(
  'pane ownership survives an app restart, on a real tmux (#1152)',
  () => {
    const base = `own${process.pid}${Date.now().toString(36)}`
    const keys: string[] = []
    let dir: string
    let manager: import('./pty-manager').PtyManager
    let PtyManagerCtor: typeof import('./pty-manager').PtyManager

    const tmux = (args: string[]) => run(TMUX!, ['-L', SOCKET, ...args], { encoding: 'utf8' })
    const newKey = (tag: string): string => {
      const key = `${base}-${tag}`
      keys.push(key)
      return key
    }
    const optionsFor = (key: string, project = PROJECT) =>
      localNodePtyOptions({ id: project, cwd: dir }, { id: key, shell: SHELL! } as Parameters<typeof localNodePtyOptions>[1], {
        cols: HEADLESS_COLS,
        rows: HEADLESS_ROWS
      })
    const liveGeneration = async (key: string): Promise<string> =>
      (await tmux(['display-message', '-p', '-t', `=${sessionName(key)}:`, TMUX_GENERATION_FORMAT])).stdout.trim()
    const recordDir = (): string => path.join(dir, 'pane-owners')
    const recordFor = (key: string): Record<string, unknown> | undefined =>
      (existsSync(recordDir()) ? readdirSync(recordDir()) : [])
        .map((f) => JSON.parse(readFileSync(path.join(recordDir(), f), 'utf8')) as Record<string, unknown>)
        .find((r) => r.nodeId === key)
    const recordWritten = async (key: string): Promise<Record<string, unknown>> => {
      await vi.waitFor(
        async () => {
          await paneOwnershipSettled()
          expect(recordFor(key), 'no ownership record was written').toBeDefined()
        },
        { timeout: 10_000 }
      )
      return recordFor(key)!
    }
    const startManager = async (): Promise<void> => {
      manager = new PtyManagerCtor()
      manager.init(() => DEFAULT_SETTINGS)
      // `init` finds tmux off the shell PATH probe, which is asynchronous.
      for (let i = 0; i < 100 && !manager.persistentSpawnAvailable(); i++) await sleep(50)
      expect(manager.persistentSpawnAvailable()).toBe(true)
    }
    /** An app restart: the clients detach and the in-memory ledger is gone; tmux and the files stay. */
    const restartApp = async (): Promise<void> => {
      await paneOwnershipSettled()
      await manager.killAll()
      resetPaneOwnershipForTests()
      await startManager()
    }
    const ran = async (marker: string, tries = 100): Promise<boolean> => {
      for (let i = 0; i < tries; i++) {
        if (existsSync(marker)) return true
        await sleep(50)
      }
      return false
    }
    /**
     * The messaging service with the REAL ledger and a REAL pane at the far end: every gate runs
     * (`deliverFromControl`), and "the bytes reached the pane" is the pane's shell running a line.
     */
    const deliver = async (target: string, marker: string) => {
      const deps: AgentMessagingDeps = {
        paneOwner: async () => ({ tty: '/dev/pts/9', panePid: 100, paneId: '%1', command: 'claude', argv: ['claude'], pids: [200] }),
        // The pane's own shell is the receiver here, so the envelope is a line it can run.
        sendEnvelope: async (nodeId) =>
          (await manager.sendText(nodeId, `touch ${marker}`, { enter: true })) === true,
        hasLiveSession: (id) => manager.sessionExists(id),
        mirrorEntry: () => ({ state: 'done', updatedAt: 1, stateVerified: true, clientRevision: MANAGED_SCRIPT_REVISION }),
        projects: () => [
          {
            id: PROJECT,
            nodes: [
              { id: SENDER, title: 'Sender', agentId: 'claude' },
              { id: target, title: 'Target', agentId: 'claude' }
            ]
          }
        ],
        isRemoteNode: () => false,
        messagingEnabled: () => true,
        // The one line under test: the ledger as the app reads it.
        paneOwnerProject: (id) => paneOwnerProject(id),
        customAgents: () => undefined,
        appendBoardLog: async () => false,
        subscribeReceipts: (cb) => {
          const t = setTimeout(() => cb({ nodeId: target, newTurn: true, verified: true }), 5)
          return () => clearTimeout(t)
        }
      }
      return deliverFromControl(
        { verb: 'send', sourceNodeId: SENDER, targetNodeId: target, body: 'hello' } as never,
        deps
      )
    }

    beforeAll(async () => {
      // Two independent fences: a socket name nothing else uses, inside the run's private directory.
      const sandbox = process.env[SANDBOX_ENV]
      expect(sandbox, 'tmux sandbox not in effect — see test/setup/tmux-sandbox.ts').toBeTruthy()
      expect(process.env.TMUX_TMPDIR).toBe(sandbox)
      expect(TMUX_SOCKET, 'the manager must be on this suite\'s own socket').toBe(SOCKET)
      expect(['node-terminal', 'nodeterm-rmt']).not.toContain(SOCKET)
      expect(tmuxSocketPath(sandbox!, process.getuid?.() ?? 0, SOCKET)).not.toBe(
        tmuxSocketPath('/tmp', process.getuid?.() ?? 0, SOCKET)
      )
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-own-'))
      initPlatform(fakePlatform({ userDataDir: dir }))
      hookServer.setNodeAuthSecret(Buffer.alloc(32, 5))
      resetPaneOwnershipForTests()
      PtyManagerCtor = (await import('./pty-manager')).PtyManager
      await startManager()
    }, 60_000)

    afterEach(() => {
      vi.restoreAllMocks()
      resetMessageFlow()
    })

    afterAll(async () => {
      await paneOwnershipSettled()
      await manager?.killAll()
      for (const key of keys) {
        try {
          await tmux(['kill-session', '-t', `=${sessionName(key)}`])
        } catch {
          /* never created, or already gone */
        }
      }
      // The server on this suite's own socket: nothing else ever bound it.
      await tmux(['kill-server']).catch(() => undefined)
      hookServer.clearNodeAuthSecretForTests()
      resetPaneOwnershipForTests()
      resetPlatformForTests()
      if (dir) await fs.rm(dir, { recursive: true, force: true })
    })

    it('create, restart, attach again, deliver: the owner is back and the message reaches the pane', async () => {
      const key = newKey('story')
      const before = path.join(dir, 'story-before.ran')
      const after = path.join(dir, 'story-after.ran')

      const created = await manager.createHeadless(optionsFor(key))
      expect(created.fresh).toBe(true)
      expect(paneOwnerProject(key)).toBe(PROJECT)
      // The record carries the generation tmux reports for the session that spawn created.
      const record = await recordWritten(key)
      expect(record).toMatchObject({ nodeId: key, projectId: PROJECT, binding: `tmux|${await liveGeneration(key)}` })

      await restartApp()
      expect(paneOwnerProject(key)).toBeUndefined()
      // Not attached yet in this run: still unproven, still refused, nothing typed.
      const early = await deliver(key, before)
      expect(early.outcome).toEqual({ kind: 'notPermitted', reason: 'unproven-target-owner' })
      expect(await ran(before, 10)).toBe(false)

      const attached = await manager.createHeadless(optionsFor(key))
      expect(attached.fresh).toBe(false)
      expect(paneOwnerProject(key)).toBe(PROJECT)
      const late = await deliver(key, after)
      expect(late.outcome.kind).toBe('delivered')
      expect(late.reply.ok).toBe(true)
      expect(await ran(after), 'the delivery never reached the pane').toBe(true)
    }, 60_000)

    it('a session re-created under the same name is not the recorded one: refused after the restart', async () => {
      const key = newKey('reused')
      const marker = path.join(dir, 'reused.ran')
      await manager.createHeadless(optionsFor(key))
      const recorded = (await recordWritten(key)).binding

      // The app is closed; the session dies and something else creates one under its name.
      await paneOwnershipSettled()
      await manager.killAll()
      resetPaneOwnershipForTests()
      await tmux(['kill-session', '-t', `=${sessionName(key)}`])
      await tmux(['new-session', '-d', '-s', sessionName(key), '-x', '100', '-y', '20', SHELL!])
      expect(`tmux|${await liveGeneration(key)}`).not.toBe(recorded)
      await startManager()

      const attached = await manager.createHeadless(optionsFor(key))
      expect(attached.fresh).toBe(false)
      expect(paneOwnerProject(key)).toBeUndefined()
      const result = await deliver(key, marker)
      expect(result.outcome).toEqual({ kind: 'notPermitted', reason: 'unproven-target-owner' })
      expect(await ran(marker, 10)).toBe(false)
      // The attach wrote nothing: the only record is still the dead session's.
      expect(recordFor(key)?.binding).toBe(recorded)
    }, 60_000)

    it('another project opening the node after the restart gets nothing', async () => {
      const key = newKey('other')
      await manager.createHeadless(optionsFor(key))
      await recordWritten(key)
      await restartApp()
      expect((await manager.createHeadless(optionsFor(key, 'proj-cloned'))).fresh).toBe(false)
      expect(paneOwnerProject(key)).toBeUndefined()
    }, 60_000)

    it('a split window and a respawned pane keep the session provable', async () => {
      // The generation is the SESSION's. An agent team splits the window and the active pane moves;
      // a pane-level identity would call that a different pane and refuse the owner its own session.
      const key = newKey('panes')
      await manager.createHeadless(optionsFor(key))
      await recordWritten(key)
      const target = `=${sessionName(key)}:`
      const paneBefore = (await tmux(['display-message', '-p', '-t', target, '#{pane_id}|#{pane_pid}'])).stdout.trim()
      await tmux(['split-window', '-t', target, SHELL!])
      await tmux(['respawn-pane', '-k', '-t', target, SHELL!])
      const paneAfter = (await tmux(['display-message', '-p', '-t', target, '#{pane_id}|#{pane_pid}'])).stdout.trim()
      expect(paneAfter).not.toBe(paneBefore)

      await restartApp()
      expect((await manager.createHeadless(optionsFor(key))).fresh).toBe(false)
      expect(paneOwnerProject(key)).toBe(PROJECT)
    }, 60_000)

    it('ending the session and spawning it again re-proves the pane under a new generation', async () => {
      // What "Restart agent and shell" does to the session: recycle, then the node's respawn.
      const key = newKey('recycle')
      await manager.createHeadless(optionsFor(key))
      const first = (await recordWritten(key)).binding

      // As the client that will respawn it (the headless client here, id 0): a recycle reserves the
      // replacement for its recycler.
      await manager.recycleSession(0, key)
      await paneOwnershipSettled()
      expect(paneOwnerProject(key)).toBeUndefined()
      expect(recordFor(key)).toBeUndefined()

      const again = await manager.createHeadless(optionsFor(key))
      expect(again.fresh).toBe(true)
      expect(paneOwnerProject(key)).toBe(PROJECT)
      const second = (await recordWritten(key)).binding
      expect(second).not.toBe(first)
      expect(second).toBe(`tmux|${await liveGeneration(key)}`)
    }, 60_000)

    it('MEASURED: attach-or-create attaches silently when another process created the name first', async () => {
      // The race the in-memory ledger has always had, unchanged by the record. `fresh` is an absence
      // probe answered BEFORE the spawn; between the two another process creates the session, and
      // `new-session -A` then attaches to it without a word. The create reports a fresh spawn and
      // the owner is recorded. What the record adds is only that this is remembered across a
      // restart FOR THAT SESSION: it is bound to the generation of the session that was attached,
      // so it ends with that session like any other record.
      const key = newKey('race')
      const probe = vi.spyOn(
        manager as unknown as { tmuxSessionExists(k: string): Promise<boolean> },
        'tmuxSessionExists'
      )
      probe.mockImplementationOnce(async (k: string) => {
        expect(k).toBe(key)
        // Honestly absent now; then the other creator wins the window before our spawn.
        await expect(tmux(['has-session', '-t', `=${sessionName(key)}`])).rejects.toMatchObject({ code: 1 })
        await tmux(['new-session', '-d', '-s', sessionName(key), '-x', '100', '-y', '20', SHELL!])
        return false
      })
      const foreign = async (): Promise<string> => `tmux|${await liveGeneration(key)}`

      const created = await manager.createHeadless(optionsFor(key))
      expect(created.fresh).toBe(true)
      expect(paneOwnerProject(key)).toBe(PROJECT)
      const record = await recordWritten(key)
      const attachedTo = await foreign()
      expect(record.binding).toBe(attachedTo)
      // One session: ours attached to theirs, nothing was created beside it.
      const { stdout } = await tmux(['list-sessions', '-F', '#{session_name}'])
      expect(stdout.split('\n').filter((n) => n === sessionName(key))).toHaveLength(1)

      // The bound: once that session is replaced, the record no longer restores anything.
      await paneOwnershipSettled()
      await manager.killAll()
      resetPaneOwnershipForTests()
      await tmux(['kill-session', '-t', `=${sessionName(key)}`])
      await tmux(['new-session', '-d', '-s', sessionName(key), '-x', '100', '-y', '20', SHELL!])
      expect(await foreign()).not.toBe(attachedTo)
      await startManager()
      await manager.createHeadless(optionsFor(key))
      expect(paneOwnerProject(key)).toBeUndefined()
    }, 60_000)
  }
)
