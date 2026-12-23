import { useEffect, useState, type ReactNode } from 'react'

/** How long the map stays opaque after landing on a node, before it settles back. */
export const FOCUS_MINIMAP_RECENT_MS = 1500

/**
 * The canvas minimap, laid over the focus-mode node. It turns opaque on every landing (entering
 * focus mode included) to show where the user went, then rests faint so the terminal under it
 * stays readable; hovering or keyboard focus brings it back (styles.css `.focus-minimap`).
 */
export function FocusMinimap({ nodeId, children }: { nodeId: string; children: ReactNode }) {
  const [settledId, setSettledId] = useState<string | null>(null)
  useEffect(() => {
    setSettledId(null)
    const timer = setTimeout(() => setSettledId(nodeId), FOCUS_MINIMAP_RECENT_MS)
    return () => clearTimeout(timer)
  }, [nodeId])
  return (
    <div
      className={`focus-minimap${settledId === nodeId ? '' : ' is-recent'}`}
      // A press on the map must not take the keyboard from the terminal. Capture phase: the map's
      // d3-zoom stops the event before it could bubble here.
      onMouseDownCapture={(e) => e.preventDefault()}
    >
      {children}
    </div>
  )
}
