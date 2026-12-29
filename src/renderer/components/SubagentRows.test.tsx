// @vitest-environment jsdom
//
// The subagent rows under an agent session: one row per card the canvas draws for that node (the
// same store), a click asks the canvas to open that card, and a row re-renders only when ITS node's
// cards change. Then the sidebar: the rows sit under the session row in both grouping modes, and a
// node with no cards adds nothing under its row.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeTerminalApi, Project } from '@shared/types'
import { SIDEBAR_FOLD_ABOVE, SubagentRows } from './SubagentRows'
import { useAgentNodes } from '../state/agentNodes'
import { useSubagentFold } from '../state/subagentFold'
import { SessionsSidebar, type SessionsSidebarProps } from './SessionsSidebar'
import { useProjects } from '../state/projects'
import { useSettings } from '../state/settings'
import { createSession, setActiveSession, SessionProvider, resetSessionsForTest } from '../session/session'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

function start(id: string, parentNodeId: string, type: string, label: string, startedAt: number): void {
  useAgentNodes.getState().start(id, { parentNodeId, type, label, startedAt })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  for (const p of ['p1', 'p2', 'n-agent', 'n-plain']) useAgentNodes.getState().clearForParent(p)
  // A fold choice is kept per node for the app run; a test must not hand one to the next.
  useSubagentFold.setState({ choice: {} })
})

