// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { useSettings } from '../state/settings'
import { BrowserSurface } from './BrowserSurface'
import { ContentGuardHost } from './useContentGuard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Issue #1390: a pan must keep going while the pointer only crosses a node. */
describe('the hover guard over node content (#1390)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    window.dispatchEvent(new Event('blur')) // no zoom modifier left over
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, panHoverDelay: 600, terminalFocusFollowsPointer: true } })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'elementFromPoint')
  })

  const q = (sel: string): HTMLElement => container.querySelector<HTMLElement>(sel)!
  const guard = (): HTMLElement | null => container.querySelector('.term-hover-guard')
  const render = (content: React.ReactNode): void =>
    act(() =>
      root.render(
        <div>
          <div className="react-flow__node">
            <ContentGuardHost>{content}</ContentGuardHost>
          </div>
          <button className="elsewhere">elsewhere</button>
        </div>
      )
    )
  const mouse = (el: Element, type: string, init: MouseEventInit = {}): void =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
    })
  // React derives mouseenter / mouseleave from mouseover / mouseout.
  const enter = (): void => mouse(q('.content-guard-host'), 'mouseover', { relatedTarget: document.body })
  const leave = (): void => mouse(q('.content-guard-host'), 'mouseout', { relatedTarget: document.body })
  const pass = (ms: number): void => act(() => void vi.advanceTimersByTime(ms))
  const under = (sel: string): void => {
    document.elementFromPoint = () => q(sel)
  }
  const press = (button = 0, to: [number, number] = [10, 10]): void => {
    const g = guard()!
    mouse(g, 'pointerdown', { button, clientX: 10, clientY: 10 })
    if (g.isConnected) mouse(g, 'pointerup', { button, clientX: to[0], clientY: to[1] })
  }

  it('comes down after panHoverDelay and goes back up when the pointer leaves', () => {
    render(<div className="content nowheel" />)
    expect(guard()).not.toBeNull()
    expect(guard()!.closest('.nowheel, .nodrag')).toBeNull() // the wheel and the drag are the canvas's
    enter()
    pass(599)
    expect(guard()).not.toBeNull()
    pass(1)
    expect(guard()).toBeNull()
    leave()
    expect(guard()).not.toBeNull()
  })

  it('crossing the node faster than the delay never lowers it', () => {
    render(<div />)
    enter()
    pass(300)
    leave()
    pass(5000)
    expect(guard()).not.toBeNull()
  })

  it('reads the delay from the setting; 0 means the next tick', () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, panHoverDelay: 0 } })
    render(<div />)
    enter()
    pass(0)
    expect(guard()).toBeNull()
  })

  it('waits while a zoom modifier is held', () => {
    render(<div />)
    enter()
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta', metaKey: true })))
    pass(2000)
    expect(guard()).not.toBeNull()
    act(() => void window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta' })))
    pass(200)
    expect(guard()).toBeNull()
  })

  it('click to focus: hovering never lowers it, a click does, and using something else raises it', () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, terminalFocusFollowsPointer: false } })
    render(<div className="content" />)
    enter()
    pass(5000)
    expect(guard()).not.toBeNull()
    under('.content')
    press()
    expect(guard()).toBeNull()
    leave()
    expect(guard()).toBeNull()
    mouse(q('.elsewhere'), 'pointerdown')
    expect(guard()).not.toBeNull()
  })

  it('a click lowers it at once and reaches our own content', () => {
    const onClick = vi.fn()
    render(
      <div className="row" tabIndex={0} onClick={onClick}>
        <span className="label" />
      </div>
    )
    under('.label')
    press()
    expect(guard()).toBeNull()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(q('.row'))
  })

  it('a click over an embedded page gives the page the keyboard', () => {
    render(<iframe className="page" title="page" />)
    under('.page')
    press()
    expect(guard()).toBeNull()
    expect(document.activeElement).toBe(q('.page'))
  })

  it('a drag that moved the node is not a click: the dwell starts over', () => {
    const onClick = vi.fn()
    render(<div className="content" onClick={onClick} />)
    under('.content')
    press(0, [80, 80])
    expect(guard()).not.toBeNull()
    expect(onClick).not.toHaveBeenCalled()
    pass(600)
    expect(guard()).toBeNull()
  })

  it('a right press uncovers the content before its context menu opens', () => {
    render(<div />)
    press(2)
    expect(guard()).toBeNull()
  })

  it('a file dragged in reaches the content', () => {
    render(<div />)
    mouse(guard()!, 'dragenter')
    expect(guard()).toBeNull()
  })

  it('a browser surface is guarded on the canvas and not in the card modal', () => {
    const surface = (guardWheel?: boolean): React.ReactNode => (
      <BrowserSurface nodeId="b" url="" guardWheel={guardWheel} onUrlChange={() => {}} onTitleChange={() => {}} />
    )
    act(() => root.render(surface(true)))
    expect(guard()).not.toBeNull()
    expect(guard()!.closest('.nowheel')).toBeNull()
    act(() => root.render(<section>{surface()}</section>))
    expect(container.querySelector('webview')).not.toBeNull()
    expect(guard()).toBeNull()
  })
})

/**
 * Every node kind, by source: a `nowheel` surface in a node file is one the pan stops at, so the file
 * has to use the guard. A new kind that scrolls fails here until it does, or says why not.
 */
describe('every node kind that takes the wheel has the guard (#1390)', () => {
  const read = (rel: string): string => readFileSync(resolve(__dirname, rel), 'utf8').replace(/\r\n/g, '\n')
  const kinds = [...read('../canvas/Canvas.tsx').matchAll(/^ {6}\w+: withNodeBoundary\((?:Lazy)?(\w+)\)/gm)].map((m) => m[1])

  it('finds the node kinds', () => {
    expect(kinds.length).toBeGreaterThanOrEqual(15)
  })

  it.each(kinds)('%s', (name) => {
    const src = read(`${name}.tsx`)
    if (!/className=[^\n]*\bnowheel\b/.test(src)) return
    // The terminal wires the guard itself: it also takes the keyboard.
    expect(src).toMatch(name === 'TerminalNode' ? /<HoverGuard / : /<ContentGuardHost\b/)
  })

  it('the browser node asks for it, the card modal does not', () => {
    expect(read('BrowserNode.tsx')).toMatch(/\bguardWheel\b/)
    expect(read('RunBar.tsx')).toMatch(/\bguardWheel\b/)
    expect(read('RunBar.tsx')).not.toMatch(/`run-bar [^`]*nowheel/)
    expect(read('../components/kanban/CardModal.tsx')).not.toMatch(/\bguardWheel\b/)
  })
})
