import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Notch HUD's window follows the notch when the displays change while the app runs
 * (issue #1277). `pickHudDisplay` decides (notch-hud-geometry.test.ts covers every arrangement);
 * this pins the wiring: the controller asks it on creation and again on every `screen` event, and
 * the shape it pushes is computed for the display the window was put on.
 */
interface FakeDisplay {
  bounds: { x: number; y: number; width: number; height: number }
  workArea: { x: number; y: number; width: number; height: number }
  internal: boolean
}

const mac = vi.hoisted(() => {
  const state = {
    /** `displays[0]` is the primary one. */
    displays: [] as unknown[],
    listeners: new Map<string, Set<() => void>>(),
    windows: [] as FakeWindow[]
  }
  class FakeWindow {
    bounds: { x: number; y: number; width: number; height: number }
    readonly pushes: Array<{ width: number; fused: boolean; reduceMotion?: unknown }> = []
    private destroyed = false
    readonly webContents = {
      on: (): void => {},
      send: (_channel: string, push: { width: number; fused: boolean; reduceMotion?: unknown }): void => {
        this.pushes.push(push)
      }
    }
    constructor(o: { x: number; y: number; width: number; height: number }) {
      this.bounds = { x: o.x, y: o.y, width: o.width, height: o.height }
      state.windows.push(this)
    }
    setBounds(b: { x: number; y: number; width: number; height: number }): void {
      this.bounds = b
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      return this.bounds
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
    setAlwaysOnTop(): void {}
    setVisibleOnAllWorkspaces(): void {}
    setIgnoreMouseEvents(): void {}
    on(): void {}
    loadFile(): Promise<void> {
      return Promise.resolve()
    }
    loadURL(): Promise<void> {
      return Promise.resolve()
    }
  }
  return { state, FakeWindow }
})

vi.mock('electron', () => ({
  app: { dock: { isVisible: () => true, show: () => Promise.resolve() } },
  BrowserWindow: mac.FakeWindow,
  ipcMain: { on: () => {}, removeListener: () => {} },
  screen: {
    getPrimaryDisplay: () => mac.state.displays[0],
    getAllDisplays: () => mac.state.displays,
    on: (event: string, cb: () => void) => {
      const set = mac.state.listeners.get(event) ?? new Set()
      mac.state.listeners.set(event, set.add(cb))
    },
    removeListener: (event: string, cb: () => void) => mac.state.listeners.get(event)?.delete(cb)
  }
}))
vi.mock('./main-window', () => ({ getMainWindow: () => null, sendToMain: () => {} }))
vi.mock('../core/agent-status-mirror', () => ({
  onNodeStateChange: () => () => {},
  onNodeNowChange: () => () => {},
  onMirrorFlush: () => () => {}
}))

import { applyNotchHudSettings, destroyNotchHud, initNotchHud, type NotchHudTunables } from './notch-hud'

const at = (x: number, y: number, width: number, height: number, bar: number, internal: boolean): FakeDisplay => ({
  bounds: { x, y, width, height },
  workArea: { x, y: y + bar, width, height: height - bar },
  internal
})
const builtIn = (x = 0, y = 0): FakeDisplay => at(x, y, 1512, 982, 37, true)
const external = (x = 0, y = 0): FakeDisplay => at(x, y, 2560, 1440, 24, false)

/** The displays changed: macOS reports the new arrangement, then Electron fires `event`. */
function change(event: string, ...displays: FakeDisplay[]): void {
  mac.state.displays = displays
  for (const cb of mac.state.listeners.get(event) ?? []) cb()
  vi.runOnlyPendingTimers()
}
function now(): { x: number; y: number; width: number; fused: boolean } {
  const w = mac.state.windows[0]
  const push = w.pushes[w.pushes.length - 1]
  // The push must describe the display the window is on, or the capsule is drawn off to one side.
  expect(push.width).toBe(w.bounds.width)
  return { x: w.bounds.x, y: w.bounds.y, width: w.bounds.width, fused: push.fused }
}
const tunables = (reduceMotion: NotchHudTunables['reduceMotion'] = 'system'): NotchHudTunables => ({
  enabled: true,
  notchWidth: 168,
  align: 'center',
  offsetY: 0,
  hoverExpand: true,
  percentMode: 'used',
  reduceMotion
})
const start = (...displays: FakeDisplay[]): void => {
  mac.state.displays = displays
  initNotchHud({ getNodeTitle: () => undefined }, tunables())
}

describe('Notch HUD — displays changing while the app runs (issue #1277)', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => {
    vi.useFakeTimers()
    mac.state.windows = []
    mac.state.listeners.clear()
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  })
  afterEach(() => {
    destroyNotchHud()
    Object.defineProperty(process, 'platform', realPlatform)
    vi.useRealTimers()
  })

  it('opens on the notched built-in even when an external display is primary', () => {
    start(external(), builtIn(2560, 100))
    expect(mac.state.windows[0].bounds).toMatchObject({ x: 2560, y: 100, width: 1512 })
  })

  it('stays on the notch when an external is added and then made primary', () => {
    start(builtIn())
    change('display-added', builtIn(), external(1512))
    expect(now()).toEqual({ x: 0, y: 0, width: 1512, fused: true })
    change('display-metrics-changed', external(), builtIn(-1512, 200))
    expect(now()).toEqual({ x: -1512, y: 200, width: 1512, fused: true })
  })

  it('falls back to a pill on the external when the lid closes, and returns when it opens', () => {
    start(external(), builtIn(2560))
    change('display-removed', external())
    expect(now()).toEqual({ x: 0, y: 0, width: 2560, fused: false })
    change('display-added', external(), builtIn(2560))
    expect(now()).toEqual({ x: 2560, y: 0, width: 1512, fused: true })
  })

  it('returns to the built-in when the primary external is unplugged', () => {
    start(external(), builtIn(2560))
    change('display-removed', builtIn())
    expect(now()).toEqual({ x: 0, y: 0, width: 1512, fused: true })
  })
})

/**
 * The panel is its own window and cannot read the app's settings, so Settings → Appearance →
 * Reduce Motion only reaches it inside the push it already receives. A push without the value
 * leaves the panel on the OS preference alone, which is what the setting exists to override.
 */
describe('Notch HUD — the Reduce Motion setting reaches the panel', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const lastPush = (): { reduceMotion?: unknown } => {
    const w = mac.state.windows[0]
    return w.pushes[w.pushes.length - 1]
  }
  beforeEach(() => {
    vi.useFakeTimers()
    mac.state.windows = []
    mac.state.listeners.clear()
    mac.state.displays = [builtIn()]
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  })
  afterEach(() => {
    destroyNotchHud()
    Object.defineProperty(process, 'platform', realPlatform)
    vi.useRealTimers()
  })

  it('sends the setting it started with', () => {
    initNotchHud({ getNodeTitle: () => undefined }, tunables('on'))
    change('display-metrics-changed', builtIn())
    expect(lastPush().reduceMotion).toBe('on')
  })

  it('sends a changed setting to the running panel without a restart', () => {
    initNotchHud({ getNodeTitle: () => undefined }, tunables('system'))
    change('display-metrics-changed', builtIn())
    expect(lastPush().reduceMotion).toBe('system')
    const before = mac.state.windows[0].pushes.length

    applyNotchHudSettings(tunables('off'))
    vi.runOnlyPendingTimers()

    expect(mac.state.windows).toHaveLength(1)
    expect(mac.state.windows[0].pushes.length).toBeGreaterThan(before)
    expect(lastPush().reduceMotion).toBe('off')
  })
})
