import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Notch HUD must never take the app out of the Dock (issue #1470).
 *
 * The HUD window used to call `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`.
 * In Electron that call is not only about the window: unless `skipTransformProcessType` is passed
 * it turns the WHOLE APP into a UI element — no Dock tile, no menu bar, no entry in the app
 * switcher. Electron 42.11.18, `shell/browser/native_window_mac.mm`:
 *
 *     if (!skipTransformProcessType) {
 *       if (visibleOnFullScreen) Browser::Get()->DockHide();   // TransformProcessType(…UIElement…)
 *       else                     Browser::Get()->DockShow(…);
 *     }
 *
 * The app then had to win its Dock tile back with `app.dock.show()`, and that repair cannot see a
 * hide from the same run-loop turn: `app.dock.isVisible()` reads `NSRunningApplication`, whose
 * properties "persist until the next turn of the main run loop". So with the HUD on (the default)
 * every launch dropped the tile and relied on one later check to restore it.
 *
 * The fake below models exactly those two platform rules and nothing else, so the assertions are
 * about what the app ASKS macOS to do — which is all a test off a Mac can pin.
 */
const mac = vi.hoisted(() => {
  type Policy = 'regular' | 'accessory'
  const state = {
    /** What macOS holds for the app right now. */
    policy: 'regular' as Policy,
    /** What `NSRunningApplication` reports: refreshed only when the run loop turns. */
    observed: 'regular' as Policy,
    /** Every policy the app passed through, in order. */
    history: ['regular'] as Policy[],
    hides: 0,
    shows: 0,
    windows: [] as FakeWindow[]
  }
  const set = (p: Policy): void => {
    state.policy = p
    state.history.push(p)
  }

  class FakeWindow {
    readonly options: Record<string, unknown>
    readonly allWorkspaces: Array<{ visible: boolean; options: Record<string, unknown> | undefined }> = []
    private destroyed = false
    private readonly loaded: Array<() => void> = []
    readonly webContents = {
      on: (event: string, cb: () => void): void => {
        if (event === 'did-finish-load') this.loaded.push(cb)
      },
      send: (): void => {}
    }

    constructor(options: Record<string, unknown>) {
      this.options = options
      state.windows.push(this)
    }

    /** `NativeWindowMac::SetVisibleOnAllWorkspaces`, as quoted in the file header. */
    setVisibleOnAllWorkspaces(visible: boolean, options?: Record<string, unknown>): void {
      this.allWorkspaces.push({ visible, options })
      if (options?.skipTransformProcessType) return
      if (options?.visibleOnFullScreen) {
        state.hides++
        set('accessory')
      } else {
        state.shows++
        set('regular')
      }
    }

    /** The HUD page finished loading — on a later run-loop turn, like the real event. */
    finishLoad(): void {
      state.observed = state.policy
      for (const cb of this.loaded) cb()
    }

    setAlwaysOnTop(): void {}
    setIgnoreMouseEvents(): void {}
    setBounds(): void {}
    getBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 0, y: 0, width: 1512, height: 400 }
    }
    on(): void {}
    loadFile(): Promise<void> {
      return Promise.resolve()
    }
    loadURL(): Promise<void> {
      return Promise.resolve()
    }
    showInactive(): void {}
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
  }

  return {
    state,
    FakeWindow,
    set,
    reset(): void {
      state.policy = 'regular'
      state.observed = 'regular'
      state.history = ['regular']
      state.hides = 0
      state.shows = 0
      state.windows = []
    }
  }
})

vi.mock('electron', () => ({
  app: {
    setActivationPolicy: (p: 'regular' | 'accessory') => mac.set(p),
    dock: {
      isVisible: () => mac.state.observed === 'regular',
      show: () => {
        mac.state.shows++
        mac.set('regular')
        return Promise.resolve()
      }
    }
  },
  BrowserWindow: mac.FakeWindow,
  ipcMain: { on: () => {}, removeListener: () => {} },
  screen: {
    // A notched 14" built-in panel.
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      workArea: { x: 0, y: 38, width: 1512, height: 944 },
      internal: true
    }),
    on: () => {},
    removeListener: () => {}
  }
}))

vi.mock('./main-window', () => ({ getMainWindow: () => null, sendToMain: () => {} }))

vi.mock('../core/agent-status-mirror', () => ({
  onNodeStateChange: () => () => {},
  onNodeNowChange: () => () => {},
  onMirrorFlush: () => () => {}
}))

import { applyNotchHudSettings, destroyNotchHud, initNotchHud, type NotchHudTunables } from './notch-hud'

const tunables = (enabled: boolean): NotchHudTunables => ({
  enabled,
  notchWidth: 168,
  align: 'center',
  offsetY: 0,
  hoverExpand: true,
  percentMode: 'used',
  reduceMotion: 'system'
})

describe('Notch HUD and the Dock (issue #1470)', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  beforeEach(() => {
    mac.reset()
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  })

  afterEach(() => {
    destroyNotchHud()
    Object.defineProperty(process, 'platform', realPlatform)
  })

  it('never asks macOS to take the app out of the Dock, from creation through first show', () => {
    initNotchHud({ getNodeTitle: () => undefined }, tunables(true))
    expect(mac.state.windows).toHaveLength(1)
    // Right after creation: the window in which the tile used to be gone.
    expect(mac.state.hides).toBe(0)
    expect(mac.state.policy).toBe('regular')

    mac.state.windows[0].finishLoad()
    expect(mac.state.hides).toBe(0)
    expect(mac.state.history).toEqual(['regular'])
    // Nothing was hidden, so nothing had to be restored either: a hide followed by `dock.show()`
    // is the cycle that left the app in the Dock twice (issue #1305).
    expect(mac.state.shows).toBe(0)
  })

  it('still puts the HUD on every Space and over full-screen apps', () => {
    initNotchHud({ getNodeTitle: () => undefined }, tunables(true))
    const hud = mac.state.windows[0]
    expect(hud.allWorkspaces).toHaveLength(1)
    expect(hud.allWorkspaces[0].visible).toBe(true)
    expect(hud.allWorkspaces[0].options?.visibleOnFullScreen).toBe(true)
    // The precondition for skipping the process transform: a panel is non-activating and joins
    // full-screen Spaces by its own window class, so it does not need the app to be a UI element.
    expect(hud.options.type).toBe('panel')
  })

  it('does not hide the Dock when the HUD is switched off and on again in Settings', () => {
    initNotchHud({ getNodeTitle: () => undefined }, tunables(true))
    mac.state.windows[0].finishLoad()
    applyNotchHudSettings(tunables(false))
    applyNotchHudSettings(tunables(true))
    expect(mac.state.windows).toHaveLength(2)
    mac.state.windows[1].finishLoad()
    expect(mac.state.hides).toBe(0)
    expect(mac.state.history).toEqual(['regular'])
  })
})