describe('SubagentRows', () => {
  it("renders one row per card of the node, in start order: type · task, a working dot or a done mark", async () => {
    start('a-late', 'p1', 'Explore', 'Map the repo', 20)
    start('a-early', 'p1', 'general-purpose', 'Find the bug', 10)
    useAgentNodes.getState().finish('a-early', { result: 'found it' })
    start('a-other', 'p2', 'Plan', 'Not mine', 5)
    await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
    const rows = [...host.querySelectorAll<HTMLButtonElement>('.ss-subagents .subagent-row')]
    expect(rows).toHaveLength(2)
    expect(rows[0].querySelector('.subagent-row__type')!.textContent).toBe('general-purpose')
    expect(rows[0].querySelector('.subagent-row__label')!.textContent).toBe('Find the bug')
    expect(rows[0].querySelector('.subagent-row__done')).not.toBeNull()
    expect(rows[0].querySelector('.nt-spinner')).toBeNull()
    expect(rows[1].querySelector('.subagent-row__type')!.textContent).toBe('Explore')
    // A static dot for the running one — never the spinner (see the frame-loop test below).
    expect(rows[1].querySelector('.subagent-row__working')).not.toBeNull()
    expect(rows[1].querySelector('.nt-spinner')).toBeNull()
    expect(rows[1].querySelector('.subagent-row__done')).toBeNull()
    expect(rows[1].getAttribute('aria-label')).toBe('Explore: Map the repo, working')
  })

  it('a working row animates nothing, in either variant: a subagent runs for minutes (issue #1454)', async () => {
    start('a', 'p1', 'Explore', 'Map it', 1)
    for (const variant of ['sidebar', 'list'] as const) {
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant={variant} />))
      const row = host.querySelector('.subagent-row--working')!
      expect(row).not.toBeNull()
      expect(row.querySelector('.nt-spinner')).toBeNull()
      expect(row.querySelector('.subagent-row__working')).not.toBeNull()
    }
    // …and no rule these rows or the board chip match declares an animation.
    const css = readFileSync(path.join(__dirname, '../styles.css'), 'utf8').replace(/\r\n/g, '\n')
    const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
      .map((m) => ({ selector: m[1].trim(), body: m[2] }))
      .filter((r) => /subagent-row|ss-subagents|card-subagents|kanban-subagent-chip/.test(r.selector))
    expect(rules.length).toBeGreaterThan(5)
    for (const r of rules) expect(r.body, r.selector).not.toMatch(/animation/)
  })

  it('a node with no cards renders nothing at all', async () => {
    start('a', 'p2', 'Plan', 'x', 1)
    await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
    expect(host.innerHTML).toBe('')
  })

  it('a click asks the canvas to open that card, after the caller has run its own step', async () => {
    start('a089017271138740d', 'p1', 'general-purpose', 'Find the bug', 1)
    const order: string[] = []
    const seen: unknown[] = []
    const listener = (e: Event): void => {
      order.push('event')
      seen.push((e as CustomEvent).detail)
    }
    window.addEventListener('nodeterm:open-subagent', listener)
    await act(async () => root.render(<SubagentRows parentNodeId="p1" onBeforeOpen={() => order.push('before')} />))
    await act(async () => host.querySelector<HTMLButtonElement>('.subagent-row')!.click())
    window.removeEventListener('nodeterm:open-subagent', listener)
    expect(seen).toEqual([{ parentNodeId: 'p1', cardId: 'a089017271138740d' }])
    expect(order).toEqual(['before', 'event'])
  })

  it("does not re-render for another node's cards, nor for streamed text; it does for its own", async () => {
    start('a', 'p1', 'Explore', 'Mine', 1)
    start('b', 'p2', 'Plan', 'Theirs', 1)
    let renders = 0
    await act(async () =>
      root.render(
        <Profiler id="rows" onRender={() => void renders++}>
          <SubagentRows parentNodeId="p1" />
        </Profiler>
      )
    )
    const base = renders
    await act(async () => {
      useAgentNodes.getState().appendActivity('a', 'streaming…') // text the row does not draw
      useAgentNodes.getState().appendActivity('b', 'streaming…')
      useAgentNodes.getState().finish('b', { result: 'done' }) // another node's card
      start('c', 'p2', 'Explore', 'Also theirs', 2)
      useAgentNodes.getState().select('b')
    })
    expect(renders).toBe(base)
    await act(async () => useAgentNodes.getState().finish('a', { result: 'done' }))
    expect(renders).toBe(base + 1)
    expect(host.querySelector('.subagent-row__done')).not.toBeNull()
  })

  it('redraws a running card relabelled under its own id', async () => {
    start('a', 'p1', 'general-purpose', 'A guess', 1)
    await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
    await act(async () => start('a', 'p1', 'general-purpose', 'The right task', 1))
    expect(host.querySelector('.subagent-row__label')!.textContent).toBe('The right task')
  })

  it("the card modal's list carries a heading and each row's state in words", async () => {
    start('a', 'p1', 'Explore', 'Map it', 1)
    start('b', 'p1', 'Plan', 'Plan it', 2)
    useAgentNodes.getState().finish('b', {})
    await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
    const list = host.querySelector('.card-subagents')!
    expect(list.getAttribute('aria-label')).toBe('Subagents')
    expect(list.querySelector('.card-subagents__title')!.textContent).toBe('Subagents')
    expect([...list.querySelectorAll('.subagent-row__state')].map((s) => s.textContent)).toEqual(['working', 'done'])
    // The sidebar row draws the mark, not the word.
    await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
    expect(host.querySelector('.subagent-row__state')).toBeNull()
  })

  it("the card modal's list sums its states in the heading and folds away from it", async () => {
    start('a', 'p1', 'Explore', 'Map it', 1)
    start('b', 'p1', 'Plan', 'Plan it', 2)
    start('c', 'p1', 'Plan', 'Plan more', 3)
    useAgentNodes.getState().finish('b', {})
    useAgentNodes.getState().finish('c', {})
    await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
    const header = host.querySelector<HTMLButtonElement>('.card-subagents__header')!
    expect(host.querySelector('.card-subagents__count')!.textContent).toBe('1 working · 2 done')
    expect(header.getAttribute('aria-expanded')).toBe('true')
    // The rows sit in their own (height-capped, scrolling) list, not straight in the section.
    expect(host.querySelectorAll('.card-subagents__list .subagent-row')).toHaveLength(3)
    await act(async () => header.click())
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('.card-subagents__list')).toBeNull()
    expect(host.querySelector('.card-subagents__count')!.textContent).toBe('1 working · 2 done')
    await act(async () => header.click())
    expect(host.querySelectorAll('.subagent-row')).toHaveLength(3)
  })
})

