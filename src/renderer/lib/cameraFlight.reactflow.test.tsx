// @vitest-environment jsdom
//
// The seam `cameraFlight.test.ts` cannot see. That file drives the pan/zoom engine directly; Canvas
// reaches it through React Flow: `useReactFlow().setViewport` for the write, the `onMove` prop for
// the feed. The tracker tells its own frames from a stranger's by the `ease` it hands down, so it
// only works if React Flow (a) passes that `ease` on to the engine and (b) raises `onMove` inside
// the frame that `ease` announced. Both are checked here on a mounted `<ReactFlow>`, wired exactly
// the way Canvas wires it. If an upgrade drops either, the first test fails: every one of our own
// frames would read as a stranger and the mid-flight zoom would be back (issue #1401).
import { act, useMemo } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ReactFlow, ReactFlowProvider, useReactFlow, type Viewport } from '@xyflow/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCameraFlight, type CameraFlight } from './cameraFlight'
import { flyToNodeFocus, viewportForNodeFocus } from './nodeFocus'

vi.hoisted(() => {
  // Before the engine is imported: its timer captures the clock and the frame callback once.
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
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PANE = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0 }
const A = { x: 0, y: 0, width: 600, height: 400 }
const B = { x: 700, y: 0, width: 600, height: 400 }
const C = { x: 1400, y: 0, width: 600, height: 400 }
const START = viewportForNodeFocus({}, A, PANE, 0.8)!

interface Rig {
  flight: CameraFlight
  getViewport: () => Viewport
  getZoom: () => number
  setViewport: (v: Viewport) => Promise<boolean>
}
let rig: Rig

/** Canvas, cut down to its camera lines: the flight built off `useReactFlow()`, fed by `onMove`. */
function CanvasCamera(): React.JSX.Element {
  const { getZoom, getViewport, setViewport } = useReactFlow()
  const flight = useMemo(
    () => createCameraFlight({ getZoom, setViewport }),
    [getZoom, setViewport]
  )
  rig = { flight, getViewport, getZoom, setViewport }
  return (
    <ReactFlow
      nodes={[]}
      edges={[]}
      defaultViewport={START}
      minZoom={0.05}
      maxZoom={4}
      onMove={() => flight.noteMove()}
    />
  )
}

let root: Root | null = null
const advance = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  // jsdom lays nothing out; the engine interpolates against the pane's size.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(PANE as DOMRect)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ReactFlowProvider>
        <CanvasCamera />
      </ReactFlowProvider>
    )
  })
})
afterEach(() => {
  advance(3000)
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
afterAll(() => {
  vi.useRealTimers()
})

describe('the camera flight through a mounted <ReactFlow>', () => {
  it('hears its own frames: mid-flight the zoom to keep is the destination, not the live zoom', () => {
    expect(rig.getViewport()).toEqual(START)
    act(() => flyToNodeFocus(rig.flight, {}, B, PANE, false))
    advance(130)
    // The camera really is mid-flight, zoom pulled out…
    expect(rig.getZoom()).toBeLessThan(0.8)
    // …and the flight still answers for where it is heading.
    expect(rig.flight.restingZoom()).toBe(0.8)

    act(() => flyToNodeFocus(rig.flight, {}, C, PANE, false))
    advance(70)
    act(() => flyToNodeFocus(rig.flight, {}, B, PANE, false))
    advance(70)
    act(() => flyToNodeFocus(rig.flight, {}, C, PANE, false))
    advance(1000)
    expect(rig.getViewport()).toEqual(viewportForNodeFocus({}, C, PANE, 0.8))
  })

  it("hears a stranger: a camera write that is not a flight retires the flight's zoom", () => {
    act(() => flyToNodeFocus(rig.flight, {}, B, PANE, false))
    advance(130)
    // What the wheel-zoom handler does: an instant `setViewport` from the same `useReactFlow()`.
    act(() => void rig.setViewport({ x: 10, y: 20, zoom: 0.33 }))
    expect(rig.flight.restingZoom()).toBe(0.33)

    act(() => flyToNodeFocus(rig.flight, {}, C, PANE, false))
    advance(1000)
    expect(rig.getViewport()).toEqual(viewportForNodeFocus({}, C, PANE, 0.33))
  })
})
