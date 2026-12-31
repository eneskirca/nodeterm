import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * Nothing may talk to "the main window" without saying why a pop-out window does not need it.
 *
 * Since pop-out project windows (docs/popout-windows.md) a project's canvas is mounted in exactly
 * one of several app windows. A push that names a NODE or a PROJECT, a round trip a canvas must
 * answer, and a sender guard written as "is this the main window" all used to be correct by
 * construction, because there was one window. Each of them is now a place where a popped-out
 * project silently misses an event or is refused: the toolchain cannot see it, no test fails, and
 * the first person to notice is a user on a second monitor.
 *
 * Two months of main moving under the pop-out branch produced a dozen of these (a kernel memory
 * pressure lever, the driven-browser chip, the phone's wake and rename, SSH connection status, a
 * board comment's sender guard, …), each found by reading. This is the fence, in the shape
 * `window-raise.guard.test.ts` uses for the same kind of rule: an allowlist with reasons that fails
 * when it GROWS, so a new main-window-only call is a decision somebody signs for.
 *
 * The three choices, when this test stops you:
 *   - per-node / per-project facts go to every app window: `sendToAppWindows` (or
 *     `corePlatform.broadcast` when relay peers must hear it too);
 *   - a round trip one canvas answers goes to the window showing the node: `windowForNode`;
 *   - app-level things (the update card, `nodeterm://` links, the tray, the project limit) may stay
 *     with the main window: add them here with the sentence that says so.
 *
 * It counts `sendToMain(` and `getMainWindow()`. It cannot see a send through a `win` captured in
 * `app.whenReady` (the relay client's frame pipe is one); those are read in review.
 */
const MAIN_ROOT = __dirname

/** Guard comparisons use one separator regardless of the host running Vitest. */
function normalizedSourcePath(value: string): string {
  return value.replace(/\\/g, '/')
}

const MAIN_ONLY_CALL = /\bsendToMain\(|\bgetMainWindow\(\)/g

const ALLOWED = new Map<string, { calls: number; why: string }>([
  [
    'main-window.ts',
    { calls: 4, why: 'the definitions themselves: getMainWindow, sendToMain and mainWindowClientIds' }
  ],
  [
    'popout-windows.ts',
    {
      calls: 5,
      why:
        'the multi-window helpers are built ON the main window: sendToAppWindows and ' +
        'appWindowContents start with it, isAppWindow and menuTarget compare against it, and ' +
        'windowShowingProject falls back to it'
    }
  ],
  [
    'platform-electron.ts',
    { calls: 1, why: "broadcast's main-window leg (then every pop-out, then every relay peer)" }
  ],
  [
    'notch-hud.ts',
    { calls: 1, why: 'the fallback when no windowForNode resolver was injected (tests)' }
  ],
  [
    'open-link-wiring.ts',
    {
      calls: 2,
      why:
        '`nodeterm://` links are an app-level entry point: they are delivered to the main window, ' +
        'which owns the tab strip a link opens a project in'
    }
  ],
  [
    'updater.ts',
    {
      calls: 4,
      why:
        'the update card lives in the main window (1 send); the default renderer flush and the ' +
        'default "is the app focused" are overridden with all-window versions by index.ts (2); a ' +
        'click on the update notification raises the main window, where the card is (1)'
    }
  ],
  [
    'remote-ssh/ssh-project.ts',
    {
      calls: 2,
      why:
        'the passphrase prompt (pushToRenderer: probe + send). KNOWN GAP: a prompt for an SSH ' +
        'project shown in a pop-out is raised in the main window. Connection STATUS is not here: ' +
        'it goes to every app window'
    }
  ],
  [
    'index.ts',
    {
      calls: 20,
      why:
        'app-level raises and lifecycle: showMainWindowFromBackground, raiseForUserLaunch, the ' +
        '`activate` handler, confirmQuit (4). Pop-out plumbing that must name the main window: the ' +
        "pop-out's saved project and the detached set are mirrored INTO it (2), a pop-out cascades " +
        'from its bounds (1), only it may tear a tab off (1), isAppWindowSender (1), the menu ' +
        'stand-down and the Windows taskbar flash resolve from it (2), the badge is drawn on it ' +
        '(1). Fallbacks when the asking window is gone: project-setup consent, app:notify, the ' +
        'pairing result (3). Main-window-only by decision: the project limit state (it gates ' +
        'opening projects, which a pop-out cannot do), Windows prepare-for-update, and the phone ' +
        'chat round trip, which answers from the status table every window keeps (4). KNOWN GAP: ' +
        'the GitHub control sender guard (1) refuses a pop-out, so GitHub settings opened there ' +
        'do not work'
    }
  ]
])

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry !== 'node_modules') sourceFiles(full, out)
      continue
    }
    if (!/\.ts$/.test(entry) || /\.test\.ts$/.test(entry)) continue
    out.push(full)
  }
  return out
}

