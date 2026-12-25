// Issue #1498 against the real thing: a real `PtyManager`, its real node-pty tmux client, a real
// tmux and a real shell.
//
// headless-launch.test.ts pins the launcher's decisions with a faked client and a faked server
// call. What a fake cannot show is that the Enter tmux types on its own SUBMITS a line the client
// typed, in that order, and that the real manager is a complete set of deps for it (the desktop
// passes the manager itself). Before the fix the launcher wrote the Enter to the client and
// released that client in the same tick; measured through this same stack with six other panes
// printing, 71 of 120 such launches answered `delivered` with the line unsubmitted at the prompt.
//
// The assertions here do not depend on that race being lost: they read WHO typed the Enter and
// WHEN the client was released, which the old code fails every time.
//
// WHERE IT BINDS. `PtyManager` hardcodes `-L node-terminal` (TMUX_SOCKET), so that is the name this
// suite must use; `test/setup/tmux-sandbox.ts` re-points `TMUX_TMPDIR` for the whole run and the
// `beforeAll` below REFUSES to run unless that sandbox is in effect (issue #629). Its own sessions
// are per-run unique and killed by exact target, never `kill-server`. Allowlisted in
// tmux-socket-isolation.guard.test.ts with that reason.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform } from './platform-fake'
import { DEFAULT_SETTINGS, type PaneKeysResult } from '../shared/types'
import { KILL_LINE } from '../shared/command-delivery'
import { HEADLESS_COLS, HEADLESS_ROWS, localNodePtyOptions } from '../shared/node-pty-options'
import { TMUX_SOCKET, sessionName } from './tmux-naming'
import { SANDBOX_ENV, tmuxSocketPath } from './tmux-test-socket'
import { desktopHeadlessRequest, launchHeadless, type HeadlessLaunchDeps } from './headless-launch'

const run = promisify(execFile)
const TMUX =
  ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => existsSync(p)) ?? null
const SHELL = ['/bin/bash', '/bin/sh'].find((p) => existsSync(p)) ?? null

