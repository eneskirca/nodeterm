// @vitest-environment jsdom
//
// Issue #1401: fast repeated ⌘←/→ left the canvas zoomed out.
//
// Everything here runs against the REAL pan/zoom engine the canvas uses (`XYPanZoom`, i.e. the
// engine's own transitions and its own interpolation), under a fake clock. A hand-rolled camera
// would only prove the tracker agrees with our idea of the engine; the bug lived in what the engine
// really does mid-flight, and in what it really reports when a flight is replaced.
import { XYPanZoom, PanOnScrollMode, type Viewport } from '@xyflow/system'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createCameraFlight, type CameraFlight } from './cameraFlight'
import { CAMERA_TRAVEL_MS, flyToNodeFocus, flyToPoint, viewportForNodeFocus } from './nodeFocus'

vi.hoisted(() => {
  // The engine's timer captures `performance` and `requestAnimationFrame` ONCE, at import, so the
  // fake clock has to be in place before the engine is loaded, and stay for the whole file.
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
      'Date'
    ]
  })
})

const PANE = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0 }

/** A camera wired the way `<ReactFlow>` wires it: the engine, the store's live transform, and the
 *  `onMove` feed. `tracked: false` leaves the feed unconnected, for the engine-only pins. */
function camera(initial: Viewport, { tracked = true } = {}) {
  const domNode = document.createElement('div')
  domNode.getBoundingClientRect = () => PANE as DOMRect
  document.body.appendChild(domNode)
  let transform: [number, number, number] = [initial.x, initial.y, initial.zoom]
  const moves: Viewport[] = []
  let flight: CameraFlight | null = null
  const panZoom = XYPanZoom({
    domNode,
    minZoom: 0.05,
    maxZoom: 4,
    translateExtent: [
      [-Infinity, -Infinity],
      [Infinity, Infinity]
    ],
    viewport: initial,
    // React Flow's `onMove`.
    onPanZoom: (_e, vp) => {
      moves.push(vp)
      flight?.noteMove()
    },
    onDraggingChange: () => {}
  })
  panZoom.update({
    noWheelClassName: 'nowheel',
    noPanClassName: 'nopan',
    userSelectionActive: false,
    panOnScroll: false,
    panOnDrag: true,
    panOnScrollMode: PanOnScrollMode.Free,
    panOnScrollSpeed: 0.5,
    preventScrolling: true,
    zoomOnPinch: true,
    zoomOnScroll: true,
    zoomOnDoubleClick: false,
    zoomActivationKeyPressed: false,
    lib: 'react',
    // The store's `transform`: what `getZoom()` / `getViewport()` read, mid-flight included.
    onTransformChange: (t) => (transform = t),
    connectionInProgress: false,
    paneClickDistance: 0,
    selectionOnDrag: false
  })
  const getZoom = (): number => transform[2]
  /** Every camera write that reaches the engine, animated or not. */
  const writes: Viewport[] = []
  const setViewport = async (
    viewport: Viewport,
    options?: { duration?: number; ease?: (t: number) => number }
  ): Promise<boolean> => {
    writes.push(viewport)
    await panZoom.setViewport(viewport, options)
    return true
  }
  if (tracked) flight = createCameraFlight({ getZoom, setViewport })
  return {
    moves,
    writes,
    flight: flight as CameraFlight,
    getViewport: (): Viewport => ({ x: transform[0], y: transform[1], zoom: transform[2] }),
    getZoom,
    /** A camera write that is NOT one of our flights: a wheel, a pinch, another command. */
    setViewport
  }
}
type Camera = ReturnType<typeof camera>

// Three terminals in a row, as in the report.
const A = { x: 0, y: 0, width: 600, height: 400 }
const B = { x: 700, y: 0, width: 600, height: 400 }
const C = { x: 1400, y: 0, width: 600, height: 400 }
const RECTS = { A, B, C }
type Stop = keyof typeof RECTS

/** One ⌘←/→ press that lands on `stop`: what `Canvas.frameNode` does with the node's rect. */
const press = (cam: Camera, stop: Stop, zoomToNode: boolean): void =>
  flyToNodeFocus(cam.flight, {}, RECTS[stop], PANE, zoomToNode)

const settle = (): void => {
  vi.advanceTimersByTime(1000)
}

/** Advance to the next animation frame boundary, so two flights can be compared frame for frame
 *  (the fake clock draws frames on a fixed 16ms grid, whatever instant a flight was issued at). */
const toFrameBoundary = (): void => {
  const into = performance.now() % 16
  if (into) vi.advanceTimersByTime(16 - into)
}

/** Where the same presses end when each one is allowed to land first. */
function takenSlowly(start: Viewport, stops: Stop[], zoomToNode: boolean): Viewport {
  const cam = camera(start)
  for (const stop of stops) {
    press(cam, stop, zoomToNode)
    settle()
  }
  return cam.getViewport()
}

/** The canvas at rest on A, at a zoom the user chose. */
const onA = (zoom: number): Viewport => viewportForNodeFocus({}, A, PANE, zoom)!