// Issue #1479: an orchestrator's list grew by a row per call, until the card modal's terminal had no
// height left and one session's rows filled the sidebar. What jsdom can hold is the STRUCTURE (the
// rows sit in a capped list under a row that folds it), each surface's default, and the rules in
// the stylesheet that bound it. The heights themselves are measured in a real browser engine by
// `scripts/subagent-list-layout.test.ts`, which is skipped where no Chrome is installed; the rules
// checked at the end of this block are what still holds the layout on such a machine.
describe('a long subagent list stays bounded (issue #1479)', () => {
  /** `total` cards under `parent`, started in order; the LAST `working` stay working. */
  function fanOut(parent: string, total: number, working: number): void {
    for (let i = 0; i < total; i++) start(`${parent}-${i}`, parent, 'Explore', `Task ${i + 1}`, i + 1)
    for (let i = 0; i < total - working; i++) useAgentNodes.getState().finish(`${parent}-${i}`, {})
  }
  const header = (sel: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(sel)!

  describe("the card modal's list", () => {
    it('opens folded when nothing is working, and open when something is', async () => {
      fanOut('p1', 30, 0)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('false')
      expect(host.querySelector('.card-subagents__list')).toBeNull()
      expect(host.querySelectorAll('.subagent-row')).toHaveLength(0)
      // The heading still says what is in it.
      expect(host.querySelector('.card-subagents__count')!.textContent).toBe('30 done')

      // Another card's list, on the same mounted component: its own default, not the last one's.
      fanOut('p2', 30, 6)
      await act(async () => root.render(<SubagentRows parentNodeId="p2" variant="list" />))
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('true')
      expect(host.querySelectorAll('.card-subagents__list .subagent-row')).toHaveLength(30)
      expect(host.querySelector('.card-subagents__count')!.textContent).toBe('6 working · 24 done')
    })

    it('is decided when the card opens and does not follow the state after that', async () => {
      // Every change of this section's height resizes the live terminal under it.
      fanOut('p1', 3, 1)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('true')
      await act(async () => useAgentNodes.getState().finish('p1-2', {}))
      expect(host.querySelector('.card-subagents__count')!.textContent).toBe('3 done')
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('true')

      // …and a list that opened folded stays folded when a subagent starts.
      fanOut('p2', 3, 0)
      await act(async () => root.render(<SubagentRows parentNodeId="p2" variant="list" />))
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('false')
      await act(async () => start('p2-new', 'p2', 'Plan', 'A new one', 99))
      expect(host.querySelector('.card-subagents__count')!.textContent).toBe('1 working · 3 done')
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('false')
    })

    it("keeps the person's click for that node: across the card closing, and apart from the sidebar's", async () => {
      fanOut('p1', 8, 2)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
      await act(async () => header('.card-subagents__header').click())
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('false')
      // The card closes and opens again: still folded, though two are working.
      await act(async () => root.render(null))
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('false')
      // The sidebar's rows for the same node were not touched by it…
      await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('true')
      // …nor was another node's list.
      fanOut('p2', 8, 2)
      await act(async () => root.render(<SubagentRows parentNodeId="p2" variant="list" />))
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('true')
    })

    it('"Clear finished" takes the finished cards, and leaves the working ones and an open one', async () => {
      fanOut('p1', 6, 2)
      useAgentNodes.getState().toggleExpanded('p1-0') // the person is reading this finished one
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
      const clear = host.querySelector<HTMLButtonElement>('.card-subagents__clear')!
      expect(clear.textContent).toBe('Clear finished')
      // Beside the fold row's button, never inside it (a button in a button is not a control).
      expect(clear.closest('.card-subagents__header')).toBeNull()
      await act(async () => clear.click())
      expect(Object.keys(useAgentNodes.getState().byId).sort()).toEqual(['p1-0', 'p1-4', 'p1-5'])
      expect(host.querySelectorAll('.subagent-row')).toHaveLength(3)
      expect(host.querySelector('.card-subagents__count')!.textContent).toBe('2 working · 1 done')
      // The click did not fold the list…
      expect(header('.card-subagents__header').getAttribute('aria-expanded')).toBe('true')
      // …and with only a pinned card left there is nothing it could take, so it is not offered.
      expect(host.querySelector('.card-subagents__clear')).toBeNull()
      useAgentNodes.getState().toggleExpanded('p1-0')
    })

    it('offers no "Clear finished" while every subagent is still working', async () => {
      fanOut('p1', 3, 3)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" variant="list" />))
      expect(host.querySelector('.card-subagents__clear')).toBeNull()
    })
  })

  describe("the sidebar's rows", () => {
    it(`draws up to ${SIDEBAR_FOLD_ABOVE} rows as it always did: no fold row, no inner list`, async () => {
      fanOut('p1', SIDEBAR_FOLD_ABOVE, 0)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
      expect(host.querySelector('.ss-subagents__header')).toBeNull()
      expect(host.querySelector('.ss-subagents__list')).toBeNull()
      // All finished, and still listed: a short list does not fold.
      expect([...host.querySelector('.ss-subagents')!.children].map((c) => c.className)).toEqual(
        Array.from({ length: SIDEBAR_FOLD_ABOVE }, () => 'subagent-row subagent-row--done')
      )
    })

    it('puts a longer list in the capped list, under a summary row in the board chip\'s words', async () => {
      fanOut('p1', 30, 6)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
      const block = host.querySelector('.ss-subagents')!
      expect(block.getAttribute('role')).toBe('group')
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('true')
      expect(host.querySelector('.ss-subagents__count')!.textContent).toBe('30 subagents · 6 working')
      expect(host.querySelector('.ss-subagents__working')!.textContent).toBe('6 working')
      // Every row is in the list that scrolls; none sits beside it, where it would add height.
      expect(host.querySelectorAll('.ss-subagents__list > .subagent-row')).toHaveLength(30)
      expect(host.querySelectorAll('.subagent-row')).toHaveLength(30)
      expect([...block.children].map((c) => c.className)).toEqual(['ss-subagents__header', 'ss-subagents__list'])
    })

    it('folds a long list once nothing in it is working, and opens it when one starts', async () => {
      fanOut('p1', 12, 1)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
      expect(host.querySelectorAll('.subagent-row')).toHaveLength(12)
      await act(async () => useAgentNodes.getState().finish('p1-11', {}))
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('false')
      expect(host.querySelectorAll('.subagent-row')).toHaveLength(0)
      // One line is left, and it carries no "working".
      expect(host.querySelector('.ss-subagents__count')!.textContent).toBe('12 subagents')
      await act(async () => start('p1-new', 'p1', 'Plan', 'A new one', 99))
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('true')
      expect(host.querySelectorAll('.ss-subagents__list > .subagent-row')).toHaveLength(13)
    })

    it("a click on the summary row wins over the state from then on, and outlives a remount", async () => {
      fanOut('p1', 12, 3)
      await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
      await act(async () => header('.ss-subagents__header').click())
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('false')
      expect(host.querySelectorAll('.subagent-row')).toHaveLength(0)
      // Another subagent starts: the person folded it, so it stays folded and the count says so.
      await act(async () => start('p1-new', 'p1', 'Plan', 'A new one', 99))
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('false')
      expect(host.querySelector('.ss-subagents__count')!.textContent).toBe('13 subagents · 4 working')
      // The sidebar changes its grouping (the rows remount): the choice is still there.
      await act(async () => root.render(null))
      await act(async () => root.render(<SubagentRows parentNodeId="p1" />))
      expect(header('.ss-subagents__header').getAttribute('aria-expanded')).toBe('false')
      await act(async () => header('.ss-subagents__header').click())
      expect(host.querySelectorAll('.ss-subagents__list > .subagent-row')).toHaveLength(13)
    })

    it('a click on the summary row is not a click on the session row above it', async () => {
      fanOut('p1', 12, 3)
      const onRowClick = vi.fn()
      await act(async () =>
        root.render(
          <div onClick={onRowClick}>
            <SubagentRows parentNodeId="p1" />
          </div>
        )
      )
      await act(async () => header('.ss-subagents__header').click())
      expect(onRowClick).not.toHaveBeenCalled()
    })
  })

  it('a capped list opens at its first working row, by scrolling the list itself', async () => {
    // jsdom lays nothing out: give the rows the offsets a 24px row has, from a shared offset parent.
    const top = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.classList.contains('subagent-row')) return 100 // the list, under a heading
        return 100 + [...this.parentElement!.children].indexOf(this) * 24
      }
    })
    const intoView = vi.fn()
    Element.prototype.scrollIntoView = intoView
    try {
      for (const variant of ['list', 'sidebar'] as const) {
        fanOut('p1', 30, 6)
        await act(async () => root.render(<SubagentRows parentNodeId="p1" variant={variant} />))
        const list = host.querySelector<HTMLElement>(variant === 'list' ? '.card-subagents__list' : '.ss-subagents__list')!
        expect(list.scrollTop, variant).toBe(24 * 24) // 24 finished rows above the first working one
        // A row finishing does not move a list the person may be scrolling.
        list.scrollTop = 48
        await act(async () => useAgentNodes.getState().finish('p1-24', {}))
        expect(list.scrollTop, variant).toBe(48)
        await act(async () => root.render(null))
        useAgentNodes.getState().clearForParent('p1')
      }
      // Never `scrollIntoView`: it would scroll the sidebar (and the page) along with the list.
      expect(intoView).not.toHaveBeenCalled()
    } finally {
      if (top) Object.defineProperty(HTMLElement.prototype, 'offsetTop', top)
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it('the stylesheet caps both lists, lets them scroll, and makes the card modal\'s list give way before the terminal', () => {
    const css = readFileSync(path.join(__dirname, '../styles.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
    const decl = (selector: string): Record<string, string> => {
      const bodies = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector).map((m) => m[2])
      expect(bodies, selector).toHaveLength(1)
      return Object.fromEntries(
        bodies[0].split(';').map((d) => d.split(':').map((p) => p.trim())).filter((d) => d.length === 2 && d[0]).map(([k, v]) => [k, v])
      )
    }
    const px = (v: string | undefined): number => (v && /^\d+(\.\d+)?px$/.test(v) ? parseFloat(v) : NaN)

    // Each list: a height it cannot pass, and its own scroll.
    for (const selector of ['.card-subagents__list', '.ss-subagents__list']) {
      const list = decl(selector)
      expect(px(list['max-height']), selector).toBeGreaterThan(40)
      expect(px(list['max-height']), selector).toBeLessThanOrEqual(200)
      expect(list['overflow-y'], selector).toBe('auto')
    }
    // The sidebar's list hands the wheel on to the sidebar at its ends.
    expect(decl('.ss-subagents__list')['overscroll-behavior']).toBeUndefined()

    // The card modal: the body asks for a real height (a basis, where `flex: 1` asked for none)…
    const body = decl('.kanban-modal__body')
    const [, grow, shrink, basis] = /^(\d+) (\d+) (\S+)$/.exec(body.flex ?? '') ?? []
    expect(Number(grow)).toBe(1)
    expect(px(basis)).toBeGreaterThanOrEqual(160)
    // …and still shrinks rather than overflowing the modal when even that cannot be had.
    expect(body['min-height']).toBe('0')
    // The section gives way first (its shrink factor dwarfs the body's), down to its fold row.
    const section = decl('.card-subagents')
    const [, sGrow, sShrink, sBasis] = /^(\d+) (\d+) (\S+)$/.exec(section.flex ?? '') ?? []
    expect(Number(sGrow)).toBe(0)
    expect(sBasis).toBe('auto')
    expect(Number(sShrink)).toBeGreaterThanOrEqual(100 * Number(shrink))
    expect(section.overflow).toBe('hidden')
    expect(section['min-height']).toMatch(/var\(--card-subagents-head\)/)
    // …which works only if the list inside can lose its height.
    const list = decl('.card-subagents__list')
    expect(list['min-height']).toBe('0')
    expect(list.flex).toMatch(/^0 [1-9]\d* auto$/)
  })
})

describe('the sessions sidebar lists subagents under their session', () => {
  const noop = (): void => {}
  const props: SessionsSidebarProps = {
    open: true, pinned: true, liveActiveNodes: null, onTogglePin: noop, onClose: noop,
    onFocusNode: noop, onCloseSession: noop, onRenameSession: noop, onAiNameSession: noop,
    onRowContextMenu: noop, onProjectContextMenu: noop, onSwitchProject: noop, onAddToProject: noop,
    onMoveToGroup: noop, onAiNameGroup: noop, onReorder: noop, onReorderGroup: noop,
    onReorderProject: noop, onReopenProject: noop, onDeleteProject: noop,
    onReopenClosedSession: noop, onDiscardClosedSession: noop, onOpenClosedTranscript: noop
  }
  const project = {
    id: 'proj',
    cwd: '/repo/proj',
    name: 'proj',
    color: '#fff',
    nodes: [
      { id: 'n-agent', kind: 'terminal', title: 'Claude', color: '#d97757', agentId: 'claude', position: { x: 0, y: 0 } },
      { id: 'n-plain', kind: 'terminal', title: 'Shell', color: '#888', position: { x: 0, y: 500 } }
    ],
    viewport: { x: 0, y: 0, zoom: 1 }
  } as unknown as Project
  let grouping: 'project' | 'status'

  beforeEach(() => {
    resetSessionsForTest()
    window.nodeTerminal = { sshFs: {} } as NodeTerminalApi
    useProjects.setState({ projects: [project], activeProjectId: 'proj' })
    grouping = useSettings.getState().settings.sidebarGrouping
  })
  afterEach(async () => {
    // Empty the tree before the settings and sessions it reads go away.
    await act(async () => root.render(null))
    useSettings.setState((s) => ({ settings: { ...s.settings, sidebarGrouping: grouping } }))
    resetSessionsForTest()
  })

  async function mountSidebar(mode: 'project' | 'status'): Promise<void> {
    useSettings.setState((s) => ({ settings: { ...s.settings, sidebarGrouping: mode } }))
    const api = { git: { status: vi.fn(async () => ({ hasRepo: false })) }, fs: {} } as unknown as NodeTerminalApi
    const session = createSession('local', api, 'local')
    setActiveSession(session.id)
    await act(async () =>
      root.render(
        <SessionProvider session={session}>
          <SessionsSidebar {...props} />
        </SessionProvider>
      )
    )
  }

  for (const mode of ['project', 'status'] as const) {
    it(`${mode} mode: a relay / team tab's node gets no rows, whatever the local store holds`, async () => {
      // A team tab shares node ids with the SSH project handed to it; the local card store is not
      // its host's, so nothing listed under it may come from there.
      useProjects.setState({ projects: [{ ...project, remote: true } as Project], activeProjectId: 'proj' })
      start('a1', 'n-agent', 'Explore', 'Map the repo', 1)
      await mountSidebar(mode)
      expect(host.querySelector('.ss-row')).not.toBeNull()
      expect(host.querySelector('.ss-subagents')).toBeNull()
    })

    it(`${mode} mode: the rows follow the agent's session row, and only that one`, async () => {
      start('a1', 'n-agent', 'Explore', 'Map the repo', 1)
      start('a2', 'n-agent', 'Plan', 'Plan the fix', 2)
      await mountSidebar(mode)
      const lists = [...host.querySelectorAll('.ss-subagents')]
      expect(lists).toHaveLength(1)
      // Directly under the agent's session row, inside the same row wrapper.
      const row = lists[0].previousElementSibling!
      expect(row.classList.contains('ss-row')).toBe(true)
      expect(row.textContent).toContain('Claude')
      expect(lists[0].querySelectorAll('.subagent-row')).toHaveLength(2)
      // The plain terminal's wrapper holds its row and nothing else.
      const plain = [...host.querySelectorAll('.ss-rowdrop')].find((w) => w.textContent!.includes('Shell'))!
      expect(plain.children).toHaveLength(1)
    })
  }
})
