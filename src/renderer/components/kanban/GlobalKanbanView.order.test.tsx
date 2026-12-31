// @vitest-environment jsdom
//
// The all-projects board's lane order and what a change may re-render, on the mounted board.
//  - The order follows agent status; the user's own actions on a card never move a lane.
//  - A lane's number stays its TAB number: Cmd/Ctrl+1..9 jumps by tab.
//  - One lane's change re-renders that lane's cards, not every card of every project.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, memo } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { CanvasNodeState, Project, ProjectKanban } from '@shared/types'

const renders = vi.hoisted(() => ({ cards: 0, columns: 0 }))
vi.mock('../../session/session', async () => {
  const { defaultAgentStatus } = await import('../../state/agentStatus')
  const session = { id: 'local', source: 'local', api: { boardLog: { append: async () => true, list: async () => [] } } }
  return {
    useSession: () => session,
    sessionForProject: () => session,
    SessionProvider: ({ children }: { children: unknown }) => children,
    agentStatusForProject: () => defaultAgentStatus,
    useSessionRegistryVersion: () => 0,
    useSessionStores: () => ({ agentStatus: defaultAgentStatus })
  }
})
vi.mock('../ContextMeter', () => ({ ContextMeter: () => null }))
vi.mock('./CardModal', () => ({ CardModal: () => null }))
// The real memoized card, counted: same props comparison, so a count is a render the user pays for.
vi.mock('./SessionCard', async (original) => {
  const actual = await original<{ SessionCard: { type: (props: object) => unknown } }>()
  const Inner = actual.SessionCard.type
  return {
    ...actual,
    SessionCard: memo((props: object) => {
      renders.cards++
      return Inner(props) as never
    })
  }
})
vi.mock('./KanbanColumn', async (original) => {
  const actual = await original<{ KanbanColumn: { type: (props: object) => unknown } }>()
  const Inner = actual.KanbanColumn.type
  return {
    ...actual,
    KanbanColumn: memo((props: object) => {
      renders.columns++
      return Inner(props) as never
    })
  }
})

const { GlobalKanbanView } = await import('./GlobalKanbanView')
const { useProjects } = await import('../../state/projects')
const { useViewMode } = await import('../../state/viewMode')
const { useAgentStatus } = await import('../../state/agentStatus')
const { defaultKanban } = await import('../../lib/kanban')

const agent = (id: string): CanvasNodeState =>
  ({ id, kind: 'terminal', agentId: 'claude', position: { x: 0, y: 0 }, size: { width: 1, height: 1 }, title: id, color: '#fff', group: null }) as unknown as CanvasNodeState
const project = (id: string, count = 3): Project => {
  const nodes = Array.from({ length: count }, (_, i) => agent(`${id}-${i}`))
  const board = defaultKanban(id)
  const kanban: ProjectKanban = {
    ...board,
    assignments: nodes.map((n, i) => ({ nodeId: n.id, columnId: board.columns[i % board.columns.length].id }))
  }
  return { id, name: id, color: '#7aa2f7', viewport: { x: 0, y: 0, zoom: 1 }, nodes, kanban } as unknown as Project
}

let root: Root
const lanes = (): string[] => [...document.querySelectorAll('.kanban-swimlane__header .kanban-header__name')].map((e) => e.textContent ?? '')
const setStatus = (byId: Record<string, unknown>): void =>
  act(() => useAgentStatus.setState((s) => ({ byId: { ...s.byId, ...byId } as never })))
const replaceProject = (id: string, patch: (p: Project) => Partial<Project>): void =>
  act(() => useProjects.setState((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, ...patch(p) } : p)) })))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
  ;(window as unknown as { nodeTerminal: unknown }).nodeTerminal = {
    boardLog: { list: async () => [], onChanged: () => () => {} },
    settings: { save: async () => {} }
  }
  Element.prototype.scrollIntoView = () => {}
  useViewMode.setState({ requestedCardNodeId: null, kanbanLaneSort: 'priority' } as never)
  useAgentStatus.setState({ byId: {} })
  useProjects.setState({ projects: [project('a'), project('b'), project('c'), project('empty', 0)], activeProjectId: 'a' } as never)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<GlobalKanbanView />))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  useAgentStatus.setState({ byId: {} })
  vi.unstubAllGlobals()
})

