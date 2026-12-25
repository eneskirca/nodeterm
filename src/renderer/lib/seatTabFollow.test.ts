import { describe, it, expect, beforeEach, vi } from 'vitest'
import { addRelayTab, useProjects } from '../state/projects'
import {
  boundSessionForProject,
  createSession,
  disposeSession,
  projectIdsBoundToSession,
  resetSessionsForTest,
  sessionForProject
} from '../session/session'
import { handleRelayDrop, openRelayTab, type RelayTab } from '../session/relay-tab'
import type { RelayApiHandle } from '../bridge/relay-api'
import { createTeamTabs, type TeamTabs } from './hostedTeamTabs'
import { teamTabStoreOps } from './hostedTeamTabStore'
import { seatMount } from './relayTabPlacer'
import { followSeatTabs, hostClosedTabNotice } from './seatTabFollow'
import type { NodeTerminalApi, Project, Workspace } from '@shared/types'

// A seat's tabs following the host's tab bar while the connection lives (issue #1507), against the
// REAL projects store, session registry and tab model. Only the relay api is a fake: a host whose
// workspace the test changes, and whose nudge the test sends.

const LABEL = 'Remote host'

const store = () => useProjects.getState()
/** What the tab bar renders: the open projects, in order. */
const tabBar = () => store().projects.filter((p) => !p.closed).map((p) => p.id)

function hostProject(id: string, extra: Partial<Project> = {}): Project {
  return { id, name: `Project ${id}`, color: '#888', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], ...extra } as Project
}

/** The host: what its workspace is right now, and the nudge it sends its seats when its tab bar
 *  changes. `load` answers with the workspace as it is when asked, like the real request. */
function fakeHost(activeProjectId: string, projects: Project[]) {
  const listeners = new Set<() => void>()
  const host = {
    ws: { version: 2, activeProjectId, projects } as Workspace,
    load: vi.fn(async (): Promise<Workspace> => host.ws),
    /** The host's tab bar is now `projects`; it tells its seats. */
    set(next: Project[]): void {
      host.ws = { ...host.ws, projects: next }
      host.nudge()
    },
    nudge(): void {
      for (const l of [...listeners]) l()
    },
    listening: () => listeners.size,
    handle(withSeat = true): RelayApiHandle {
      const api = {
        workspace: { load: () => host.load() },
        presence: {
          hello: vi.fn().mockResolvedValue({ clientId: 'x', peers: [] }),
          onSync: vi.fn(() => () => {}),
          onPeer: vi.fn(() => () => {})
        },
        onAgentStatus: vi.fn(() => () => {}),
        agentStatusSnapshot: vi.fn().mockResolvedValue([]),
        ...(withSeat
          ? {
              seat: {
                onTabsChanged: (l: () => void) => {
                  listeners.add(l)
                  return () => listeners.delete(l)
                }
              }
            }
          : {})
      } as unknown as NodeTerminalApi
      return { api, ready: () => Promise.resolve(), close: vi.fn() }
    }
  }
  return host
}
type Host = ReturnType<typeof fakeHost>

let tabs: TeamTabs
let notice = vi.fn<(text: string) => void>()
let connections = 0

/** Mount a seat connection the way Canvas's `mountRemoteMirror` does for a pairing offer, the
 *  follow included. */
