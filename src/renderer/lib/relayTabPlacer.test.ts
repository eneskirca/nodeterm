import { describe, it, expect, beforeEach, vi } from 'vitest'
import { addRelayTab, useProjects } from '../state/projects'
import {
  bindProjectToSession,
  createSession,
  disposeSession,
  projectIdsBoundToSession,
  resetSessionsForTest,
  sessionCount,
  sessionForProject,
  boundSessionForProject,
  takeSessionOffline,
  unbindProject
} from '../session/session'
import {
  handleRelayDrop,
  openRelayTab,
  NOTHING_OPEN_NOTICE,
  NOTHING_PLACED_NOTICE,
  type RelayTab
} from '../session/relay-tab'
import type { RelayApiHandle } from '../bridge/relay-api'
import { createTeamTabs, type TeamTabs } from './hostedTeamTabs'
import { teamTabStoreOps } from './hostedTeamTabStore'
import { RECONNECT_TAB_CLOSED, relayTabPlacer, seatMount, seatTeamId } from './relayTabPlacer'
import type { NodeTerminalApi, Project, Workspace } from '@shared/types'

// A seat (Team Access) connection end to end, against the REAL projects store, session registry
// and tab model: what `openRelayTab` and the placer Canvas hands it do to the user's tab bar when
// the host shares its whole workspace (issue #1507). Only the relay api is a fake.

const LABEL = 'Remote host'

const store = () => useProjects.getState()
/** What the tab bar renders: the open projects, in order. */
const tabBar = () => store().projects.filter((p) => !p.closed).map((p) => p.id)
const savedIds = () => store().toWorkspace().projects.map((p) => p.id)

function hostProject(id: string, extra: Partial<Project> = {}): Project {
  return { id, name: `Project ${id}`, color: '#888', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], ...extra } as Project
}

function hostWs(activeProjectId: string, projects: Project[]): Workspace {
  return { version: 2, activeProjectId, projects }
}

function fakeHandle(ws: Workspace): RelayApiHandle {
  const api = {
    workspace: { load: vi.fn().mockResolvedValue(ws) },
    presence: {
      hello: vi.fn().mockResolvedValue({ clientId: 'x', peers: [] }),
      onSync: vi.fn(() => () => {}),
      onPeer: vi.fn(() => () => {})
    },
    onAgentStatus: vi.fn(() => () => {}),
    agentStatusSnapshot: vi.fn().mockResolvedValue([])
  } as unknown as NodeTerminalApi
  return { api, ready: () => Promise.resolve(), close: vi.fn() }
}

let tabs: TeamTabs
let notice = vi.fn<(text: string) => void>()
let connections = 0

/** Mount a seat connection the way Canvas's `mountRemoteMirror` does for a pairing offer, its
 *  success path included: the offline sessions the mount replaced are disposed only once it stands,
 *  and the tabs it reused come back un-greyed. */
async function connect(
  ws: Workspace,
  reconnect?: { projectId: string; staleSessionId?: string }
): Promise<RelayTab> {
  const connectionId = `conn-${++connections}`
  const handle = fakeHandle(ws)
  const seat = seatMount(tabs, {
    connectionId,
    label: LABEL,
    reconnectProjectId: reconnect?.projectId,
    staleSessionId: reconnect?.staleSessionId
  })
  const tab = await openRelayTab(connectionId, LABEL, {
    relayClient: { onClosed: () => () => {} },
    buildApi: () => handle,
    addProject: reconnect ? () => ({ id: reconnect.projectId }) : (name) => addRelayTab(name),
    setActiveProject: (id) => store().setActive(id),
    notice,
    ...seat.deps
  })
  const replaced = seat.replacedSessions()
  if (reconnect || replaced.length > 0) {
    for (const id of replaced) disposeSession(id)
    for (const id of tab.projectIds) store().setProjectUnavailable(id, false)
  }
  return tab
}

/** An involuntary drop, as Canvas handles it. */
function drop(tab: RelayTab): void {
  handleRelayDrop(tab, { setProjectUnavailable: (id, v) => store().setProjectUnavailable(id, v) })
}

/** The user closing one tab, as Canvas's `performCloseProject` does for a relay tab. */
function closeTab(projectId: string): void {
  const { remaining } = tabs.closeTab(projectId)
  if (remaining.length === 0) {
    const s = boundSessionForProject(projectId)
    if (s?.source === 'relay') disposeSession(s.id)
  }
  store().closeProject(projectId)
}

