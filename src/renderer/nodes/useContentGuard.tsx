import { useEffect, useRef } from 'react'
import type { DragEvent as ReactDragEvent, ReactNode, RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useSettings } from '../state/settings'
import { focusDrivesGuard, resolveFocusFollowsPointer } from '../lib/terminalFocusMode'
import { isZoomModifierHeld } from '../lib/zoomModifier'
import { HoverGuard } from './HoverGuard'
import { useHoverDwell } from './useHoverDwell'

const FOCUSABLE = 'webview, iframe, a[href], button, input, select, textarea, video, audio, [tabindex], [contenteditable]'

/**
 * Hand a click on the guard to what lies under it. An embedded page is another document: it can be
 * given the keyboard, never the click, which is also all a terminal gets from a click on its guard.
 * Anything in our own document gets the click too, so a quick click on a file row, a note or a
 * button still does what it says.
 */
export function deliverGuardClick(host: HTMLElement, x: number, y: number): void {
  const target = document.elementFromPoint(x, y)
  if (!target || !host.contains(target)) return
  const focusable = target.closest<HTMLElement>(FOCUSABLE)
  if (focusable && host.contains(focusable)) focusable.focus({ preventScroll: true })
  if (target.matches('webview, iframe')) return
  // `buttons` must say what a real press says: an editor that tracks a drag from this mousedown
  // stops at the first move that reports different buttons.
  const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, detail: 1 }
  target.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }))
  target.dispatchEvent(new MouseEvent('mouseup', init))
  target.dispatchEvent(new MouseEvent('click', init))
}

export interface ContentGuard {
  /** Spread on the element that contains the content AND `overlay`. It must be positioned, and
   *  neither it nor an ancestor inside the node may be `nowheel`, or the guard's wheel is swallowed. */
  host: {
    ref: RefObject<HTMLDivElement>
    onMouseEnter: () => void
    onMouseLeave: () => void
    onDragEnter: () => void
    onDragLeave: (e: ReactDragEvent<HTMLDivElement>) => void
  }
  /** Render last inside the host. */
  overlay: ReactNode
}

/**
 * The terminal's hover guard for any other node body that takes the wheel (issue #1390): a canvas
 * pan keeps going while the pointer only crosses the node, and the content gets the wheel after the
 * same dwell (`useHoverDwell`) or a click. For an embedded page there is no other way: its wheel
 * events go to another document and never reach the canvas, so something has to lie in front of it.
 *
 * Canvas only. The kanban card modal shows some of the same surfaces with no canvas to pan, so the
 * NODE adds the guard, never the shared surface by itself.
 */
export function useContentGuard(): ContentGuard {
  const ref = useRef<HTMLDivElement>(null)
  const { armed, setArmed, cancelDwell, onBodyEnter, onBodyLeave, onGuardPress } = useHoverDwell()
  const followsPointer = resolveFocusFollowsPointer(useSettings((s) => s.settings.terminalFocusFollowsPointer))

  // Click to focus: the pointer leaving does not raise the guard again, using something else does.
  useEffect(() => {
    if (armed || !focusDrivesGuard(followsPointer)) return
    const onElsewhere = (e: Event): void => {
      const own = ref.current?.closest('.react-flow__node') ?? ref.current
      if (own && !(e.target instanceof Node && own.contains(e.target))) setArmed(true)
    }
    document.addEventListener('pointerdown', onElsewhere, true)
    document.addEventListener('focusin', onElsewhere, true)
    return () => {
      document.removeEventListener('pointerdown', onElsewhere, true)
      document.removeEventListener('focusin', onElsewhere, true)
    }
  }, [armed, followsPointer, setArmed])

  /** Lower the guard before this event is over, so what comes next hits the content. */
  const lowerNow = (): void => {
    cancelDwell()
    flushSync(() => setArmed(false))
  }
  const onGuardClick = (e: { clientX: number; clientY: number }): void => {
    if (isZoomModifierHeld()) {
      onBodyEnter()
      return
    }
    const { clientX, clientY } = e
    lowerNow()
    if (ref.current) deliverGuardClick(ref.current, clientX, clientY)
  }

  return {
    host: {
      ref,
      onMouseEnter: onBodyEnter,
      onMouseLeave: onBodyLeave,
      // A file dragged in is aimed at the content, and no mouse event (so no dwell) runs during it.
      onDragEnter: () => {
        cancelDwell()
        setArmed(false)
      },
      onDragLeave: (e) => {
        const to = e.relatedTarget
        if (!(to instanceof Node && e.currentTarget.contains(to))) onBodyLeave()
      }
    },
    overlay: armed ? (
      <HoverGuard
        onPress={onGuardPress}
        onClick={onGuardClick}
        onDragEnd={onBodyEnter}
        onSecondaryPress={lowerNow}
        title="Click to use · drag to move · scroll to pan"
      />
    ) : null
  }
}

/**
 * `useContentGuard` as an element. A component of its own, so the guard going up and down never
 * re-renders the node. `className` replaces the default box (which fills a flex column) where the
 * node already has a positioned body element.
 */
export function ContentGuardHost({
  className = 'content-guard-host',
  children
}: {
  className?: string
  children: ReactNode
}) {
  const guard = useContentGuard()
  return (
    <div className={className} {...guard.host}>
      {children}
      {guard.overlay}
    </div>
  )
}