async function connect(host: Host, opts: { reconnectProjectId?: string; withSeat?: boolean } = {}): Promise<RelayTab> {
  const connectionId = `conn-${++connections}`
  const handle = host.handle(opts.withSeat !== false)
  const reconnect = opts.reconnectProjectId
  const stale = reconnect ? boundSessionForProject(reconnect)?.id : undefined
  const seat = seatMount(tabs, { connectionId, label: LABEL, reconnectProjectId: reconnect, staleSessionId: stale })
  const tab = await openRelayTab(connectionId, LABEL, {
    relayClient: { onClosed: () => () => {} },
    buildApi: () => handle,
    addProject: reconnect ? () => ({ id: reconnect }) : (name) => addRelayTab(name),
    setActiveProject: (id) => store().setActive(id),
    notice,
    ...seat.deps
  })
  const replaced = seat.replacedSessions()
  if (reconnect || replaced.length > 0) {
    for (const id of replaced) disposeSession(id)
    for (const id of tab.projectIds) store().setProjectUnavailable(id, false)
  }
  followSeatTabs(tabs, { projectId: tab.projectId, sessionId: tab.sessionId, label: LABEL, api: handle.api, notice })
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

/** Let every nudge sent so far be answered (a load, then the tab change). */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  resetSessionsForTest()
  createSession('local', { marker: 'local' } as unknown as NodeTerminalApi, 'This Mac')
  store().hydrate({ version: 2, activeProjectId: '', projects: [] })
  const model: TeamTabs = createTeamTabs(teamTabStoreOps((id) => model.teamOf(id)))
  tabs = model
  notice = vi.fn<(text: string) => void>()
  connections = 0
})

describe('a seat follows the host’s tab bar while it is connected (#1507)', () => {
  it('the host opens a project: a tab appears, served by the same connection, and the screen stays put', async () => {
    const host = fakeHost('work', [hostProject('work')])
    const tab = await connect(host)
    expect(tabBar()).toEqual(['work'])

    const ssh = { server: { user: 'dev', host: 'box.example' }, remoteCwd: '/srv/app' }
    host.set([hostProject('work'), hostProject('fresh', { nodes: [{ id: 'n1' }] as never, ssh: ssh as never })])
    await settle()

    expect(tabBar()).toEqual(['work', 'fresh'])
    expect(store().activeProjectId).toBe('work')
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['work', 'fresh'])
    expect(sessionForProject('fresh').id).toBe(tab.sessionId)
    // It arrives as the host has it, and as a relay tab: never saved on this machine.
    expect(store().getProject('fresh')).toMatchObject({ name: 'Project fresh', remote: true })
    expect(store().getProject('fresh')!.nodes).toHaveLength(1)
    // Sanitized exactly as a connect's tabs are: the host's dial-capable ssh connection never lands
    // in this machine's store, only the strings that label it.
    expect(store().getProject('fresh')!.ssh).toBeUndefined()
    expect(store().getProject('fresh')!.relaySsh).toEqual({ user: 'dev', host: 'box.example', remoteCwd: '/srv/app' })
    expect(notice).not.toHaveBeenCalled()
  })

  it('the host reopens one of its closed projects: that is a tab too', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('old', { closed: true })])
    await connect(host)
    expect(tabBar()).toEqual(['work'])

    host.set([hostProject('work'), hostProject('old')])
    await settle()

    expect(tabBar()).toEqual(['work', 'old'])
    expect(store().getProject('old')!.closed).toBeFalsy()
  })

  it('the host closes a project in the background: its tab goes, quietly', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    const tab = await connect(host)
    expect(store().activeProjectId).toBe('work')

    host.set([hostProject('work'), hostProject('other', { closed: true })])
    await settle()

    expect(tabBar()).toEqual(['work'])
    expect(store().getProject('other')).toBeUndefined()
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['work'])
    expect(store().activeProjectId).toBe('work')
    expect(notice).not.toHaveBeenCalled()
  })

  it('the host closes the project on screen: the user lands on another of its tabs and is told why', async () => {
    const mine = store().addProject('Mine')
    const host = fakeHost('other', [hostProject('work'), hostProject('other')])
    await connect(host)
    expect(store().activeProjectId).toBe('other')

    host.set([hostProject('work'), hostProject('other', { closed: true })])
    await settle()

    expect(tabBar()).toEqual([mine.id, 'work'])
    expect(store().activeProjectId).toBe('work')
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith(hostClosedTabNotice('Project other'))
  })

  it('the host deletes a project: same as closing it', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    await connect(host)

    host.set([hostProject('work')])
    await settle()

    expect(tabBar()).toEqual(['work'])
  })

  it('the host closes everything: one placeholder keeps the connection, and the next project it opens replaces it', async () => {
    const host = fakeHost('work', [hostProject('work')])
    const tab = await connect(host)

    host.set([hostProject('work', { closed: true })])
    await settle()

    // Still one tab, still this connection's: the seat stays visible and closable.
    expect(tabBar()).toHaveLength(1)
    const placeholder = tabBar()[0]
    expect(placeholder).not.toBe('work')
    expect(store().getProject(placeholder)).toMatchObject({ name: LABEL, remote: true })
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual([placeholder])

    host.set([hostProject('work', { closed: true }), hostProject('fresh')])
    await settle()

    expect(tabBar()).toEqual(['fresh'])
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['fresh'])
    // The user was on the placeholder when it was replaced: they are moved onto the real tab, and
    // the placeholder is not announced as a project the host closed (only `work` was).
    expect(store().activeProjectId).toBe('fresh')
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith(hostClosedTabNotice('Project work'))
  })

  it('a tab the user closed by hand stays closed while the host keeps that project open', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    await connect(host)
    closeTab('other')
    expect(tabBar()).toEqual(['work'])

    // The host's tab bar changes for another reason: the dismissed tab is not brought back.
    host.set([hostProject('work'), hostProject('other'), hostProject('fresh')])
    await settle()
    expect(tabBar()).toEqual(['work', 'fresh'])

    // Once the host itself closes and reopens it, it is a newly opened project like any other.
    host.set([hostProject('work'), hostProject('fresh')])
    await settle()
    host.set([hostProject('work'), hostProject('fresh'), hostProject('other')])
    await settle()
    expect(tabBar().sort()).toEqual(['fresh', 'other', 'work'])
  })

  it('never opens a tab under another id: a project whose id this machine already uses gets none', async () => {
    const host = fakeHost('work', [hostProject('work')])
    await connect(host)
    // One of the user's own projects, closed, under an id the host then opens a project with.
    store().adoptProject(hostProject('clash', { name: 'My own' }))
    store().closeProject('clash')

    host.set([hostProject('work'), hostProject('clash')])
    await settle()

    expect(tabBar()).toEqual(['work'])
    expect(store().getProject('clash')).toMatchObject({ name: 'My own', closed: true })
    expect(store().getProject('clash')!.remote).toBeFalsy()
  })
})

