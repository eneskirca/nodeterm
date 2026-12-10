// @vitest-environment jsdom
//
// ⌘+ / ⌘− / ⌘0 inside a node's ⌘M face (chat view, output view): the chord reaches Canvas's one
// font writer for THAT node, the face scales its Markdown with the node's font, and an untouched
// node keeps the global Markdown size exactly.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useSettings } from '../state/settings'
import { useMarkdownFontZoom } from './useMarkdownFontZoom'
import { TERMINAL_FONT_ZOOM_EVENT, type TerminalFontZoomRequest } from './terminal-font-zoom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Face({ override }: { override?: number }): JSX.Element {
  const z = useMarkdownFontZoom('n1', override)
  return (
    <div data-testid="face" style={z.style} onKeyDown={(e) => void z.onKeyDown(e)} {...z.zoomAttr}>
      <textarea />
    </div>
  )
}

let host: HTMLDivElement
let unmount: () => void
const requests: TerminalFontZoomRequest[] = []
const onReq = (e: Event): void => void requests.push((e as CustomEvent<TerminalFontZoomRequest>).detail)

function render(override?: number): HTMLDivElement {
  host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<Face override={override} />))
  unmount = () => act(() => root.unmount())
  return host.querySelector('[data-testid="face"]') as HTMLDivElement
}

function press(el: Element, init: KeyboardEventInit): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => void el.dispatchEvent(ev))
  return ev
}

const mac = /Mac/.test(navigator.platform)
const primary = mac ? { metaKey: true } : { ctrlKey: true }

beforeEach(() => {
  requests.length = 0
  window.addEventListener(TERMINAL_FONT_ZOOM_EVENT, onReq)
  useSettings.setState((s) => ({
    settings: { ...s.settings, terminalFontZoomKeys: true, fontSize: 13, markdownFontSize: 13 }
  }))
})
afterEach(() => {
  window.removeEventListener(TERMINAL_FONT_ZOOM_EVENT, onReq)
  unmount()
  host.remove()
})

describe('useMarkdownFontZoom', () => {
  it('sends + / − / 0 from inside the face to the node, and claims the key', () => {
    const face = render()
    const ta = face.querySelector('textarea')!
    expect(press(ta, { key: '=', code: 'Equal', ...primary }).defaultPrevented).toBe(true)
    press(ta, { key: '-', code: 'Minus', ...primary })
    press(ta, { key: '0', code: 'Digit0', ...primary })
    expect(requests).toEqual([
      { nodeId: 'n1', action: 'increase' },
      { nodeId: 'n1', action: 'decrease' },
      { nodeId: 'n1', action: 'reset' }
    ])
    expect(face.getAttribute('data-font-zoom-node')).toBe('n1')
  })

  it('leaves the key alone while the setting is off', () => {
    useSettings.setState((s) => ({ settings: { ...s.settings, terminalFontZoomKeys: false } }))
    const face = render()
    const ev = press(face.querySelector('textarea')!, { key: '=', code: 'Equal', ...primary })
    expect(ev.defaultPrevented).toBe(false)
    expect(requests).toEqual([])
  })

  it('scales the Markdown size only when the node has its own font size', () => {
    expect(render().style.getPropertyValue('--md-font-size')).toBe('')
    unmount()
    host.remove()
    expect(render(16).style.getPropertyValue('--md-font-size')).toBe('16px')
  })
})
