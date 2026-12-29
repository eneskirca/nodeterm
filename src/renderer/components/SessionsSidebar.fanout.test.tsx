// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeTerminalApi, Project } from '@shared/types'
import { WORKING_STALE_MS } from '@shared/agents/stale'
import { SessionsSidebar, type SessionsSidebarProps } from './SessionsSidebar'
import { useProjects } from '../state/projects'
import { useSettings } from '../state/settings'
import { useAgentNodes } from '../state/agentNodes'
import {
  agentStatusForProject,
  createSession,
  setActiveSession,
  SessionProvider,
  resetSessionsForTest,
  type WorkspaceSession
} from '../session/session'

// The RENDERED sidebar, not the functions it calls: the card store subscription, the lookup it
// builds from it and the two list builders it hands that lookup to all live in the component, and
// removing any one of them leaves every pure test green.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const noop = (): void => {}
const props: SessionsSidebarProps = {
  open: true, pinned: true, liveActiveNodes: null, onTogglePin: noop, onClose: noop,
  onFocusNode: noop, onCloseSession: noop, onRenameSession: noop, onAiNameSession: noop,
  onRowContextMenu: noop, onProjectContextMenu: noop, onSwitchProject: noop, onAddToProject: noop,
  onMoveToGroup: noop, onAiNameGroup: noop, onReorder: noop, onReorderGroup: noop,
  onReorderProject: noop, onReopenProject: noop, onDeleteProject: noop,
  onReopenClosedSession: noop, onDiscardClosedSession: noop, onOpenClosedTranscript: noop
}

const PARENT = 'fanout-parent'
const TITLE = 'Parent session'
const SESSION = 'sess-1'

const project = (id: string, over: Partial<Project> = {}): Project =>
  ({
    id,
    cwd: `/repo/${id}`,
    name: id,
    color: '#fff',
    nodes: [{ id: PARENT, kind: 'terminal', title: TITLE, color: '#888', agentId: 'claude' }],
    viewport: { x: 0, y: 0, zoom: 1 },
    ...over
  }) as Project

let root: Root
let host: HTMLDivElement
let session: WorkspaceSession
const grouping = useSettings.getState().settings.sidebarGrouping

const setGrouping = (mode: 'project' | 'status'): void =>
  useSettings.setState((s) => ({ settings: { ...s.settings, sidebarGrouping: mode } }))

const status = (projectId = 'a') => agentStatusForProject(projectId).store.getState()
const cards = () => useAgentNodes.getState()

const render = (over: Partial<SessionsSidebarProps> = {}): Promise<void> =>
  act(async () => {
    root.render(
      <SessionProvider session={session}>
        <SessionsSidebar {...props} {...over} />
      </SessionProvider>
    )
  })

/** The status-mode section header the parent's row sits under. */
const sectionOfParent = (): string | undefined => {
  for (const section of host.querySelectorAll('.ss-status')) {
    const rows = [...section.querySelectorAll('.ss-row')]
    if (rows.some((r) => r.textContent?.includes(TITLE))) {
      return section.querySelector('.ss-status__label')?.textContent ?? undefined
    }
  }
  return undefined
}

/** A finished turn the user has already read: the row the issue found under Idle. */
const finishedAndRead = async (projectId = 'a'): Promise<void> => {
  await act(async () => {
    status(projectId).setSessionId(PARENT, SESSION)
    status(projectId).setState(PARENT, 'done', 'claude')
    status(projectId).clearUnread(PARENT)
  })
}

beforeEach(() => {
  resetSessionsForTest()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', noop)
  window.nodeTerminal = { sshFs: {} } as NodeTerminalApi
  const api = { git: { status: vi.fn(async () => ({ hasRepo: false })) }, fs: {} } as unknown as NodeTerminalApi
  session = createSession('local', api, 'local')
  setActiveSession(session.id)
  useProjects.setState({ projects: [project('a')], activeProjectId: 'a' })
  useAgentNodes.setState({ byId: {}, activityById: {}, lastActivityAt: {}, expanded: {}, autoHideFinished: false })
  status().remove(PARENT)
  setGrouping('status')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  status().remove(PARENT)
  useAgentNodes.setState({ byId: {}, activityById: {}, lastActivityAt: {} })
  setGrouping(grouping)
  resetSessionsForTest()
  vi.unstubAllGlobals()
})