vi.mock('./session-host-backend', async () => (await import('./__fixtures__/no-session-host')).noSessionHost())
vi.mock('./pty-devices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pty-devices')>()),
  readPtyDevices: () => ({ ceiling: 511, inUse: 8 })
}))

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!TMUX || !SHELL || process.platform === 'win32')(
  'a headless launch that releases its client, on a real tmux (#1498)',
  () => {
    const base = `hlr${process.pid}${Date.now().toString(36)}`
    const keys: string[] = []
    let dir: string
    let manager: import('./pty-manager').PtyManager

    const tmux = (args: string[]) => run(TMUX!, ['-L', TMUX_SOCKET, ...args], { encoding: 'utf8' })
    const ran = async (marker: string): Promise<boolean> => {
      for (let i = 0; i < 100; i++) {
        if (existsSync(marker)) return true
        await sleep(50)
      }
      return false
    }
    const optionsFor = (key: string) =>
      localNodePtyOptions({ id: 'p1', cwd: dir }, { id: key, shell: SHELL! } as Parameters<typeof localNodePtyOptions>[1], {
        cols: HEADLESS_COLS,
        rows: HEADLESS_ROWS
      })
    const newKey = (tag: string): string => {
      const key = `${base}-${tag}`
      keys.push(key)
      return key
    }
    /** Both ends of the line are unique per launch: the delivery verifies the ends of the echo. */
    const lineFor = (marker: string, tag: string): string => `T=${tag}-head-0123456789; touch ${marker} # tail-0123456789-${tag}`

    /** What happened, in order: the client's writes, the server's answer, the release. */
    function watch(): { events: string[]; clientWrites: string[] } {
      const events: string[] = []
      const clientWrites: string[] = []
      const write = manager.writeHeadless.bind(manager)
      vi.spyOn(manager, 'writeHeadless').mockImplementation((k, d) => {
        clientWrites.push(d)
        if (d === '\r') events.push('client-enter')
        return write(k, d)
      })
      const send = manager.sendPaneKeys.bind(manager)
      vi.spyOn(manager, 'sendPaneKeys').mockImplementation(async (k, d): Promise<PaneKeysResult> => {
        const r = await send(k, d)
        events.push(`server-keys:${JSON.stringify(d)}:${r.ok ? 'ok' : r.reason}`)
        return r
      })
      const release = manager.releaseHeadless.bind(manager)
      vi.spyOn(manager, 'releaseHeadless').mockImplementation((k) => {
        events.push('release')
        release(k)
      })
      return { events, clientWrites }
    }

    beforeAll(async () => {
      // The socket NAME is the live one; only `TMUX_TMPDIR` keeps it off the live SERVER (issue #629).
      const sandbox = process.env[SANDBOX_ENV]
      expect(sandbox, 'tmux sandbox not in effect — see test/setup/tmux-sandbox.ts').toBeTruthy()
      expect(process.env.TMUX_TMPDIR).toBe(sandbox)
      expect(tmuxSocketPath(sandbox!, process.getuid?.() ?? 0, TMUX_SOCKET)).not.toBe(
        tmuxSocketPath('/tmp', process.getuid?.() ?? 0, TMUX_SOCKET)
      )
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-hlr-'))
      initPlatform(fakePlatform({ userDataDir: dir }))
      const { PtyManager } = await import('./pty-manager')
      manager = new PtyManager()
      manager.init(() => DEFAULT_SETTINGS)
      // `init` finds tmux off the shell PATH probe, which is asynchronous.
      for (let i = 0; i < 100 && !manager.persistentSpawnAvailable(); i++) await sleep(50)
      expect(manager.persistentSpawnAvailable()).toBe(true)
    })

    afterEach(() => vi.restoreAllMocks())

    afterAll(async () => {
      for (const key of keys) {
        try {
          await tmux(['kill-session', '-t', `=${sessionName(key)}`])
        } catch {
          /* never created, or already gone */
        }
      }
      resetPlatformForTests()
      if (dir) await fs.rm(dir, { recursive: true, force: true })
    })

    it('the client types the line, tmux types the Enter, and the client goes only after tmux answered', async () => {
      const key = newKey('fresh')
      const marker = path.join(dir, 'fresh.ran')
      const line = lineFor(marker, 'fresh')
      const { events, clientWrites } = watch()

      const result = await launchHeadless(manager, desktopHeadlessRequest({ ptyOptions: optionsFor(key), command: line }))

      expect(result).toEqual({ outcome: 'delivered', fresh: true })
      // The client typed the line and nothing else: an Enter written to it is the Enter that got lost.
      expect(clientWrites).toEqual([line])
      expect(events).toEqual(['server-keys:"\\r":ok', 'release'])
      expect(await ran(marker), 'the line never ran').toBe(true)
    })

    it('a launch into the live session clears the prompt first and is submitted the same way', async () => {
      const key = newKey('live')
      const first = path.join(dir, 'live-1.ran')
      const second = path.join(dir, 'live-2.ran')
      await launchHeadless(manager, desktopHeadlessRequest({ ptyOptions: optionsFor(key), command: lineFor(first, 'live1') }))
      expect(await ran(first)).toBe(true)
      const line = lineFor(second, 'live2')
      const { events, clientWrites } = watch()

      const result = await launchHeadless(manager, desktopHeadlessRequest({ ptyOptions: optionsFor(key), command: line }))

      expect(result).toEqual({ outcome: 'delivered', fresh: false })
      expect(clientWrites).toEqual([KILL_LINE, line])
      expect(events).toEqual(['server-keys:"\\r":ok', 'release'])
      expect(await ran(second), 'the line never ran').toBe(true)
    })

    it('without the server path the client keeps its Enter and is kept until output follows it', async () => {
      const key = newKey('fallback')
      const marker = path.join(dir, 'fallback.ran')
      const line = lineFor(marker, 'fallback')
      const { events, clientWrites } = watch()
      // The deps a caller builds by hand and forgets `sendPaneKeys` in.
      const deps: HeadlessLaunchDeps = {
        persistentSpawnAvailable: () => manager.persistentSpawnAvailable(),
        createHeadless: (o) => manager.createHeadless(o),
        paneCommand: (k) => manager.paneCommand(k),
        writeHeadless: (k, d) => manager.writeHeadless(k, d),
        onOutput: (k, cb) =>
          manager.onOutput(k, (chunk) => {
            if (events.includes('client-enter') && !events.includes('output-after-enter')) events.push('output-after-enter')
            cb(chunk)
          }),
        releaseHeadless: (k) => manager.releaseHeadless(k)
      }

      const result = await launchHeadless(deps, {
        ptyOptions: optionsFor(key),
        command: line,
        release: true,
        requirePersistent: true
      })

      expect(result).toEqual({ outcome: 'delivered', fresh: true })
      expect(clientWrites).toEqual([line, '\r'])
      expect(events).toEqual(['client-enter', 'output-after-enter', 'release'])
      expect(await ran(marker), 'the line never ran').toBe(true)
    })
  }
)
