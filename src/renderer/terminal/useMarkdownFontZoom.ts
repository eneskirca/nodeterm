import { useMemo, type CSSProperties, type KeyboardEvent } from 'react'
import { useSettings } from '../state/settings'
import { resolveMarkdownFontSize } from '@shared/markdown-font'
import { isMacPlatform } from '@shared/platform-utils'
import {
  FONT_ZOOM_NODE_ATTR,
  requestTerminalFontZoom,
  scaledMarkdownFontSize,
  terminalFontZoomAction
} from './terminal-font-zoom'

/**
 * ⌘+ / ⌘− / ⌘0 inside a node's ⌘M face (the chat view and the output view, on the canvas node AND
 * the kanban card modal). The terminal's own key handler never sees these keys there — the xterm is
 * covered and blurred — so without this the chord did nothing in the ⌘M view, and in the card modal
 * (no canvas camera) the chat could not be enlarged at all.
 *
 * Returns the props the face's ROOT element spreads:
 * - `style`: `--md-font-size` scaled by the node's font override (`undefined` = no override, so the
 *   global token stands and nothing changes for an untouched node);
 * - `onKeyDown`: the same chord rule as the terminal, sent to Canvas's one writer for THIS node, so
 *   one step lands on the terminal and both ⌘M faces at once;
 * - the `FONT_ZOOM_NODE_ATTR` stamp, so the desktop ⌘0 (forwarded by main without an event and
 *   resolved from focus) finds the node while the composer has the keyboard.
 */
export function useMarkdownFontZoom(nodeId: string, override: unknown) {
  const markdownFontSize = useSettings((s) => s.settings.markdownFontSize)
  const terminalGlobal = useSettings((s) => s.settings.fontSize)
  const size = scaledMarkdownFontSize(resolveMarkdownFontSize(markdownFontSize), terminalGlobal, override)
  const style = useMemo<CSSProperties | undefined>(
    () => (size === undefined ? undefined : ({ '--md-font-size': `${size}px` } as CSSProperties)),
    [size]
  )
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): boolean => {
    if (e.defaultPrevented) return false
    const action = terminalFontZoomAction(
      e,
      { enabled: useSettings.getState().settings.terminalFontZoomKeys, isMac: isMacPlatform() }
    )
    if (!action) return false
    e.preventDefault()
    e.stopPropagation()
    requestTerminalFontZoom(nodeId, action)
    return true
  }
  return { style, onKeyDown, zoomAttr: { [FONT_ZOOM_NODE_ATTR]: nodeId } }
}