afterEach(() => {
  // Let every flight land: the engine's timer is module state shared by the whole file.
  vi.advanceTimersByTime(3000)
  document.body.innerHTML = ''
})
afterAll(() => {
  vi.useRealTimers()
})

describe('the engine fact the bug was built on', () => {
  it('an animated move between two viewports of the SAME zoom pulls the zoom out mid-flight', () => {
    const cam = camera(onA(1), { tracked: false })
    const target = viewportForNodeFocus({}, B, PANE, 1)!
    void cam.setViewport(target, { duration: CAMERA_TRAVEL_MS })
    vi.advanceTimersByTime(150)
    // Halfway there the live zoom is a value nobody chose.
    expect(cam.getZoom()).toBeLessThan(0.9)
    settle()
    expect(cam.getViewport()).toEqual(target)
  })

  it('a flight that is replaced mid-air starts from the live camera, and lands exactly', () => {
    const cam = camera(onA(1), { tracked: false })
    void cam.setViewport(viewportForNodeFocus({}, B, PANE, 1)!, { duration: CAMERA_TRAVEL_MS })
    vi.advanceTimersByTime(120)
    const target = viewportForNodeFocus({}, C, PANE, 1)!
    void cam.setViewport(target, { duration: CAMERA_TRAVEL_MS })
    settle()
    // So the engine itself never loses a landing: what was lost was the DESTINATION's zoom.
    expect(cam.getViewport()).toEqual(target)
  })
})

describe('rapid ⌘←/→ ends where the same presses, taken slowly, end (#1401)', () => {
  for (const zoomToNode of [false, true]) {
    const mode = zoomToNode ? 'zoom to node' : 'keep my zoom'

    it(`${mode}: the report, two presses 120ms apart`, () => {
      const start = onA(1)
      const cam = camera(start)
      press(cam, 'B', zoomToNode)
      vi.advanceTimersByTime(120)
      // Mid-flight: the live zoom is pulled out. This is the value that used to be kept.
      expect(cam.getZoom()).toBeLessThan(1)
      press(cam, 'C', zoomToNode)
      settle()
      expect(cam.getViewport()).toEqual(takenSlowly(start, ['B', 'C'], zoomToNode))
    })

    it(`${mode}: whenever the second press falls in the first flight`, () => {
      const start = onA(0.8)
      const slow = takenSlowly(start, ['B', 'C'], zoomToNode)
      // 0ms = both presses in one frame, before the first flight has even started; 320ms = just
      // after it landed. Odd steps so presses land between frames as well as on them.
      for (let gap = 0; gap <= 320; gap += 7) {
        const cam = camera(start)
        press(cam, 'B', zoomToNode)
        vi.advanceTimersByTime(gap)
        press(cam, 'C', zoomToNode)
        settle()
        expect(cam.getViewport(), `second press after ${gap}ms`).toEqual(slow)
      }
    })

    it(`${mode}: a burst that goes right, right, left, right`, () => {
      const start = onA(0.6)
      const stops: Stop[] = ['B', 'C', 'B', 'C']
      const slow = takenSlowly(start, stops, zoomToNode)
      for (const gap of [0, 16, 40, 90, 150, 240]) {
        const cam = camera(start)
        for (const stop of stops) {
          press(cam, stop, zoomToNode)
          vi.advanceTimersByTime(gap)
        }
        settle()
        expect(cam.getViewport(), `presses ${gap}ms apart`).toEqual(slow)
      }
    })
  }

  it('keep my zoom: the zoom survives the burst untouched, not approximately', () => {
    const cam = camera(onA(0.73))
    for (const stop of ['B', 'C', 'B', 'A', 'B', 'C'] as Stop[]) {
      press(cam, stop, false)
      vi.advanceTimersByTime(45)
    }
    settle()
    expect(cam.getZoom()).toBe(0.73)
  })

  it('a minimap click during a travel keeps the zoom the travel was heading to', () => {
    const start = onA(1)
    const slow = camera(start)
    press(slow, 'B', false)
    settle()
    flyToPoint(slow.flight, { x: 1700, y: 200 }, PANE.width, PANE.height)
    settle()

    const fast = camera(start)
    press(fast, 'B', false)
    vi.advanceTimersByTime(130)
    flyToPoint(fast.flight, { x: 1700, y: 200 }, PANE.width, PANE.height)
    vi.advanceTimersByTime(110)
    // …and a second click before the first has landed.
    flyToPoint(fast.flight, { x: 1700, y: 200 }, PANE.width, PANE.height)
    settle()

    expect(fast.getViewport()).toEqual(slow.getViewport())
    expect(fast.getZoom()).toBe(1)
    // The point is in the middle of the pane.
    expect(fast.getViewport()).toEqual({ x: 600 - 1700, y: 400 - 200, zoom: 1 })
  })

  it('a minimap double-click lands on the node at the zoom the canvas had', () => {
    // One gesture, two travels: the first click pans to the pointer, and the second click of the
    // double-click goes to the node while that pan is still in the air. No fast fingers needed.
    const start = onA(0.9)
    for (const dblClickMs of [60, 150, 280]) {
      const cam = camera(start)
      flyToPoint(cam.flight, { x: 1500, y: 260 }, PANE.width, PANE.height)
      vi.advanceTimersByTime(dblClickMs)
      press(cam, 'C', false)
      settle()
      expect(cam.getViewport(), `second click after ${dblClickMs}ms`).toEqual(
        viewportForNodeFocus({}, C, PANE, 0.9)
      )
    }
  })
})