beforeEach(() => {
  resetSessionsForTest()
  createSession('local', { marker: 'local' } as unknown as NodeTerminalApi, 'This Mac')
  store().hydrate({ version: 2, activeProjectId: '', projects: [] })
  const model: TeamTabs = createTeamTabs(teamTabStoreOps((id) => model.teamOf(id)))
  tabs = model
  notice = vi.fn<(text: string) => void>()
  connections = 0
})

describe('a seat connection opens one tab per project the host has open (#1507)', () => {
  it('the reported case: a closed first project, two open ones — both come up, the host\'s active one in front', async () => {
    const mine = store().addProject('Mine')
    store().setActive(mine.id)

    const tab = await connect(
      hostWs('other', [hostProject('old', { closed: true }), hostProject('work'), hostProject('other')])
    )

    // Two visible tabs beside the user's own, under the HOST's ids (the relay api translates none).
    expect(tabBar()).toEqual([mine.id, 'work', 'other'])
    expect(tab.projectIds).toEqual(['work', 'other'])
    expect(store().activeProjectId).toBe('other')
    // One connection serves both.
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['work', 'other'])
    expect(sessionForProject('work').id).toBe(tab.sessionId)
    expect(sessionForProject('other').id).toBe(tab.sessionId)
    // The closed project never reached this machine, and no relay tab is ever saved here.
    expect(store().projects.some((p) => p.closed)).toBe(false)
    expect(store().getProject('work')).toMatchObject({ name: 'Project work', remote: true })
    expect(savedIds()).toEqual([mine.id])
    expect(notice).not.toHaveBeenCalled()
  })

  it('a project-scoped invite (the host narrowed the workspace to one) is one tab, under the host\'s id', async () => {
    const tab = await connect(hostWs('only', [hostProject('only')]))
    expect(tabBar()).toEqual(['only'])
    expect(tab.projectId).toBe('only')
  })

  it('a host with nothing open: one placeholder tab named after the connection, and the user is told', async () => {
    const tab = await connect(hostWs('old', [hostProject('old', { closed: true })]))
    expect(tab.projectIds).toHaveLength(1)
    expect(store().getProject(tab.projectId)).toMatchObject({ name: LABEL, remote: true })
    expect(tabBar()).toEqual([tab.projectId])
    expect(savedIds()).toEqual([])
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith(NOTHING_OPEN_NOTICE)
  })
})