/** Comments quote these calls constantly: only real code counts. */
function isComment(line: string): boolean {
  const t = line.trimStart()
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
}

function mainOnlyCallCount(source: string): number {
  return source
    .split('\n')
    .filter((line) => !isComment(line))
    .reduce((n, line) => n + (line.match(MAIN_ONLY_CALL)?.length ?? 0), 0)
}

describe('nothing talks to the main window alone without a reason', () => {
  const files = sourceFiles(MAIN_ROOT)

  it('no file outside the documented allowlist names the main window', () => {
    const offenders: string[] = []
    for (const file of files) {
      const rel = normalizedSourcePath(relative(MAIN_ROOT, file))
      if (ALLOWED.has(rel)) continue
      const count = mainOnlyCallCount(readFileSync(file, 'utf8'))
      if (count > 0) offenders.push(`${rel}: ${count}`)
    }
    expect(
      offenders,
      'a pop-out window may show the project this is about: use sendToAppWindows / windowForNode, or add an entry in ALLOWED saying why the main window alone is right'
    ).toEqual([])
  })

  it('the allowlisted counts do not silently grow', () => {
    const seen = new Map(
      files.map((f) => [
        normalizedSourcePath(relative(MAIN_ROOT, f)),
        mainOnlyCallCount(readFileSync(f, 'utf8'))
      ])
    )
    for (const [rel, { calls, why }] of ALLOWED) {
      expect(seen.has(rel), `${rel} is allowlisted but no longer exists`).toBe(true)
      expect(
        seen.get(rel),
        `${rel} changed how often it names the main window. Would a pop-out window need the new one? (${why})`
      ).toBe(calls)
    }
  })
})

describe('what a popped-out project needs reaches its window', () => {
  const index = readFileSync(join(MAIN_ROOT, 'index.ts'), 'utf8')
  const slice = (from: string, length: number): string => {
    const at = index.indexOf(from)
    expect(at, `index.ts no longer contains: ${from}`).toBeGreaterThan(-1)
    return index.slice(at, at + length)
  }

  it('memory pressure runs the renderer levers in every window, on both legs', () => {
    const monitor = slice('createMemoryPressureMonitor({', 400)
    expect(monitor).toContain('sendToAppWindows(IPC.appMemoryPressure, severity)\n      if (severity')
    expect(monitor).toContain('onKernelPressure: (severity) => sendToAppWindows(IPC.appMemoryPressure, severity)')
  })

  it('the driven-browser lease set goes to every app window', () => {
    expect(slice('const pushBrowserLeases = ', 300)).toContain('sendToAppWindows(IPC.browserLeaseChanged, {')
  })

  it('the phone viewer set and its wake nudge go to every app window', () => {
    const viewer = slice('remoteViewer: (() => {', 900)
    expect(viewer).toContain(
      'const toRenderer = (channel: string, payload: unknown): void => sendToAppWindows(channel, payload)'
    )
    expect(viewer).not.toContain('win.webContents.send')
  })

  it("the phone's node actions go to the window that shows the node", () => {
    const actions = slice('nodeActions: (() => {', 900)
    expect(actions).toContain('const target = windowForNode(nodeId)')
    expect(actions).toContain('rename: (nodeId: string, title: string) => deliver(nodeId, IPC.agentRenameNode, { nodeId, title })')
    expect(actions).not.toContain('win.webContents.send')
  })

  it('a board comment is accepted from any app window, and from nothing else', () => {
    const handler = slice('ipcMain.handle(IPC.agentBoardCommentDeliver', 300)
    expect(handler).toContain('if (!isAppWindowSender(event.sender.id))')
    expect(handler.indexOf('isAppWindowSender')).toBeLessThan(handler.indexOf('deliverBoardCommentFromUi'))
  })

  it('a pairing result returns to the window that started the pairing', () => {
    const handler = slice('ipcMain.handle(IPC.pairingStart', 700)
    expect(handler).toContain('BrowserWindow.fromWebContents(event.sender)')
    expect(handler).toContain('isAppWindow(asker) ? asker : getMainWindow()')
  })

  it('a window that asks to close closes itself, not whichever window has focus', () => {
    // A pop-out that boots without its project asks before it was ever shown or focused.
    const handler = slice('ipcMain.on(IPC.appCloseWindow', 200)
    expect(handler).toContain('if (!isAppWindowSender(event.sender.id)) return')
    expect(handler).toContain('BrowserWindow.fromWebContents(event.sender)?.close()')
    expect(index).not.toContain('getFocusedWindow()?.close()')
  })

  it('SSH connection status goes to every app window', () => {
    const ssh = readFileSync(join(MAIN_ROOT, 'remote-ssh/ssh-project.ts'), 'utf8')
    expect(ssh).toContain('sendToAppWindows(IPC.sshProjectStatus, e)')
    expect(ssh).not.toContain('sendToMain(IPC.sshProjectStatus')
  })
})