describe('the zoom to keep', () => {
  it('is the live zoom at rest, the destination in the air, the live zoom again once landed', () => {
    const cam = camera(onA(1))
    expect(cam.flight.restingZoom()).toBe(1)

    const target = viewportForNodeFocus({}, B, PANE)! // fitted: a different zoom
    expect(target.zoom).not.toBe(1)
    cam.flight.flyTo(target, CAMERA_TRAVEL_MS)
    // Before the first frame, mid-flight, and on the landing frame.
    expect(cam.flight.restingZoom()).toBe(target.zoom)
    vi.advanceTimersByTime(150)
    expect(cam.getZoom()).not.toBe(target.zoom)
    expect(cam.flight.restingZoom()).toBe(target.zoom)
    settle()
    expect(cam.getZoom()).toBe(target.zoom)

    // Landed: the destination is retired, so a later zoom by the user is what gets kept.
    void cam.setViewport({ ...cam.getViewport(), zoom: 0.5 })
    expect(cam.flight.restingZoom()).toBe(0.5)
  })

  it('follows the user when a wheel or a pinch takes the camera mid-flight', () => {
    const cam = camera(onA(1))
    press(cam, 'B', false)
    vi.advanceTimersByTime(120)
    // A wheel zoom is an instant camera write: it kills the flight, and nothing reports that.
    void cam.setViewport({ x: -40, y: 10, zoom: 0.4 })
    expect(cam.flight.restingZoom()).toBe(0.4)
    vi.advanceTimersByTime(400)
    expect(cam.getViewport()).toEqual({ x: -40, y: 10, zoom: 0.4 })

    // The next travel keeps the zoom the user just chose, not the one the dead flight had.
    press(cam, 'C', false)
    settle()
    expect(cam.getViewport()).toEqual(viewportForNodeFocus({}, C, PANE, 0.4))
  })

  it('follows the user when the wheel lands before the flight has drawn a frame', () => {
    const cam = camera(onA(1))
    press(cam, 'B', false)
    void cam.setViewport({ x: 5, y: 5, zoom: 2 })
    expect(cam.flight.restingZoom()).toBe(2)
    settle()
    // The instant write cancelled the flight outright.
    expect(cam.getViewport()).toEqual({ x: 5, y: 5, zoom: 2 })
  })

  it("is the live zoom while another command's animation flies (fit view, a zoom preset)", () => {
    const cam = camera(onA(1))
    press(cam, 'B', false)
    vi.advanceTimersByTime(100)
    // Not one of ours: issued straight at the engine, with the engine's own ease.
    void cam.setViewport({ x: 0, y: 0, zoom: 0.25 }, { duration: 200 })
    vi.advanceTimersByTime(100)
    expect(cam.flight.restingZoom()).toBe(cam.getZoom())
    settle()
    expect(cam.flight.restingZoom()).toBe(0.25)
  })

  it('is the live zoom when there is no pane to move', async () => {
    const flight = createCameraFlight({ getZoom: () => 0.9, setViewport: async () => false })
    flight.flyTo({ x: 1, y: 2, zoom: 3 }, CAMERA_TRAVEL_MS)
    await Promise.resolve()
    await Promise.resolve()
    expect(flight.restingZoom()).toBe(0.9)
  })
})

describe('a flight costs what the plain animated move cost', () => {
  it('draws the same frames as the engine does by default', () => {
    const target = viewportForNodeFocus({}, C, PANE)!
    const plain = camera(onA(1), { tracked: false })
    toFrameBoundary()
    void plain.setViewport(target, { duration: CAMERA_TRAVEL_MS })
    settle()

    const ours = camera(onA(1))
    toFrameBoundary()
    ours.flight.flyTo(target, CAMERA_TRAVEL_MS)
    settle()

    expect(plain.moves.length).toBeGreaterThan(10)
    // Same curve, same number of camera moves: nothing extra to persist, redraw or send.
    expect(ours.moves).toEqual(plain.moves)
  })

  it('is one camera write per press, however fast the presses come', () => {
    const cam = camera(onA(1))
    const stops: Stop[] = ['B', 'C', 'B', 'C', 'B']
    for (const stop of stops) {
      press(cam, stop, false)
      vi.advanceTimersByTime(30)
    }
    settle()
    expect(cam.writes).toHaveLength(stops.length)
  })

  it('leaves the camera alone when the node cannot be framed', () => {
    const cam = camera(onA(1))
    flyToNodeFocus(cam.flight, {}, B, { ...PANE, width: 0, height: 0, right: 0, bottom: 0 }, false)
    flyToPoint(cam.flight, { x: 9, y: 9 }, 0, 0)
    settle()
    expect(cam.writes).toHaveLength(0)
    expect(cam.getViewport()).toEqual(onA(1))
  })
})
