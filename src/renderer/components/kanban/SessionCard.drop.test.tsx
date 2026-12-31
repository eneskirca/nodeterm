// @vitest-environment jsdom
//
// Which side of a card a drop lands on. In a column of stacked cards "before" is the upper half; in
// the vertical layout's grid the cards stand side by side, so it is the left half.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KanbanSession } from './KanbanView'

vi.mock('../ContextMeter', () => ({ ContextMeter: () => null }))
const { SessionCard } = await import('./SessionCard')

const session = { id: 'n1', title: 'n1', color: '#fff', kind: 'sticky', text: 'n1', spawn: {} } as unknown as KanbanSession
let root: Root
let onDropAt: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onDropAt = vi.fn()
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function mount(list: Partial<CSSStyleDeclaration>): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<SessionCard session={session} onOpen={vi.fn()} onContext={vi.fn()} onDragStart={vi.fn()} onDragEnd={vi.fn()} onDropAt={onDropAt as never} />))
  const real = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => (el === host ? list : real(el)))
  const card = host.querySelector<HTMLElement>('[data-kanban-card="n1"]')!
  card.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 }) as DOMRect
  return card
}
const fire = (card: HTMLElement, type: string, clientX: number, clientY: number): void =>
  act(() => void card.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY })))

describe('SessionCard drop side', () => {
  it('stacked cards: upper half is before, lower half after', () => {
    const card = mount({ display: 'flex', gridTemplateColumns: 'none' })
    fire(card, 'drop', 190, 10)
    fire(card, 'drop', 10, 90)
    expect(onDropAt.mock.calls).toEqual([['n1', 'before'], ['n1', 'after']])
  })

  it('cards side by side: left half is before, right half after, and the line stands on that edge', () => {
    const card = mount({ display: 'grid', gridTemplateColumns: '200px 200px' })
    fire(card, 'dragover', 190, 10)
    expect(card.className).toContain('kanban-card--drop-after kanban-card--drop-beside')
    fire(card, 'drop', 190, 10)
    fire(card, 'drop', 10, 90)
    expect(onDropAt.mock.calls).toEqual([['n1', 'after'], ['n1', 'before']])
  })

  it('a grid narrowed to one column stacks the cards again', () => {
    const card = mount({ display: 'grid', gridTemplateColumns: '240px' })
    fire(card, 'drop', 190, 10)
    expect(onDropAt.mock.calls).toEqual([['n1', 'before']])
  })
})