describe('all-projects board: lane order', () => {
  it('raises a lane that needs the user and keeps every lane numbered by its tab', () => {
    setStatus({ 'c-0': { state: 'waiting', unread: false }, 'b-0': { state: 'working', unread: false } })
    expect(lanes()).toEqual(['3. c', '2. b', '1. a', '4. empty'])
  })

  it('a second agent starting in another lane moves nothing', () => {
    setStatus({ 'a-0': { state: 'working', unread: false }, 'b-0': { state: 'working', unread: false } })
    const before = lanes()
    setStatus({ 'b-1': { state: 'working', unread: false }, 'b-2': { state: 'working', unread: false } })
    expect(lanes()).toEqual(before)
  })

  it('dragging a card to another column moves the card, never its lane', () => {
    setStatus({ 'a-0': { state: 'working', unread: false }, 'b-0': { state: 'working', unread: false } })
    const before = lanes()
    for (const id of ['a', 'b']) {
      const card = document.querySelector(`[data-kanban-card="${id}-0"]`)!
      const target = document.querySelectorAll(`#swimlane-${id} .kanban-col`)[3]
      const start = new Event('dragstart', { bubbles: true })
      Object.assign(start, { dataTransfer: {} })
      act(() => void card.dispatchEvent(start))
      act(() => void target.dispatchEvent(new Event('drop', { bubbles: true })))
      expect(target.querySelector(`[data-kanban-card="${id}-0"]`)).not.toBeNull()
      expect(lanes()).toEqual(before)
    }
  })

  it('Sort: Tab order shows the tabs as they are', () => {
    setStatus({ 'c-0': { state: 'waiting', unread: false } })
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Sort: Priority')!
    act(() => button.click())
    expect(lanes()).toEqual(['1. a', '2. b', '3. c', '4. empty'])
  })

  it('keeps the chosen order when the board is left and opened again', () => {
    setStatus({ 'c-0': { state: 'waiting', unread: false } })
    act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Sort: Priority')!.click())
    // Leaving the all-projects board unmounts it; coming back mounts a new one.
    act(() => root.unmount())
    root = createRoot(document.body.appendChild(document.createElement('div')))
    act(() => root.render(<GlobalKanbanView />))
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'Sort: Tab order')).toBe(true)
    expect(lanes()).toEqual(['1. a', '2. b', '3. c', '4. empty'])
  })
})

describe('all-projects board: what a change re-renders', () => {
  it('a board edit re-renders cards of that project only', () => {
    renders.cards = 0
    replaceProject('b', (p) => ({ kanban: { ...p.kanban!, assignments: p.kanban!.assignments.slice(1) } }))
    expect(renders.cards).toBeGreaterThan(0)
    expect(renders.cards).toBeLessThanOrEqual(3)
  })

  it('an autosave that replaces a project object, or a new lane order, re-renders no card for it', () => {
    renders.cards = renders.columns = 0
    replaceProject('a', () => ({}))
    expect(renders).toEqual({ cards: 0, columns: 0 })
    setStatus({ 'c-0': { state: 'waiting', unread: false } }) // reorders; the changed card itself draws
    expect(lanes()[0]).toBe('3. c')
    expect(renders).toEqual({ cards: 1, columns: 0 })
  })

  it('jumping to a lane highlights it without redrawing its columns', () => {
    renders.cards = renders.columns = 0
    act(() => useViewMode.getState().setHighlightedSwimlaneId('b'))
    expect(document.querySelector('.kanban-swimlane--highlight')?.id).toBe('swimlane-b')
    expect(renders).toEqual({ cards: 0, columns: 0 })
  })

  it('a project that never saved a board keeps one default board across renders', () => {
    replaceProject('b', () => ({ kanban: undefined }))
    renders.cards = renders.columns = 0
    replaceProject('a', () => ({}))
    expect(renders).toEqual({ cards: 0, columns: 0 })
  })
})

describe('all-projects board: column layout', () => {
  it('every open lane follows the layout toggle', () => {
    act(() => useViewMode.getState().setKanbanLayout('vertical'))
    const boards = document.querySelectorAll('.kanban-swimlane__board')
    expect(boards.length).toBe(3)
    expect([...boards].every((b) => b.classList.contains('kanban-board--vertical'))).toBe(true)
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Layout: Vertical')!
    act(() => button.click())
    expect(document.querySelector('.kanban-board--vertical')).toBeNull()
    act(() => useViewMode.getState().setKanbanLayout('vertical'))
  })
})
