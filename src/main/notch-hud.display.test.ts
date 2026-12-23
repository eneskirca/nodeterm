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
    readonly pushes: Array<{ width: number; fused: boolean }> = []
    private destroyed = false
    readonly webContents = {
      on: (): void => {},
      send: (_channel: string, push: { width: number; fused: boolean }): void => {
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

import { destroyNotchHud, initNotchHud } from './notch-hud'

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
const start = (...displays: FakeDisplay[]): void => {
  mac.state.displays = displays
  initNotchHud(
    { getNodeTitle: () => undefined },
    { enabled: true, notchWidth: 168, align: 'center', offsetY: 0, hoverExpand: true, percentMode: 'used' }
  )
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
