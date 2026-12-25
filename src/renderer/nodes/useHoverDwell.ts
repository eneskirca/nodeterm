import { useEffect, useMemo, useRef, useState } from 'react'
import { useSettings } from '../state/settings'
import {
  hoverTakesKeyboard,
  pointerLeaveRearmsGuard,
  resolveFocusFollowsPointer
} from '../lib/terminalFocusMode'
import { isZoomModifierHeld } from '../lib/zoomModifier'

/** While Cmd/Ctrl is held the user is zooming the canvas; how often to look again. */
const ZOOM_RECHECK_MS = 200

export interface HoverDwell {
  /** The guard is up: the wheel pans the canvas and a drag moves the node. */
  armed: boolean
  setArmed: (armed: boolean) => void
  cancelDwell: () => void
  /** The pointer entered the body (or a drag that started on the guard ended there). */
  onBodyEnter: () => void
  onBodyLeave: () => void
  /** A press may start a node drag, so the dwell waits for the release to say which it was. */
  onGuardPress: () => void
}

/**
 * The hover guard's timing, for every node that has one: a terminal (`TerminalNode`) and every
 * other body that would otherwise take the wheel (`useContentGuard`, issue #1390). One copy, so
 * `settings.panHoverDelay` and `settings.terminalFocusFollowsPointer` mean the same everywhere:
 *
 * - The guard comes down `panHoverDelay` ms after the pointer entered. 0 is not special-cased: it
 *   comes down on the next timer tick.
 * - Click to focus (`terminalFocusFollowsPointer` off): hovering never lowers it, only a click.
 * - While a zoom modifier is held the dwell waits, so Cmd/Ctrl+wheel keeps zooming the canvas.
 *
 * `onDwell` runs right after a dwell lowered the guard. Both settings are read when an event or a
 * timer fires, not when it was scheduled.
 */
export function useHoverDwell(onDwell?: () => void): HoverDwell {
  const [armed, setArmed] = useState(true)
  const delay = useSettings((s) => s.settings.panHoverDelay)
  const followsPointer = resolveFocusFollowsPointer(useSettings((s) => s.settings.terminalFocusFollowsPointer))
  const live = useRef({ delay, followsPointer, onDwell })
  live.current = { delay, followsPointer, onDwell }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const actions = useMemo(() => {
    const cancelDwell = (): void => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
    const enter = (): void => {
      timer.current = null
      // The setting can flip while this dwell is pending.
      if (!hoverTakesKeyboard(live.current.followsPointer)) return
      if (isZoomModifierHeld()) {
        timer.current = setTimeout(enter, ZOOM_RECHECK_MS)
        return
      }
      setArmed(false)
      live.current.onDwell?.()
    }
    return {
      setArmed,
      cancelDwell,
      onGuardPress: cancelDwell,
      onBodyEnter: (): void => {
        cancelDwell()
        if (!hoverTakesKeyboard(live.current.followsPointer)) return
        timer.current = setTimeout(enter, live.current.delay)
      },
      onBodyLeave: (): void => {
        cancelDwell()
        if (pointerLeaveRearmsGuard(live.current.followsPointer)) setArmed(true)
      }
    }
  }, [])

  // Switching to click to focus cancels a dwell that was already counting down.
  useEffect(() => {
    if (!followsPointer) actions.cancelDwell()
  }, [followsPointer, actions])
  useEffect(() => actions.cancelDwell, [actions])

  return { armed, ...actions }
}