describe('the tabs go offline and come back together', () => {
  it('a drop greys every tab; ONE new code brings them all back, following what the host has open now', async () => {
    const first = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    // The tab picked up a node over canvas sync while it was live.
    const node = { id: 'terminal-1', kind: 'terminal', title: 'A', color: '#111', position: { x: 0, y: 0 } }
    store().replaceProject({ ...(store().getProject('work') as Project), nodes: [node] } as unknown as Project)

    drop(first)
    expect(store().getProject('work')?.unavailable).toBe(true)
    expect(store().getProject('other')?.unavailable).toBe(true)
    expect(tabBar()).toEqual(['work', 'other']) // greyed, never removed

    // While this desktop was away the host closed `other` and opened `fresh`. The user clicks the
    // greyed `work` tab and pastes one new code.
    const second = await connect(hostWs('fresh', [hostProject('work'), hostProject('fresh')]), {
      projectId: 'work',
      staleSessionId: first.sessionId
    })

    expect(second.projectIds).toEqual(['work', 'fresh'])
    expect(tabBar()).toEqual(['work', 'fresh'])
    // `work` is the SAME tab (its nodes survived), not a fresh copy of the host's file.
    expect(store().getProject('work')?.nodes.map((n) => n.id)).toEqual(['terminal-1'])
    // The clicked tab is the one in front, over the project the host is looking at.
    expect(store().activeProjectId).toBe('work')
    // Both ride the new session; the stale one is gone and nothing is still greyed.
    expect(projectIdsBoundToSession(second.sessionId)).toEqual(['work', 'fresh'])
    expect(sessionCount()).toBe(2) // local + the fresh relay session
    expect(store().projects.some((p) => p.unavailable)).toBe(false)
    expect(notice).not.toHaveBeenCalled()
  })

  it('a reconnect that finds nothing open keeps ONE placeholder and says so; the next one fills it', async () => {
    const first = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    drop(first)

    const second = await connect(hostWs('', [hostProject('work', { closed: true })]), {
      projectId: 'work',
      staleSessionId: first.sessionId
    })
    expect(second.projectIds).toHaveLength(1)
    const placeholder = second.projectId
    expect(tabBar()).toEqual([placeholder])
    expect(store().getProject(placeholder)).toMatchObject({ name: LABEL, remote: true })
    expect(notice).toHaveBeenCalledWith(NOTHING_OPEN_NOTICE)

    drop(second)
    const third = await connect(hostWs('work', [hostProject('work')]), {
      projectId: placeholder,
      staleSessionId: second.sessionId
    })
    expect(tabBar()).toEqual(['work']) // the placeholder made way for the real tab
    expect(third.projectIds).toEqual(['work'])
    expect(store().activeProjectId).toBe('work')
  })

  it('a tab the user closed stays closed across a reconnect; the connection lived on for the others', async () => {
    const first = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    closeTab('other')
    expect(sessionCount()).toBe(2) // the connection still serves `work`
    expect(sessionForProject('work').id).toBe(first.sessionId)

    drop(first)
    const second = await connect(hostWs('work', [hostProject('work'), hostProject('other')]), {
      projectId: 'work',
      staleSessionId: first.sessionId
    })
    expect(second.projectIds).toEqual(['work'])
    expect(tabBar()).toEqual(['work'])
  })

  it('a reconnect whose tabs were ALL closed meanwhile brings none of them back and leaves no session', async () => {
    const first = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    drop(first)
    // The user gives up on the connection while the new code is being confirmed.
    store().closeProject('work')
    store().closeProject('other')

    await expect(
      connect(hostWs('work', [hostProject('work'), hostProject('other')]), {
        projectId: 'work',
        staleSessionId: first.sessionId
      })
    ).rejects.toThrow(RECONNECT_TAB_CLOSED)
    expect(tabBar()).toEqual([])
    expect(sessionCount()).toBe(2) // local + the stale one; the refused connection's is disposed
  })

  it('an OPEN tab that lost its binding is still the tab its own reconnect reuses', async () => {
    const first = await connect(hostWs('work', [hostProject('work')]))
    const node = { id: 'terminal-1', kind: 'terminal', title: 'A', color: '#111', position: { x: 0, y: 0 } }
    store().replaceProject({ ...(store().getProject('work') as Project), nodes: [node] } as unknown as Project)
    drop(first)
    unbindProject('work') // e.g. an earlier reconnect that failed after rebinding it

    const second = await connect(hostWs('work', [hostProject('work')]), { projectId: 'work' })
    expect(second.projectIds).toEqual(['work'])
    expect(store().getProject('work')?.nodes.map((n) => n.id)).toEqual(['terminal-1'])
    expect(sessionForProject('work').id).toBe(second.sessionId)
  })
})

describe('a NEW pairing with a host whose tabs are still greyed here', () => {
  // The connection dropped, and instead of clicking Reconnect on a greyed tab the user did what
  // they did the first time: pasted the new code into Connect. It is the same host (its project
  // ids are the greyed tabs' ids), so the greyed tabs are what comes back — never a placeholder
  // beside two dead tabs.
  it('revives those tabs in place and follows what the host has open now', async () => {
    const first = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    const node = { id: 'terminal-1', kind: 'terminal', title: 'A', color: '#111', position: { x: 0, y: 0 } }
    store().replaceProject({ ...(store().getProject('work') as Project), nodes: [node] } as unknown as Project)
    drop(first)

    const second = await connect(hostWs('fresh', [hostProject('work'), hostProject('fresh')]))

    expect(second.projectIds).toEqual(['work', 'fresh'])
    expect(tabBar()).toEqual(['work', 'fresh']) // `other`, which the host closed, left with it
    expect(store().getProject('work')?.nodes.map((n) => n.id)).toEqual(['terminal-1'])
    expect(store().projects.some((p) => p.unavailable)).toBe(false)
    expect(projectIdsBoundToSession(second.sessionId)).toEqual(['work', 'fresh'])
    expect(sessionCount()).toBe(2) // local + the new session: the offline one was replaced
    // A first connect, so the screen goes to the project the host is looking at.
    expect(store().activeProjectId).toBe('fresh')
    expect(notice).not.toHaveBeenCalled()
  })

  it('keeps what the user had dismissed on that connection dismissed', async () => {
    const first = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    closeTab('other')
    drop(first)

    const second = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    expect(second.projectIds).toEqual(['work'])
    expect(tabBar()).toEqual(['work'])
  })

  it('never takes over the tab of a connection that is still LIVE', async () => {
    const first = await connect(hostWs('work', [hostProject('work')]))

    const second = await connect(hostWs('work', [hostProject('work')]))
    expect(sessionForProject('work').id).toBe(first.sessionId)
    expect(second.projectIds).not.toContain('work')
    expect(store().getProject(second.projectId)).toMatchObject({ name: LABEL, remote: true })
    expect(sessionCount()).toBe(3) // local + both connections
    expect(notice).toHaveBeenCalledWith(NOTHING_PLACED_NOTICE)
  })

  it("never takes over a HOSTED team's greyed tab: that team reconnects itself", async () => {
    const team = createSession('relay', { marker: 'relay' } as unknown as NodeTerminalApi, 'Acme')
    const [teamTab] = tabs.place({ hostId: 'H1', label: 'Acme' }, [hostProject('work', { remote: true })], [], {
      keepActive: false
    })
    bindProjectToSession(teamTab, team.id)
    takeSessionOffline(team.id)

    const seat = await connect(hostWs('work', [hostProject('work')]))
    expect(sessionForProject('work').id).toBe(team.id)
    expect(tabs.teamOf('work')).toBe('H1')
    expect(seat.projectIds).not.toContain('work')
    expect(sessionCount()).toBe(3) // local + the team's offline session + the seat's
  })
})