describe('the rendered sidebar keeps a session Running while its background subagents work', () => {
  it('moves the row from Idle to Running when a subagent starts, and back when the last one ends', async () => {
    await render()
    await finishedAndRead()
    expect(sectionOfParent()).toBe('Idle')

    await act(async () => {
      cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION })
      cards().start('c2', { parentNodeId: PARENT, sessionId: SESSION })
    })
    expect(sectionOfParent()).toBe('Running')

    await act(async () => cards().finish('c1', {}))
    expect(sectionOfParent()).toBe('Running')

    await act(async () => cards().finish('c2', {}))
    expect(sectionOfParent()).toBe('Idle')
  })

  it('does not hold the row forever when a subagent end never arrives: the stale sweep releases it', async () => {
    await render()
    await finishedAndRead()
    await act(async () => cards().start('lost', { parentNodeId: PARENT, sessionId: SESSION }))
    expect(sectionOfParent()).toBe('Running')
    const startedAt = cards().byId['lost'].startedAt

    await act(async () => cards().sweepStaleWorking(startedAt + WORKING_STALE_MS - 1))
    expect(sectionOfParent()).toBe('Running')

    await act(async () => cards().sweepStaleWorking(startedAt + WORKING_STALE_MS + 1))
    expect(sectionOfParent()).toBe('Idle')
  })

  it('releases the row at once when the cards of its node are cleared (session end, node closed)', async () => {
    await render()
    await finishedAndRead()
    await act(async () => cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION }))
    expect(sectionOfParent()).toBe('Running')

    await act(async () => cards().clearForParent(PARENT))
    expect(sectionOfParent()).toBe('Idle')
  })

  it('leaves an unread result under Unread until it is read', async () => {
    await render()
    await finishedAndRead()
    await act(async () => {
      status().markUnread(PARENT)
      cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION })
    })
    expect(sectionOfParent()).toBe('Unread')

    await act(async () => status().clearUnread(PARENT))
    expect(sectionOfParent()).toBe('Running')
  })

  it('keeps a session that waits for the user under Need attention', async () => {
    await render()
    await finishedAndRead()
    await act(async () => {
      cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION })
      status().setState(PARENT, 'blocked', 'claude')
    })
    expect(sectionOfParent()).toBe('Need attention')

    await act(async () => status().setState(PARENT, 'waiting', 'claude'))
    expect(sectionOfParent()).toBe('Need attention')
  })

  it('ignores a card left by an earlier session in the same pane', async () => {
    await render()
    await finishedAndRead()
    await act(async () => cards().start('old', { parentNodeId: PARENT, sessionId: 'an-earlier-session' }))
    expect(sectionOfParent()).toBe('Idle')
  })

  it('does not lift a relay tab row from a local card that shares its node id', async () => {
    // A team tab serves the same canvas as the local SSH project, so the node id is the same; the
    // card store holds only the LOCAL session's cards.
    useProjects.setState({ projects: [project('team', { remote: true })], activeProjectId: 'team' })
    await render()
    await finishedAndRead('team')
    expect(sectionOfParent()).toBe('Idle')

    await act(async () => cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION }))
    expect(sectionOfParent()).toBe('Idle')
  })

  it('shows the running dot in project grouping too', async () => {
    setGrouping('project')
    await render()
    await finishedAndRead()
    const row = (): Element => [...host.querySelectorAll('.ss-row')].find((r) => r.textContent?.includes(TITLE))!
    expect(row().querySelector('.ss-dot--working')).toBeNull()

    await act(async () => cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION }))
    expect(row().querySelector('.ss-dot--working')).not.toBeNull()

    await act(async () => cards().finish('c1', {}))
    expect(row().querySelector('.ss-dot--working')).toBeNull()
  })

  it('reads the card store again when it opens, after changes it did not follow while closed', async () => {
    await render({ open: false })
    await finishedAndRead()
    await act(async () => cards().start('c1', { parentNodeId: PARENT, sessionId: SESSION }))
    expect(host.querySelector('.ss-status')).toBeNull()

    await render({ open: true })
    expect(sectionOfParent()).toBe('Running')
  })
})
