// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The notch panel and Settings → Appearance → Reduce Motion.
 *
 * The panel is its own window with no settings store, so the setting reaches it inside the push it
 * already receives (`reduceMotion`), and the panel resolves "System" against the OS preference
 * itself. hud.css keys every reduce rule on `:root[data-nt-reduce-motion='on']`, so the attribute
 * on the document element is the whole contract this file pins:
 *
 *  - before the first push it follows the OS (the panel paints before main has pushed anything);
 *  - On and Off override the OS, System follows it live;
 *  - a value that is neither (settings.json is hand-editable) is treated as System.
 *
 * This loads the real entry module (`./main`), so it is the wiring that is under test, not a copy
 * of the three lines that do it.
 */

type Push = Record<string, unknown>

/** A `matchMedia('(prefers-reduced-motion: reduce)')` the test can flip, as macOS does live. */
class FakeMotionQuery {
  matches: boolean
  private listeners = new Set<() => void>()
  constructor(matches: boolean) {
    this.matches = matches
  }
  addEventListener(_type: string, cb: () => void): void {
    this.listeners.add(cb)
  }
  removeEventListener(_type: string, cb: () => void): void {
    this.listeners.delete(cb)
  }
  /** The OS setting changed. */
  set(matches: boolean): void {
    this.matches = matches
    for (const cb of this.listeners) cb()
  }
  get listenerCount(): number {
    return this.listeners.size
  }
}

const basePush = (reduceMotion: unknown): Push => ({
  rows: [],
  bar: 37,
  width: 1512,
  notchWidth: 168,
  notchCenterX: 756,
  hoverExpand: true,
  percentMode: 'used',
  reduceMotion,
  fused: true,
  anchor: 'right',
  capsuleX: 672,
  capsuleTop: 0,
  panelLeft: 500,
  panelWidth: 420
})

const attr = (): string | undefined => document.documentElement.dataset.ntReduceMotion

describe('the notch panel follows the Reduce Motion setting', () => {
  let os: FakeMotionQuery
  let push: (p: Push) => void

  /** Open the panel's page with the OS preference at `osReduced`. */
  async function open(osReduced: boolean): Promise<void> {
    os = new FakeMotionQuery(osReduced)
    window.matchMedia = ((query: string) => {
      expect(query).toBe('(prefers-reduced-motion: reduce)')
      return os
    }) as unknown as typeof window.matchMedia
    ;(window as unknown as { hud: unknown }).hud = {
      onRows: (cb: (p: Push) => void) => {
        push = cb
        return () => {}
      },
      setIgnoreMouse: () => {},
      focusNode: () => {},
      setExpanded: () => {},
      dismiss: () => {}
    }
    await import('./main')
  }

  beforeEach(() => {
    // The entry module starts a 20 s refresh interval; fake timers keep it out of the worker.
    vi.useFakeTimers()
    vi.resetModules()
    // The sprites are drawn on a canvas at import; jsdom has none and logs once per attempt. The
    // art module already falls back when there is no context, which is all this file needs.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    document.body.innerHTML = '<div id="hud"></div>'
    delete document.documentElement.dataset.ntReduceMotion
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('follows the OS before main has pushed anything', async () => {
    await open(true)
    expect(attr()).toBe('on')
  })

  it('is off before the first push when the OS does not ask for it', async () => {
    await open(false)
    expect(attr()).toBe('off')
  })

  it('On reduces motion even though the OS does not ask for it', async () => {
    await open(false)
    push(basePush('on'))
    expect(attr()).toBe('on')
  })

  it('Off keeps motion even though the OS asks to reduce it', async () => {
    await open(true)
    push(basePush('off'))
    expect(attr()).toBe('off')
  })

  it('System follows the OS, and a live OS change, without a new push', async () => {
    await open(false)
    push(basePush('system'))
    expect(attr()).toBe('off')
    os.set(true)
    expect(attr()).toBe('on')
    os.set(false)
    expect(attr()).toBe('off')
  })

  it('an OS change does not undo On or Off', async () => {
    await open(false)
    push(basePush('on'))
    os.set(true)
    os.set(false)
    expect(attr()).toBe('on')
    push(basePush('off'))
    os.set(true)
    expect(attr()).toBe('off')
  })

  it('goes back to following the OS when the setting returns to System', async () => {
    await open(true)
    push(basePush('off'))
    expect(attr()).toBe('off')
    push(basePush('system'))
    expect(attr()).toBe('on')
  })

  it('treats a value that is not one of the three as System', async () => {
    await open(true)
    push(basePush('off'))
    for (const junk of ['yes', 1, null, undefined, { on: true }]) {
      push(basePush(junk))
      expect(attr(), String(junk)).toBe('on')
      push(basePush('off'))
    }
  })

  it('does not write the attribute again for a push that repeats the setting', async () => {
    // Pushes arrive on every session change; only a changed setting may touch the document.
    await open(false)
    push(basePush('on'))
    const observer = new MutationObserver(() => {})
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-nt-reduce-motion'] })
    push(basePush('on'))
    push(basePush('on'))
    expect(observer.takeRecords()).toEqual([])
    // Non-vacuous: the observer does see the write a changed setting makes.
    push(basePush('off'))
    expect(observer.takeRecords()).toHaveLength(1)
    observer.disconnect()
  })

  it('listens to the OS preference exactly once', async () => {
    await open(false)
    push(basePush('system'))
    push(basePush('on'))
    push(basePush('system'))
    expect(os.listenerCount).toBe(1)
  })
})
