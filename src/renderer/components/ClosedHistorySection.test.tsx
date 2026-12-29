// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ClosedHistorySection } from './ClosedHistorySection'
import type { Project } from '@shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const projects: Project[] = [
  {
    id: 'p1', name: 'closed-proj', color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [],
    closed: true, closedAt: 100
  },
  {
    id: 'p2', name: 'open-proj', color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [],
    closedSessions: [{
      id: 'e1', closedAt: 200,
      node: { id: 'n1', kind: 'terminal', position: { x: 0, y: 0 }, size: { width: 1, height: 1 }, title: 'my shell', color: '#fff', group: null, cwd: '/tmp/x' },
      absolutePosition: { x: 0, y: 0 }
    }]
  }
]

const noop = () => {}
const baseProps = {
  nowMs: 1000, collapsed: false, onToggleCollapse: noop,
  onReopenProject: noop, onDeleteProject: noop, onReopenSession: noop, onDiscardSession: noop,
  onOpenTranscript: noop
}

describe('ClosedHistorySection', () => {
  let root: Root
  let host: HTMLElement

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })
  const render = async (el: React.ReactElement): Promise<void> => {
    await act(async () => root.render(el))
  }

  it('renders nothing when there is no history', async () => {
    await render(
      <ClosedHistorySection
        {...baseProps}
        projects={[{ id: 'p3', name: 'x', color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [] }]}
      />
    )
    expect(host.innerHTML).toBe('')
  })

  it('renders closed projects and closed sessions, one reopenable row each', async () => {
    await render(<ClosedHistorySection {...baseProps} projects={projects} />)
    const rows = host.querySelectorAll('.sessions-sidebar__history-item')
    expect(rows).toHaveLength(2)
    expect(host.textContent).toContain('my shell')
    expect(host.textContent).toContain('closed-proj')
  })

  it('renders a project row glyph with the sidebar\'s own monogram class', async () => {
    // ProjectGlyph carries no box CSS of its own — "every wired call site passes its own
    // className" — so without this the monogram fallback is a bare colored span, not the 18px
    // circular badge every other project row in this sidebar shows.
    await render(<ClosedHistorySection {...baseProps} projects={projects} />)
    const projectRow = Array.from(host.querySelectorAll('.sessions-sidebar__history-item'))
      .find((el) => el.textContent?.includes('closed-proj'))
    expect(projectRow?.querySelector('.ss-group__monogram')).toBeTruthy()
  })

  it('calls onReopenSession with projectId+entryId on click', async () => {
    const onReopenSession = vi.fn()
    await render(<ClosedHistorySection {...baseProps} projects={projects} onReopenSession={onReopenSession} />)
    const sessionRow = Array.from(host.querySelectorAll('.sessions-sidebar__history-item'))
      .find((el) => el.textContent?.includes('my shell'))
    expect(sessionRow).toBeDefined()
    await act(async () => sessionRow!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onReopenSession).toHaveBeenCalledWith('p2', 'e1')
  })

  it('calls onDiscardSession from its × without also triggering reopen', async () => {
    const onReopenSession = vi.fn()
    const onDiscardSession = vi.fn()
    await render(
      <ClosedHistorySection
        {...baseProps} projects={projects}
        onReopenSession={onReopenSession} onDiscardSession={onDiscardSession}
      />
    )
    const del = host.querySelector('.sessions-sidebar__history-del[aria-label="Discard"]') as HTMLElement
    expect(del).toBeTruthy()
    await act(async () => del.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onDiscardSession).toHaveBeenCalledWith('p2', 'e1')
    expect(onReopenSession).not.toHaveBeenCalled()
  })

  it('pressing Enter on the × keyboard-activates discard without also triggering reopen', async () => {
    // A real browser synthesizes a `click` on a focused <button> when Enter/Space is pressed,
    // AFTER the keydown has already bubbled (a keydown handler's stopPropagation cannot stop a
    // separate click event from firing). jsdom's dispatchEvent does not synthesize that click for
    // us, so both events are dispatched explicitly here to reproduce the real sequence: the
    // keydown must not reach the row's onKeyDown (which would fire reopen), and the button's own
    // onClick still fires discard as it always did for a mouse click.
    const onReopenSession = vi.fn()
    const onDiscardSession = vi.fn()
    await render(
      <ClosedHistorySection
        {...baseProps} projects={projects}
        onReopenSession={onReopenSession} onDiscardSession={onDiscardSession}
      />
    )
    const del = host.querySelector('.sessions-sidebar__history-del[aria-label="Discard"]') as HTMLElement
    expect(del).toBeTruthy()
    await act(async () => {
      del.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      del.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onDiscardSession).toHaveBeenCalledWith('p2', 'e1')
    expect(onReopenSession).not.toHaveBeenCalled()
  })

  // Issue #531 — the way back to a closed session's conversation.
  describe('the transcript control', () => {
    const agentProject = (over: Record<string, unknown> = {}, entryOver: Record<string, unknown> = {}): Project[] => [
      {
        id: 'p2', name: 'open-proj', color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [],
        closedSessions: [{
          id: 'e1', closedAt: 200,
          node: {
            id: 'a1', kind: 'terminal', position: { x: 0, y: 0 }, title: 'reviewer', color: '#fff',
            group: null, cwd: '/repo', agentId: 'claude', ...over
          },
          absolutePosition: { x: 0, y: 0 },
          ...entryOver
        }]
      } as unknown as Project
    ]

    it('opens the transcript for a closed agent session, without also triggering reopen', async () => {
      const onOpenTranscript = vi.fn()
      const onReopenSession = vi.fn()
      await render(
        <ClosedHistorySection
          {...baseProps} projects={agentProject({}, { sessionId: 's1' })}
          onOpenTranscript={onOpenTranscript} onReopenSession={onReopenSession}
        />
      )
      const btn = host.querySelector('.sessions-sidebar__history-transcript') as HTMLButtonElement
      expect(btn).toBeTruthy()
      expect(btn.disabled).toBe(false)
      await act(async () => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      expect(onOpenTranscript).toHaveBeenCalledWith('p2', 'e1')
      expect(onReopenSession).not.toHaveBeenCalled()
    })

    it('shows the control DISABLED with its reason when the id was never recorded', async () => {
      // A silently-absent control would leave the user believing closing destroyed the record.
      await render(<ClosedHistorySection {...baseProps} projects={agentProject()} />)
      const btn = host.querySelector('.sessions-sidebar__history-transcript') as HTMLButtonElement
      expect(btn).toBeTruthy()
      expect(btn.disabled).toBe(true)
      expect(btn.title).toContain('session id')
    })

    it('shows it disabled for a remote session, naming the host as the reason', async () => {
      await render(
        <ClosedHistorySection
          {...baseProps} projects={agentProject({ sshRemoteTmux: true }, { sessionId: 's1' })}
        />
      )
      const btn = host.querySelector('.sessions-sidebar__history-transcript') as HTMLButtonElement
      expect(btn.disabled).toBe(true)
      expect(btn.title).toContain('remote host')
    })

    it('renders no control at all for a plain terminal — it never had a conversation', async () => {
      await render(<ClosedHistorySection {...baseProps} projects={projects} />)
      expect(host.querySelector('.sessions-sidebar__history-transcript')).toBeNull()
    })
  })

  it('collapsed hides the row list but keeps the header', async () => {
    await render(<ClosedHistorySection {...baseProps} projects={projects} collapsed={true} />)
    expect(host.textContent).toContain('Recently closed')
    expect(host.textContent).not.toContain('my shell')
  })

  describe('grouped by project', () => {
    const grouped = { ...baseProps, mode: 'project' as const, onModeChange: noop }

    it('puts a closed session under its project header, newest project first', async () => {
      await render(<ClosedHistorySection {...grouped} projects={projects} />)
      const heads = Array.from(host.querySelectorAll('.sessions-sidebar__history-ghead'))
      expect(heads.map((h) => h.textContent)).toEqual([
        expect.stringContaining('open-proj'),
        expect.stringContaining('closed-proj')
      ])
      const group = heads[0].parentElement!
      expect(group.querySelector('.sessions-sidebar__history-item--nested')?.textContent).toContain('my shell')
    })

    it('offers Reopen on a closed tab only, from its header', async () => {
      const onReopenProject = vi.fn()
      await render(<ClosedHistorySection {...grouped} projects={projects} onReopenProject={onReopenProject} />)
      const head = Array.from(host.querySelectorAll('.sessions-sidebar__history-ghead'))
        .find((h) => h.textContent?.includes('closed-proj'))!
      expect(host.querySelectorAll('.sessions-sidebar__history-reopen')).toHaveLength(1)
      await act(async () => (head.querySelector('.sessions-sidebar__history-reopen') as HTMLElement).click())
      expect(onReopenProject).toHaveBeenCalledWith('p1')
    })

    it('hides a collapsed group\'s sessions, and toggles through onToggleGroup', async () => {
      const onToggleGroup = vi.fn()
      await render(
        <ClosedHistorySection {...grouped} projects={projects} isGroupCollapsed={(id) => id === 'p2'} onToggleGroup={onToggleGroup} />
      )
      expect(host.textContent).not.toContain('my shell')
      const head = Array.from(host.querySelectorAll('.sessions-sidebar__history-ghead'))
        .find((h) => h.textContent?.includes('open-proj')) as HTMLElement
      await act(async () => head.click())
      expect(onToggleGroup).toHaveBeenCalledWith('p2', true)
    })

    it('a query finds a session by its project name and opens collapsed groups', async () => {
      await render(
        <ClosedHistorySection {...grouped} projects={projects} query="open-pr" isGroupCollapsed={() => true} />
      )
      expect(host.textContent).toContain('my shell')
      expect(host.textContent).not.toContain('closed-proj')
    })

    it('switches mode without toggling the section', async () => {
      const onModeChange = vi.fn()
      const onToggleCollapse = vi.fn()
      await render(
        <ClosedHistorySection {...grouped} projects={projects} onModeChange={onModeChange} onToggleCollapse={onToggleCollapse} />
      )
      const byTime = Array.from(host.querySelectorAll('.sessions-sidebar__history-mode'))
        .find((b) => b.textContent === 'By time') as HTMLElement
      await act(async () => byTime.click())
      expect(onModeChange).toHaveBeenCalledWith('time')
      expect(onToggleCollapse).not.toHaveBeenCalled()
    })
  })

  it('flat mode names each session\'s project and says when nothing matches', async () => {
    await render(<ClosedHistorySection {...baseProps} projects={projects} />)
    expect(host.querySelector('.sessions-sidebar__history-project')?.textContent).toBe('open-proj')
    await render(<ClosedHistorySection {...baseProps} projects={projects} query="zzz" />)
    expect(host.textContent).toContain('Nothing closed matches')
  })
})