describe('a seat’s follow — many nudges, slow loads, failed loads', () => {
  it('nudges that pile up during one load cost one more, and the tabs end at the host’s latest state', async () => {
    const host = fakeHost('work', [hostProject('work')])
    await connect(host)
    host.load.mockClear()
    // The first load after this point hangs until the test lets it go.
    let release!: (ws: Workspace) => void
    host.load.mockImplementationOnce(() => new Promise<Workspace>((r) => (release = r)))

    const first = [hostProject('work'), hostProject('a')]
    host.set(first) // load 1 starts, and hangs
    await settle()
    host.set([hostProject('work'), hostProject('a'), hostProject('b')])
    host.set([hostProject('work'), hostProject('b')])
    host.set([hostProject('work'), hostProject('b'), hostProject('c')])
    await settle()
    expect(host.load).toHaveBeenCalledTimes(1)

    release({ version: 2, activeProjectId: 'work', projects: first })
    await settle()

    // Three nudges while it hung: ONE more load, which reads the host as it is now.
    expect(host.load).toHaveBeenCalledTimes(2)
    expect(tabBar()).toEqual(['work', 'b', 'c'])
  })

  it('a load that fails changes nothing, and the next nudge is still answered', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    await connect(host)
    host.load.mockRejectedValueOnce(new Error('relay hiccup'))

    host.set([hostProject('work')])
    await settle()
    expect(tabBar()).toEqual(['work', 'other'])
    expect(notice).not.toHaveBeenCalled()

    host.nudge()
    await settle()
    expect(tabBar()).toEqual(['work'])
  })

  it('a load that fails while another nudge is waiting does not cost that nudge its answer', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    await connect(host)
    let fail!: (err: Error) => void
    host.load.mockImplementationOnce(() => new Promise<Workspace>((_, reject) => (fail = reject)))

    host.set([hostProject('work'), hostProject('other'), hostProject('a')]) // this load hangs
    await settle()
    host.set([hostProject('work')]) // asked for while it hangs
    fail(new Error('relay hiccup'))
    await settle()

    expect(tabBar()).toEqual(['work'])
  })

  it('an answer that is not a workspace changes nothing: it is never read as "the host closed everything"', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    await connect(host)

    for (const answer of [null, {}, { projects: 'nope' }, { projects: { 0: hostProject('work') } }]) {
      host.load.mockResolvedValueOnce(answer as unknown as Workspace)
      host.nudge()
      await settle()
      expect(tabBar()).toEqual(['work', 'other'])
    }
    expect(notice).not.toHaveBeenCalled()
  })
})

