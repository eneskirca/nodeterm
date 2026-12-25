import type { Viewport } from '@xyflow/system'

/**
 * The camera's programmatic flights, and the one question a second flight has to ask the first:
 * **which zoom is the camera heading to?**
 *
 * Why this exists (issue #1401). An animated `setViewport` does not travel in a straight line: the
 * engine interpolates with the "smooth zoom" curve, which pulls the zoom OUT while it pans and
 * brings it back in at the end, even between two viewports of the SAME zoom. So for the 300ms of a
 * flight the live zoom (`getZoom()`, `getViewport().zoom`) is a number nobody chose. A travel that
 * keeps the zoom ("Zoom when going to a node" off, a minimap click) used to read that live zoom as
 * "the zoom to keep": a second travel started mid-flight captured the pulled-out zoom, made it its
 * own destination, and the camera stayed zoomed out. Every further fast press ratcheted it down.
 *
 * The rule this module enforces: **a destination is never derived from a mid-flight read.** While
 * one of our flights is in the air, the zoom to keep is the zoom that flight is heading to
 * (`restingZoom`), which is exactly what the live zoom will be once it lands. So any burst of
 * travels ends where the same travels, taken slowly, would end.
 *
 * Knowing "our flight is still in the air" is the hard half, because an interrupted flight reports
 * nothing: the engine's promise resolves on landing only, and a wheel, a pinch, a drag or another
 * command's animation can take the camera away at any frame. A destination kept past that point
 * would be a stale zoom forced back on the user at their next travel. So the destination is
 * dropped the moment anything that is NOT one of our flights moves the camera, and telling the two
 * apart needs no timing guess: the engine calls a flight's `ease` once per frame, immediately
 * before it applies that frame, so a frame announced by our `ease` is ours and every other camera
 * move (`noteMove` sees them all, fed from React Flow's `onMove`) is somebody else's.
 */
export interface CameraFlight {
  /** Animate the camera to `viewport`. One camera write, exactly like the `setViewport` it wraps. */
  flyTo(viewport: Viewport, duration: number): void
  /** Every camera move, ours or not: call it from React Flow's `onMove`. */
  noteMove(): void
  /**
   * The zoom a move that KEEPS the zoom must hold: where the flight in the air is heading, else the
   * live zoom. Never read `getZoom()` for that — mid-flight it is a pulled-out value (see above).
   */
  restingZoom(): number
}

/** What the tracker needs from React Flow (`useReactFlow()` satisfies it as is). */
export interface CameraPort {
  /** The LIVE zoom, mid-flight included. */
  getZoom(): number
  setViewport(
    viewport: Viewport,
    options: { duration: number; ease: (t: number) => number }
  ): Promise<boolean>
}

/**
 * Cubic in-out: the curve the engine applies to an animated `setViewport` given no `ease`. Passing
 * our own is the only way to hear a flight's frames, so it has to be this exact curve or every
 * "go to node" would change its feel. `cameraFlight.test.ts` compares the two frame for frame.
 */
const easeCubicInOut = (t: number): number =>
  ((t *= 2) <= 1 ? t * t * t : (t -= 2) * t * t + 2) / 2

export function createCameraFlight(port: CameraPort): CameraFlight {
  /** Where the flight in the air is heading; null when the camera is at rest or not ours. */
  let heading: Viewport | null = null
  /** Set by a flight's `ease`, consumed by the camera move that frame produces. */
  let ownFrame = false

  // ONE ease for every flight, superseded ones included: a flight that was just replaced still
  // gets a last frame before its successor starts, and that frame is ours too. Treating it as a
  // stranger would drop the destination of the very flight that replaced it.
  const ease = (t: number): number => {
    ownFrame = true
    return easeCubicInOut(t)
  }

  return {
    flyTo(viewport, duration) {
      // A private copy: it doubles as this flight's identity for the landing check below.
      const mine = { ...viewport }
      heading = mine
      ownFrame = false
      const landed = (): void => {
        if (heading === mine) heading = null
      }
      // Resolves on landing (or at once, with no pane to move). An interrupted flight never
      // resolves: `noteMove` is what retires it.
      void port.setViewport(viewport, { duration, ease }).then(landed, landed)
    },
    noteMove() {
      const own = ownFrame
      ownFrame = false
      // Not announced by our `ease`: a stranger moved the camera, so it is no longer heading where
      // we sent it. (The landing frame is not announced either, and dropping the destination there
      // costs nothing: it is, to the bit, the viewport the camera now has.)
      if (!own) heading = null
    },
    restingZoom() {
      return heading ? heading.zoom : port.getZoom()
    }
  }
}