describe('a seat tab always carries the host\'s own project id', () => {
  it('closing the tab and pairing again in the same run reopens it under the SAME id, not a derived one', async () => {
    // Canvas sync is addressed by project id (`canvas.mutate(projectId, …)`) and the relay api
    // translates none: a tab under a derived id casts into a project the host does not know.
    const first = await connect(hostWs('work', [hostProject('work')]))
    closeTab('work') // the last tab: the connection ends, a closed relay copy stays in the store
    expect(sessionCount()).toBe(1)
    expect(store().getProject('work')?.closed).toBe(true)

    const second = await connect(hostWs('work', [hostProject('work')]))
    expect(second.projectIds).toEqual(['work'])
    expect(tabBar()).toEqual(['work'])
    expect(store().projects.map((p) => p.id)).toEqual(['work']) // the closed copy was replaced
    expect(second.sessionId).not.toBe(first.sessionId)
  })

  it('a host project whose id this desktop already uses for a LOCAL project gets no tab; the local one is untouched', async () => {
    store().hydrate({ version: 2, activeProjectId: 'work', projects: [hostProject('work', { name: 'My own' })] })

    const tab = await connect(hostWs('work', [hostProject('work'), hostProject('other')]))
    expect(tab.projectIds).toEqual(['other'])
    expect(tabBar()).toEqual(['work', 'other'])
    expect(store().getProject('work')).toMatchObject({ name: 'My own' })
    expect(store().getProject('work')?.remote).toBeFalsy()
    expect(sessionForProject('work').source).toBe('local')
    expect(savedIds()).toEqual(['work'])
  })

  it('when NONE of the host\'s open projects can be opened here, the placeholder is explained, not passed off as "nothing open"', async () => {
    store().hydrate({ version: 2, activeProjectId: 'work', projects: [hostProject('work', { name: 'My own' })] })

    const tab = await connect(hostWs('work', [hostProject('work')]))
    expect(store().getProject(tab.projectId)).toMatchObject({ name: LABEL, remote: true })
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith(NOTHING_PLACED_NOTICE)
  })
})

describe('relayTabPlacer / seatTeamId (the pieces)', () => {
  it('a first connect has its own team key; a reconnect keeps the key its tab was opened under', () => {
    expect(seatTeamId('conn-9', undefined)).toBe('seat:conn-9')
    expect(seatTeamId('conn-10', 'seat:conn-9')).toBe('seat:conn-9')
  })

  it('a first connect never refuses, even with no stale session to reuse', () => {
    const place = relayTabPlacer(tabs, { teamId: 'T', label: 'Acme', reconnect: false, keepActive: false })
    expect(place([hostProject('a', { remote: true })])).toEqual(['a'])
  })

  it('keepActive leaves the user on their own tab (a reconnect nobody asked for)', () => {
    const mine = store().addProject('Mine')
    store().setActive(mine.id)
    const place = relayTabPlacer(tabs, { teamId: 'T', label: 'Acme', reconnect: false, keepActive: true })
    place([hostProject('a', { remote: true })])
    expect(store().activeProjectId).toBe(mine.id)
  })

  it('a hosted reconnect (no reuse tab named) refuses when every tab of its stale session is closed', () => {
    const stale = createSession('relay', { marker: 'relay' } as unknown as NodeTerminalApi, 'Acme').id
    const place = relayTabPlacer(tabs, {
      teamId: 'T',
      label: 'Acme',
      staleSessionId: stale,
      reconnect: true,
      keepActive: false
    })
    expect(() => place([hostProject('a', { remote: true })])).toThrow(RECONNECT_TAB_CLOSED)
    expect(tabBar()).toEqual([])
  })
})