describe('a seat’s follow ends with its connection', () => {
  it('a drop greys every tab, the followed ones too; a late nudge changes nothing; one code brings them all back', async () => {
    const host = fakeHost('work', [hostProject('work')])
    const tab = await connect(host)
    host.set([hostProject('work'), hostProject('fresh')])
    await settle()
    expect(tabBar()).toEqual(['work', 'fresh'])
    expect(host.listening()).toBe(1)

    drop(tab)
    expect(store().getProject('work')!.unavailable).toBe(true)
    expect(store().getProject('fresh')!.unavailable).toBe(true)
    // The dead connection's subscription is released, and whatever still reaches it does nothing.
    expect(host.listening()).toBe(0)
    host.load.mockClear()
    host.set([hostProject('fresh')])
    await settle()
    expect(host.load).not.toHaveBeenCalled()
    expect(tabBar()).toEqual(['work', 'fresh'])

    // The user clicks the greyed tab the follow opened and pairs again: the host closed `work`
    // meanwhile, so it goes, and `fresh` is live again on the new connection — which follows too.
    const again = await connect(host, { reconnectProjectId: 'fresh' })
    expect(tabBar()).toEqual(['fresh'])
    expect(store().getProject('fresh')!.unavailable).toBeFalsy()
    expect(sessionForProject('fresh').id).toBe(again.sessionId)
    expect(host.listening()).toBe(1)

    host.set([hostProject('fresh'), hostProject('later')])
    await settle()
    expect(tabBar()).toEqual(['fresh', 'later'])
    expect(sessionForProject('later').id).toBe(again.sessionId)
  })

  it('a load still in flight when the connection drops changes nothing when it lands', async () => {
    const host = fakeHost('work', [hostProject('work'), hostProject('other')])
    const tab = await connect(host)
    let release!: (ws: Workspace) => void
    host.load.mockImplementationOnce(() => new Promise<Workspace>((r) => (release = r)))
    host.set([hostProject('work')]) // the load hangs
    await settle()

    drop(tab)
    release({ version: 2, activeProjectId: 'work', projects: [hostProject('work')] })
    await settle()

    // Both tabs stand, greyed, for the reconnect to sort out.
    expect(tabBar()).toEqual(['work', 'other'])
    expect(notice).not.toHaveBeenCalled()
  })

  it('closing the connection’s last tab by hand ends the follow', async () => {
    const host = fakeHost('work', [hostProject('work')])
    await connect(host)
    closeTab('work')
    expect(host.listening()).toBe(0)

    host.set([hostProject('work'), hostProject('fresh')])
    await settle()
    expect(tabBar()).toEqual([])
  })

  it('a host that never says anything (an older build) is followed by nothing, without error', async () => {
    const host = fakeHost('work', [hostProject('work')])
    await connect(host, { withSeat: false })
    expect(host.listening()).toBe(0)
    expect(tabBar()).toEqual(['work'])
  })

  it('a session that is already gone holds no subscription', async () => {
    const host = fakeHost('work', [hostProject('work')])
    const tab = await connect(host)
    expect(host.listening()).toBe(1)
    const handle = host.handle()
    disposeSession(tab.sessionId)
    expect(host.listening()).toBe(0)
    // Following a tab whose session was disposed before the follow could be held: nothing lingers.
    followSeatTabs(tabs, { projectId: 'work', sessionId: tab.sessionId, label: LABEL, api: handle.api, notice })
    expect(host.listening()).toBe(0)
  })
})
