// @vitest-environment jsdom
//
// Issue #1493: the status badge (RUNNING / NEEDS YOU) was the LAST item of a single-line row whose
// chips could not shrink, so on a card that carries the team ring, a subagent chip and a ports chip
// the badge was pushed past the card's edge and clipped — for exactly the sessions whose status
// matters most.
//
// What this file pins is the DOM contract the stylesheet's fix rests on: the badge (and the unread
// dot) are direct children of the row, OUTSIDE the group that wraps, while the title and every
// chip are inside it. jsdom has no layout engine, so nothing here measures a pixel: that the badge
// is fully visible was checked in a real browser (see the pull request), and the declarations
// that make it so are pinned in `styles.kanban.test.ts`.
//
// The chips are the REAL components, fed through their stores — a mocked chip would pin the
// markup of the mock.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KanbanSession } from './KanbanView'
import type { TeamStation } from '../../lib/teamProgress'

vi.mock('../ContextMeter', () => ({ ContextMeter: () => null }))
vi.mock('../../session/session', () => ({
  sessionForProject: () => ({ source: 'local', api: { devPorts: { scan: vi.fn(), forward: vi.fn(), unforward: vi.fn() } } })
}))

const { SessionCard } = await import('./SessionCard')
const { useAgentStatus } = await import('../../state/agentStatus')
const { useAgentNodes } = await import('../../state/agentNodes')
const { useDevPorts } = await import('../../state/devPorts')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORCH = 'orch'
const STATION = 'st1'
const coordinator: KanbanSession = {
  id: ORCH,
  title: 'Release coordinator',
  color: '#4f8cff',
  kind: 'terminal',
  agentId: 'claude',
  issueRef: { owner: 'acme', repo: 'app', number: 1493 },
  pendingLaunch: { after: ['dep'], command: 'claude' },
  spawn: {}
}
const stations: readonly TeamStation[] = [{ id: STATION, title: 'changelog', agentId: 'claude', queued: false }]
const port = (n: number): { port: number; addresses: string[]; command: string; ephemeral: boolean } => ({
  port: n,
  addresses: ['127.0.0.1'],
  command: 'node',
  ephemeral: false
})

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  useAgentStatus.setState({ byId: {} })
  useAgentNodes.getState().clearForParent(ORCH)
  useDevPorts.setState({ byProject: {} })
})

/** A coordinator card with every chip the top row can carry. */
function renderFull(state: 'working' | 'blocked' | 'waiting', unread = false): void {
  useAgentStatus.setState({ byId: { [ORCH]: { state, unread }, [STATION]: { state: 'done', unread: false } } })
  useAgentNodes.getState().start('a1', { parentNodeId: ORCH, type: 'general-purpose' })
  useDevPorts.getState().apply('p1', { ok: true, nodes: { [ORCH]: [port(5173), port(5174)] } })
  const noop = (): void => {}
  act(() =>
    root.render(
      <SessionCard
        session={coordinator}
        onOpen={noop}
        onDragStart={noop}
        onDragEnd={noop}
        onDropAt={noop}
        onContext={noop}
        onOpenIssue={noop}
        team={stations}
        onTravel={noop}
        ports={{ projectId: 'p1', remote: false }}
        onOpenPort={noop}
        onRunQueued={noop}
      />
    )
  )
}

const row = (): HTMLElement => host.querySelector<HTMLElement>('.kanban-card__row')!
const main = (): HTMLElement | null => row().querySelector<HTMLElement>(':scope > .kanban-card__main')
const chips = (): HTMLElement | null => main()?.querySelector<HTMLElement>(':scope > .kanban-card__chips') ?? null
const badge = (): HTMLElement | null => host.querySelector<HTMLElement>('.kanban-badge')

describe('SessionCard — the status badge keeps its place (issue #1493)', () => {
  it('the fixture really carries every chip the report names, plus the badge', () => {
    renderFull('working')
    expect(host.querySelector('.team-progress__count')?.textContent).toBe('1/1')
    expect(host.querySelector('.kanban-subagent-chip')?.textContent).toBe('1 subagent · 1 working')
    expect(host.querySelector('.ports-chip')?.textContent).toBe('2 ports')
    expect(host.querySelector('.issue-ref-chip')?.textContent).toBe('#1493')
    expect(host.querySelector('.kanban-queued')).not.toBeNull()
    expect(badge()?.textContent).toBe('RUNNING')
  })

  it.each([
    ['working', 'RUNNING', 'kanban-badge--running'],
    ['blocked', 'NEEDS YOU', 'kanban-badge--needs'],
    ['waiting', 'NEEDS YOU', 'kanban-badge--needs']
  ] as const)('%s: the badge is a direct child of the row, outside the group that gives way', (state, text, cls) => {
    renderFull(state)
    const b = badge()!
    expect(b.textContent).toBe(text)
    expect(b.classList.contains(cls)).toBe(true)
    expect(b.parentElement).toBe(row())
    expect(main(), 'the wrapping group').not.toBeNull()
    expect(main()!.contains(b)).toBe(false)
  })

  it('every chip and the title are inside the group that gives way, the chips in one wrapping cluster', () => {
    renderFull('blocked')
    expect(main()!.querySelector(':scope > .kanban-card__title')?.textContent).toBe('Release coordinator')
    expect(main()!.querySelector(':scope > .kanban-card__nodedot')).not.toBeNull()
    const cluster = chips()
    expect(cluster, 'the chip cluster').not.toBeNull()
    for (const sel of ['.issue-ref-chip', '.team-progress', '.kanban-subagent-chip', '.kanban-queued', '.ports-chip']) {
      const chip = host.querySelector(sel)
      expect(chip, sel).not.toBeNull()
      expect(cluster!.contains(chip), `${sel} inside the chip cluster`).toBe(true)
    }
    // Nothing that gives way may sit at the row's own level, where it could push the badge out.
    expect([...row().children].map((c) => c.className.split(' ')[0])).toEqual(['kanban-card__main', 'kanban-badge'])
  })

  it('the unread dot stays at the row level too, after the badge', () => {
    renderFull('blocked', true)
    expect([...row().children].map((c) => c.className.split(' ')[0])).toEqual([
      'kanban-card__main',
      'kanban-badge',
      'kanban-card__unread'
    ])
  })

  it('a card with no chip renders no chip element at all (the cluster is empty, and hidden by :empty)', () => {
    useAgentStatus.setState({ byId: { plain: { state: 'working', unread: false } } })
    const noop = (): void => {}
    act(() =>
      root.render(
        <SessionCard
          session={{ id: 'plain', title: 'dev server', color: '#fff', kind: 'terminal', spawn: {} }}
          onOpen={noop}
          onDragStart={noop}
          onDragEnd={noop}
          onDropAt={noop}
          onContext={noop}
        />
      )
    )
    expect(chips()).not.toBeNull()
    expect(chips()!.childNodes.length).toBe(0)
    expect(badge()!.parentElement).toBe(row())
  })

  it('a note keeps its kind label beside the title and has no chip cluster', () => {
    const noop = (): void => {}
    act(() =>
      root.render(
        <SessionCard
          session={{ id: 'note', title: 'todo', color: '#fff', kind: 'sticky', text: 'x', spawn: {} }}
          onOpen={noop}
          onDragStart={noop}
          onDragEnd={noop}
          onDropAt={noop}
          onContext={noop}
        />
      )
    )
    expect(host.querySelector('.kanban-card__chips')).toBeNull()
    expect([...row().children].map((c) => c.className.split(' ')[0])).toEqual(['kanban-card__main', 'kanban-card__kind'])
  })
})
