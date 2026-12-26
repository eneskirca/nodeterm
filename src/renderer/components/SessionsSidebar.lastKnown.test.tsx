// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeTerminalApi, Project } from '@shared/types'
import { SessionsSidebar, type SessionsSidebarProps } from './SessionsSidebar'
import { useProjects } from '../state/projects'
import { useSettings } from '../state/settings'
import { useAgentNodes } from '../state/agentNodes'
import type { AgentNodeStatus } from '../state/agentStatus'
import {
  agentStatusForProject,
  createSession,
  setActiveSession,
  SessionProvider,
  resetSessionsForTest,
  type WorkspaceSession
} from '../session/session'

// Issue #1523, on the RENDERED sidebar: the words must be text on the row (`textContent` does not
// see a `title`), on exactly the rows whose Done is remembered rather than reported.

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

const HINT = 'Last known: Done'
const NODE = 'last-known-node'
const SESSION = 'sess-1'

let root: Root
let host: HTMLDivElement
let session: WorkspaceSession
const grouping = useSettings.getState().settings.sidebarGrouping

const show = async (mode: 'project' | 'status', entry: AgentNodeStatus, cwd?: string): Promise<HTMLElement> => {
  useSettings.setState((s) => ({ settings: { ...s.settings, sidebarGrouping: mode } }))
  const node = { id: NODE, kind: 'terminal', title: 'Parent session', color: '#888', agentId: 'claude', cwd }
  useProjects.setState({
    projects: [{ id: 'a', name: 'a', color: '#fff', nodes: [node], viewport: { x: 0, y: 0, zoom: 1 } } as unknown as Project],
    activeProjectId: 'a'
  })
  agentStatusForProject('a').store.setState({ byId: { [NODE]: entry } })
  await act(async () => {
    root.render(
      <SessionProvider session={session}>
        <SessionsSidebar {...props} />
      </SessionProvider>
    )
  })
  return host.querySelector<HTMLElement>('.ss-row')!
}

const restored = (state?: AgentNodeStatus['state'], over: Partial<AgentNodeStatus> = {}): AgentNodeStatus => ({
  unread: false,
  sessionId: SESSION,
  lastSeen: { at: Date.now() - 2 * 3_600_000, restored: true, ...(state ? { state } : {}) },
  ...over
})

beforeEach(() => {
  resetSessionsForTest()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', noop)
  window.nodeTerminal = { sshFs: {} } as NodeTerminalApi
  const api = { git: { status: vi.fn(async () => ({ hasRepo: false })) }, fs: {} } as unknown as NodeTerminalApi
  session = createSession('local', api, 'local')
  setActiveSession(session.id)
  useAgentNodes.setState({ byId: {}, activityById: {}, lastActivityAt: {}, expanded: {}, autoHideFinished: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  agentStatusForProject('a').store.setState({ byId: {} })
  useAgentNodes.setState({ byId: {}, activityById: {}, lastActivityAt: {} })
  useSettings.setState((s) => ({ settings: { ...s.settings, sidebarGrouping: grouping } }))
  resetSessionsForTest()
  vi.unstubAllGlobals()
})

describe('a restored row last known done says so on the row', () => {
  it('status mode: under Unknown, beside the age, with the hover texts kept', async () => {
    const row = await show('status', restored('done'), '/repo/a')
    expect(row.closest('.ss-status')!.querySelector('.ss-status__label')!.textContent).toBe('Unknown')
    expect(row.querySelector('.ss-meta')!.textContent).toContain(`${HINT}seen 2h ago`)
    expect(row.querySelector('.ss-dot--unknown')!.getAttribute('title')).toBe(HINT)
    expect(row.querySelector('.ss-meta__state-age')!.getAttribute('title')).toContain('Last known state: Done.')
  })

  it('project mode: the same words, without an age', async () => {
    const row = await show('project', restored('done'), '/repo/a')
    expect(row.querySelector('.ss-meta')!.textContent).toBe(`a${HINT}`)
    expect(row.querySelector('.ss-dot--unknown')).not.toBeNull()
  })

  it('project mode: a session with no folder to show still says it', async () => {
    const row = await show('project', restored('done'))
    expect(row.querySelector('.ss-meta')!.textContent).toBe(HINT)
  })
})

describe.each(['status', 'project'] as const)('%s mode: no other row says it', (mode) => {
  it.each([
    ['last known working', restored('working')],
    ['last known waiting', restored('waiting')],
    ['last known blocked', restored('blocked')],
    ['nothing known', restored()],
    ['a live done', { unread: false, sessionId: SESSION, state: 'done', lastEventAt: Date.now() }],
    ['an unread one last known done', restored('done', { unread: true })]
  ] as [string, AgentNodeStatus][])('%s', async (_name, entry) => {
    const row = await show(mode, entry, '/repo/a')
    expect(row.textContent).toContain('Parent session')
    expect(row.textContent).not.toContain('Last known')
  })

  it('one lifted to Running by a working subagent (#1503)', async () => {
    useAgentNodes.getState().start('c1', { parentNodeId: NODE, sessionId: SESSION })
    const row = await show(mode, restored('done'), '/repo/a')
    expect(row.querySelector('.ss-dot--working')).not.toBeNull()
    expect(row.textContent).not.toContain('Last known')
  })
})
