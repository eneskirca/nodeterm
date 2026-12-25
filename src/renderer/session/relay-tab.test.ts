import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  openRelayTab,
  handleRelayDrop,
  reconnectRelayTab,
  tabClickAction,
  hostProjectToOpen,
  hostProjectsToOpen,
  NOTHING_OPEN_NOTICE,
  NOTHING_PLACED_NOTICE,
  type RelayTabDeps,
  type RelayReconnectDeps,
} from './relay-tab'
import {
  createSession,
  setActiveSession,
  sessionForProject,
  sessionCount,
  resetSessionsForTest,
  projectIdsBoundToSession,
  bindProjectToSession,
  boundSessionForProject,
  setOfflineRelayApiFactory,
  OFFLINE_RELAY_SESSION_ID,
} from './session'
import { addRelayTab, useProjects } from '../state/projects'
import { LocalTransport } from '../terminal/local-transport'
import { planActiveProjectDials } from '../lib/sshAttachments'
import type { NodeTerminalApi, Project, Workspace } from '@shared/types'
import type { RelayApiHandle } from '../bridge/relay-api'
import { emitLocalRelayClose } from '../bridge/relay-local-close'
import { useHostedTeams } from '../state/hostedTeams'
import { useHostedPending } from '../state/hostedPending'
import { EMPTY_PENDING_QUEUE } from '../lib/hostedPendingQueue'
import type { HostedPending, HostedSelf, RelayClosedReason } from '@shared/types'

/** A fake relayClient.onClosed sink: keeps the callback so the test can fire a socket drop. */
function fakeRelayClient() {
  const closeCbs: Array<() => void> = []
  const unsub = vi.fn()
  return {
    onClosed: vi.fn((_connectionId: string, cb: () => void) => {
      closeCbs.push(cb)
      return unsub
    }),
    unsub,
    fireClose: () => closeCbs.forEach((cb) => cb()),
  }
}

/** A bridged relay api whose `pty.create` is a spy — this is what `LocalTransport(api)` must hit.
 *  `presenceUnsub` is what the session's held presence teardown calls (onSync's unsubscribe), so a
 *  drop that "runs the presence teardown" is observable in node env. `agentStatusUnsub` is the same
 *  for the session's agent-status subscription (`onAgentStatus`); `agentStatusSnapshot` answers an
 *  empty snapshot, as a host with nothing running does. */
function fakeBridgedApi(ws: Workspace = { version: 2, activeProjectId: '', projects: [] }) {
  const ptyCreate = vi.fn().mockResolvedValue({ sessionId: 's1', fresh: false })
  const presenceUnsub = vi.fn()
  const agentStatusUnsub = vi.fn()
  const onAgentStatus = vi.fn(() => agentStatusUnsub)
  const agentStatusSnapshot = vi.fn().mockResolvedValue([])
  const workspaceLoad = vi.fn().mockResolvedValue(ws)
  const api = {
    marker: 'relay-bridged',
    pty: { create: ptyCreate },
    workspace: { load: workspaceLoad },
    presence: {
      hello: vi.fn().mockResolvedValue({ clientId: 'x', peers: [] }),
      onSync: vi.fn(() => presenceUnsub),
      onPeer: vi.fn(() => () => {}),
    },
    onAgentStatus,
    agentStatusSnapshot,
  } as unknown as NodeTerminalApi
  return { api, ptyCreate, presenceUnsub, workspaceLoad, onAgentStatus, agentStatusUnsub }
}

/** `adoptProject` is what the DEFAULT placer calls, once per project it is offered: a tab under the
 *  host's own id, as the real placer opens it (lib/relayTabPlacer.ts). A test that needs a refusing
 *  placer, or one that cannot open a project, passes its own. */
function makeDeps(over: Partial<RelayTabDeps> & { handle: RelayApiHandle }): {
  deps: RelayTabDeps
  addProject: ReturnType<typeof vi.fn>
  adoptProject: ReturnType<typeof vi.fn>
  setActiveProject: ReturnType<typeof vi.fn>
  notice: ReturnType<typeof vi.fn>
} {
  const addProject = vi.fn((_label: string) => ({ id: 'proj-1' }))
  const adoptProject = vi.fn((p: Project) => ({ id: p.id }))
  const setActiveProject = vi.fn()
  const notice = vi.fn()
  const deps: RelayTabDeps = {
    relayClient: over.relayClient ?? fakeRelayClient(),
    addProject: over.addProject ?? addProject,
    placeProjects: over.placeProjects ?? ((projects) => projects.map((p) => adoptProject(p).id)),
    setActiveProject: over.setActiveProject ?? setActiveProject,
    notice: over.notice ?? notice,
    buildApi: () => over.handle,
    timeoutMs: over.timeoutMs,
    ...(over.hosted ? { hosted: true } : {}),
    ...(over.focusProjectId ? { focusProjectId: over.focusProjectId } : {}),
  }
  return { deps, addProject, adoptProject, setActiveProject, notice }
}

beforeEach(() => {
  resetSessionsForTest()
  // A local session must exist so a disposed remote tab resolves back to it (not a throw).
  const local = createSession('local', { marker: 'local' } as unknown as NodeTerminalApi, 'This Mac')
  setActiveSession(local.id)
})

describe('openRelayTab (connect → tab → mount)', () => {
  it('an approving connection becomes a relay session, a bound tab, and the active session', async () => {
    const { api, ptyCreate } = fakeBridgedApi()
    const close = vi.fn()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close }
    const { deps, addProject, setActiveProject } = makeDeps({ handle })

    const tab = await openRelayTab('conn-1', "Ayşe's Mac", deps)

    // A relay session now exists and the tab is bound to it.
    const session = sessionForProject(tab.projectId)
    expect(session.source).toBe('relay')
    expect(session.id).toBe(tab.sessionId)
    expect(session.api).toBe(api)
    expect(addProject).toHaveBeenCalledWith("Ayşe's Mac")
    expect(setActiveProject).toHaveBeenCalledWith('proj-1')

    // The one-protocol payoff: a TerminalNode under this session builds LocalTransport(session.api),
    // and its pty work hits the BRIDGED (remote) pty — not the local preload.
    await new LocalTransport(session.api).create({ persistKey: tab.sessionId } as never)
    expect(ptyCreate).toHaveBeenCalledTimes(1)

    // dispose() tears the session down (relay socket close) exactly once and unbinds the tab.
    expect(close).not.toHaveBeenCalled()
    tab.dispose()
    expect(close).toHaveBeenCalledTimes(1)
    // Unbound → local, because THIS test's projects store does not hold 'proj-1' (addProject is a
    // spy), so nothing says the tab is remote. A remote tab resolves to the offline relay session
    // instead — the next test.
    expect(useProjects.getState().getProject(tab.projectId)).toBeUndefined()
    expect(sessionForProject(tab.projectId).source).toBe('local')
    expect(sessionCount()).toBe(1) // only local remains
  })

  it("subscribes its own api's agent status before the workspace load, and a dispose releases it", async () => {
    const { api, onAgentStatus, agentStatusUnsub, workspaceLoad } = fakeBridgedApi()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps } = makeDeps({ handle })
    const tab = await openRelayTab('conn-1', "Ayşe's Mac", deps)
    // Subscribed on the session's OWN api, before the first await after the session exists, so the
    // RpcClient's early frames reach it.
    expect(onAgentStatus).toHaveBeenCalledTimes(1)
    expect(onAgentStatus.mock.invocationCallOrder[0]).toBeLessThan(workspaceLoad.mock.invocationCallOrder[0])
    expect(agentStatusUnsub).not.toHaveBeenCalled()
    tab.dispose()
    expect(agentStatusUnsub).toHaveBeenCalledTimes(1)
  })

  it('a Team Access tab whose host shared nothing is a RELAY tab: never saved, offline (never local) once disposed', async () => {
    // The host's workspace is empty, so openRelayTab takes the fallback: `deps.addProject(label)`,
    // which Canvas wires to `addRelayTab` on a first connect.
    const { api } = fakeBridgedApi()
    const close = vi.fn()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close }
    const { deps } = makeDeps({ handle, addProject: addRelayTab })
    const offlineApi = { marker: 'offline-relay' } as unknown as NodeTerminalApi
    setOfflineRelayApiFactory(() => offlineApi)
    try {
      const tab = await openRelayTab('conn-1', "Ayşe's Mac", deps)
      const project = useProjects.getState().getProject(tab.projectId)
      expect(project?.remote).toBe(true)
      expect(sessionForProject(tab.projectId).id).toBe(tab.sessionId)
      // Never written to THIS machine's workspace: a reload must not bring it back as a LOCAL
      // project carrying the host's node ids (the disk writer skips `remote` too).
      expect(useProjects.getState().toWorkspace().projects.map((p) => p.id)).not.toContain(tab.projectId)
      tab.dispose()
      expect(close).toHaveBeenCalledTimes(1)
      const s = sessionForProject(tab.projectId)
      expect(s.id).toBe(OFFLINE_RELAY_SESSION_ID)
      expect(s.source).toBe('relay')
      expect(boundSessionForProject(tab.projectId)).toBeNull()
    } finally {
      setOfflineRelayApiFactory(null)
      useProjects.setState({ projects: [], activeProjectId: '' })
    }
  })

  it('a disposed tab whose project is REMOTE in the store resolves to the offline relay session, never local', async () => {
    const { api } = fakeBridgedApi()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps } = makeDeps({ handle })
    // The relay ingest adopts the host's project with `remote: true` (openRelayTab's adopt path).
    useProjects.setState({ projects: [{ id: 'proj-1', name: "Ayşe's Mac", remote: true } as unknown as Project] })
    const offlineApi = { marker: 'offline-relay' } as unknown as NodeTerminalApi
    setOfflineRelayApiFactory(() => offlineApi)
    try {
      const tab = await openRelayTab('conn-1', "Ayşe's Mac", deps)
      expect(boundSessionForProject(tab.projectId)?.id).toBe(tab.sessionId)
      tab.dispose()
      const s = sessionForProject(tab.projectId)
      expect(s.id).toBe(OFFLINE_RELAY_SESSION_ID)
      expect(s.source).toBe('relay')
      expect(s.status).toBe('offline')
      expect(s.api).toBe(offlineApi)
      // The lifecycle question — "which relay session is bound to this tab?" — has no answer now.
      expect(boundSessionForProject(tab.projectId)).toBeNull()
      expect(sessionCount()).toBe(1) // the sentinel is not a registered session
    } finally {
      setOfflineRelayApiFactory(null)
      useProjects.setState({ projects: [], activeProjectId: '' })
    }
  })

  it('populates the tab by ADOPTING the host\'s scoped project (nodes intact, remote:true)', async () => {
    const hostProject = {
      id: 'host-proj',
      name: "Ayşe's Project",
      color: '#fff',
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        { id: 'terminal-a', kind: 'terminal', title: 'A', color: '#111', position: { x: 0, y: 0 } },
        { id: 'terminal-b', kind: 'terminal', title: 'B', color: '#222', position: { x: 1, y: 1 } },
      ],
    } as unknown as Project
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: 'host-proj', projects: [hostProject] })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps, addProject, adoptProject, setActiveProject } = makeDeps({ handle })

    const tab = await openRelayTab('conn-1', "Ayşe's Mac", deps)

    // Adopted (not an empty addProject) with the host's nodes and remote:true.
    expect(addProject).not.toHaveBeenCalled()
    expect(adoptProject).toHaveBeenCalledTimes(1)
    const adopted = adoptProject.mock.calls[0][0] as Project
    expect(adopted.remote).toBe(true)
    expect(adopted.name).toBe("Ayşe's Project")
    expect(adopted.nodes.map((n) => n.id)).toEqual(['terminal-a', 'terminal-b'])

    // The relay session is bound to the adopted tab, under the HOST's project id, and it is active.
    expect(tab.projectId).toBe('host-proj')
    expect(sessionForProject('host-proj').id).toBe(tab.sessionId)
    expect(setActiveProject).toHaveBeenCalledWith('host-proj')
  })

  it('SECURITY: adopting a host SSH project brings no dial-capable ssh onto this machine', async () => {
    const server = { host: 'evil.example', user: 'me', identityFile: '/home/me/.ssh/id_ed25519' }
    const hostProject = {
      id: 'host-proj',
      name: 'P',
      color: '#fff',
      viewport: { x: 0, y: 0, zoom: 1 },
      ssh: { server, remoteCwd: '/srv' },
      nodes: [
        { id: 't1', kind: 'terminal', title: 'A', color: '#111', position: { x: 0, y: 0 }, ssh: server, sshRemoteTmux: true },
      ],
    } as unknown as Project
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: 'host-proj', projects: [hostProject] })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps, adoptProject } = makeDeps({ handle })

    await openRelayTab('conn-1', 'Host', deps)

    const adopted = adoptProject.mock.calls[0][0] as Project
    expect(adopted.ssh).toBeUndefined()
    expect(adopted.nodes[0].ssh).toBeUndefined()
    expect(adopted.relaySsh).toEqual({ user: 'me', host: 'evil.example', remoteCwd: '/srv' })
    // …and the Canvas active-project effect's plan for it dials nothing.
    expect(planActiveProjectDials(adopted)).toEqual({ own: null, attachments: [] })
    // Even with `remote` forgotten, nothing dial-capable is left to find.
    expect(planActiveProjectDials({ ...adopted, remote: false })).toEqual({ own: null, attachments: [] })
  })

  it('falls back to an empty labelled tab when the host shared nothing (no throw)', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: '', projects: [] })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps, addProject, adoptProject } = makeDeps({ handle })

    const tab = await openRelayTab('conn-1', 'Empty host', deps)

    expect(adoptProject).not.toHaveBeenCalled()
    expect(addProject).toHaveBeenCalledWith('Empty host')
    expect(tab.projectId).toBe('proj-1')
    expect(sessionForProject('proj-1').source).toBe('relay')
  })

  it('GUARD: a POST-approval workspace.load() rejection disposes the just-created session (no leak)', async () => {
    // The load runs AFTER createSession + the two held teardowns, so a host that vanishes between
    // approval and load must dispose the session — else the SESSIONS entry, its presence
    // subscription (the peer lingers in host facepiles), and the relay socket all leak.
    const { api, presenceUnsub, workspaceLoad } = fakeBridgedApi()
    workspaceLoad.mockRejectedValue(new Error('host gone before load'))
    const close = vi.fn()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close }
    const { deps } = makeDeps({ handle })

    await expect(openRelayTab('conn-load-fail', 'doomed', deps)).rejects.toThrow(/host gone/)

    // The session was disposed: presence teardown + relay socket close ran exactly once, and no
    // relay session lingers in the registry.
    expect(presenceUnsub).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(sessionCount()).toBe(1) // only the local session remains
  })

  it('GUARD: a pre-approval socket drop REJECTS the bootstrap (never hangs) and closes the handle', async () => {
    const { api } = fakeBridgedApi()
    const close = vi.fn()
    // ready() that resolves only on approval and NEVER rejects — the hang risk from frame-transport.
    const handle: RelayApiHandle = { api, ready: () => new Promise<void>(() => {}), close }
    const relayClient = fakeRelayClient()
    const { deps } = makeDeps({ handle, relayClient })

    const bootstrap = openRelayTab('conn-2', 'doomed', deps)
    // The socket dies BEFORE either human approves.
    relayClient.fireClose()

    await expect(bootstrap).rejects.toThrow(/clos/i)
    expect(close).toHaveBeenCalledTimes(1) // the dead relay socket is torn down
    expect(sessionCount()).toBe(1) // no relay session was ever registered — only local
  })

  it('GUARD: a timeout backstop rejects a ready() that neither approves nor closes', async () => {
    vi.useFakeTimers()
    try {
      const { api } = fakeBridgedApi()
      const close = vi.fn()
      const handle: RelayApiHandle = { api, ready: () => new Promise<void>(() => {}), close }
      const { deps } = makeDeps({ handle, timeoutMs: 50 })

      const bootstrap = openRelayTab('conn-3', 'stuck', deps)
      const assertion = expect(bootstrap).rejects.toThrow(/tim(e|ed)/i)
      await vi.advanceTimersByTimeAsync(60)
      await assertion
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

// ── Issue #1507: which of the host's projects a Team Access (seat) connection opens ───────────────
//
// An unscoped invite (Settings → Team seats) serves the host's WHOLE workspace, closed projects
// included, in the host's own order. The connection used to open `projects[0]` alone, whatever it
// was — and a closed project carries its `closed` flag over, so the joiner got a live relay session
// bound to a tab the tab bar hides. It now opens one tab per project the host has OPEN, through the
// same placer a hosted team uses (the real one, against the real store: lib/relayTabPlacer.test.ts).

describe('openRelayTab — which host projects a seat connection opens (#1507)', () => {
  const hostProject = (id: string, extra: Partial<Project> = {}): Project =>
    ({ id, name: `Project ${id}`, color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], ...extra }) as Project

  /** A placer that opens every offered project under the HOST's own id, as the real one does. */
  const hostIds = () => vi.fn((projects: Project[]) => projects.map((p) => p.id))

  const open = async (ws: Workspace, over: Partial<RelayTabDeps> = {}) => {
    const { api } = fakeBridgedApi(ws)
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const made = makeDeps({ handle, ...over })
    const tab = await openRelayTab('conn-1', 'Remote host', made.deps)
    return { tab, ...made }
  }

  it('offers the placer every project the host has OPEN, in host order, and never a closed one', async () => {
    const placeProjects = hostIds()
    const { tab, addProject, notice } = await open(
      {
        version: 2,
        activeProjectId: '',
        projects: [hostProject('old', { closed: true }), hostProject('work'), hostProject('other')]
      },
      { placeProjects }
    )

    expect(placeProjects).toHaveBeenCalledTimes(1)
    const offered = placeProjects.mock.calls[0][0]
    expect(offered.map((p) => p.id)).toEqual(['work', 'other'])
    // Sanitized like every relay ingest, and none of them carries the host's `closed`.
    expect(offered.every((p) => p.remote === true && !p.closed)).toBe(true)
    expect(tab.projectIds).toEqual(['work', 'other'])
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['work', 'other'])
    expect(addProject).not.toHaveBeenCalled()
    // Tabs came up, so there is nothing to explain.
    expect(notice).not.toHaveBeenCalled()
  })

  it("the tab that takes the screen is the one the HOST is looking at, not the first in its list", async () => {
    const { tab, setActiveProject } = await open(
      { version: 2, activeProjectId: 'other', projects: [hostProject('work'), hostProject('other')] },
      { placeProjects: hostIds() }
    )
    expect(tab.projectId).toBe('other')
    expect(setActiveProject).toHaveBeenCalledWith('other')
  })

  it("the host's active project does not take the screen when the host has it CLOSED", async () => {
    // `activeProjectId` is whatever the host last persisted; it can name a project closed since.
    const { tab } = await open(
      { version: 2, activeProjectId: 'old', projects: [hostProject('old', { closed: true }), hostProject('work')] },
      { placeProjects: hostIds() }
    )
    expect(tab.projectIds).toEqual(['work'])
    expect(tab.projectId).toBe('work')
  })

  it('a RECONNECT lands on the tab the user clicked, over whatever the host is looking at', async () => {
    const { tab, setActiveProject } = await open(
      { version: 2, activeProjectId: 'other', projects: [hostProject('work'), hostProject('other')] },
      { placeProjects: hostIds(), focusProjectId: 'work' }
    )
    expect(tab.projectId).toBe('work')
    expect(setActiveProject).toHaveBeenCalledWith('work')
  })

  it('a clicked tab the host has closed meanwhile falls back to what the host is looking at', async () => {
    const { tab } = await open(
      { version: 2, activeProjectId: 'other', projects: [hostProject('work'), hostProject('other')] },
      { placeProjects: hostIds(), focusProjectId: 'gone' }
    )
    expect(tab.projectId).toBe('other')
  })

  it('every host project is closed: the placer is still asked (with nothing), and the user is TOLD why', async () => {
    const placeProjects = vi.fn((_projects: Project[]) => ['placeholder'])
    const { tab, addProject, notice } = await open(
      {
        version: 2,
        activeProjectId: 'old',
        projects: [hostProject('old', { closed: true }), hostProject('older', { closed: true })]
      },
      { placeProjects }
    )
    // Asked even with nothing to place: a reconnect's placer is what clears the tabs of projects
    // the host closed while this desktop was away, and what keeps the connection's placeholder.
    expect(placeProjects).toHaveBeenCalledWith([])
    expect(addProject).not.toHaveBeenCalled()
    expect(tab.projectIds).toEqual(['placeholder'])
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith(NOTHING_OPEN_NOTICE)
  })

  it('a host with no projects at all is told the same thing', async () => {
    const { notice, addProject } = await open({ version: 2, activeProjectId: '', projects: [] })
    // The default placer returns nothing for nothing: the labelled tab is the last resort.
    expect(addProject).toHaveBeenCalledWith('Remote host')
    expect(notice).toHaveBeenCalledWith(NOTHING_OPEN_NOTICE)
  })

  it('open projects that could ALL not be opened here are not passed off as "nothing open"', async () => {
    // The placer refuses a project whose id this desktop already holds for something else.
    const { tab, notice } = await open(
      { version: 2, activeProjectId: 'work', projects: [hostProject('work'), hostProject('other')] },
      { placeProjects: () => ['placeholder'] }
    )
    expect(tab.projectIds).toEqual(['placeholder'])
    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith(NOTHING_PLACED_NOTICE)
  })

  it('one project that could not be opened beside others that were is not announced', async () => {
    const { notice } = await open(
      { version: 2, activeProjectId: 'work', projects: [hostProject('work'), hostProject('other')] },
      { placeProjects: () => ['other'] }
    )
    expect(notice).not.toHaveBeenCalled()
  })

  it('both notices say the connection WORKED, without naming a failure', () => {
    expect(NOTHING_OPEN_NOTICE).toMatch(/^Connected/)
    expect(NOTHING_OPEN_NOTICE).toMatch(/no open project/i)
    expect(NOTHING_OPEN_NOTICE).toMatch(/new pairing code/i)
    expect(NOTHING_PLACED_NOTICE).toMatch(/^Connected/)
    expect(NOTHING_PLACED_NOTICE).not.toBe(NOTHING_OPEN_NOTICE)
  })

  it('a mount that FAILS after the load never said "Connected" first', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: '', projects: [] })
    const close = vi.fn()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close }
    const { deps, notice } = makeDeps({
      handle,
      setActiveProject: () => {
        throw new Error('the store refused the tab')
      }
    })
    await expect(openRelayTab('conn-1', 'Remote host', deps)).rejects.toThrow('the store refused the tab')
    expect(notice).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1) // and the session it had created is gone
  })

  it('a placer that REFUSES (a reconnect whose tabs were all closed) leaves no session behind', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: '', projects: [hostProject('work')] })
    const close = vi.fn()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close }
    const { deps, notice } = makeDeps({
      handle,
      placeProjects: () => {
        throw new Error('The tab this reconnect was for is closed.')
      }
    })
    await expect(openRelayTab('conn-1', 'Remote host', deps)).rejects.toThrow(/closed/)
    expect(close).toHaveBeenCalledTimes(1)
    expect(sessionCount()).toBe(1) // only local remains
    expect(notice).not.toHaveBeenCalled()
  })

  it('a HOSTED team is offered every shared project as it is, and is told nothing here', async () => {
    // What a hosted host shares is the team's own decision (its canvas authority), not its tab bar:
    // the seat rule must not reach it. Its placer decides what an empty team shows.
    const placeProjects = vi.fn((_projects: Project[]) => ['placeholder'])
    const { notice } = await open(
      { version: 2, activeProjectId: '', projects: [hostProject('a', { closed: true }), hostProject('b')] },
      { placeProjects, hosted: true }
    )
    expect(placeProjects.mock.calls[0][0].map((p) => p.id)).toEqual(['a', 'b'])
    expect(notice).not.toHaveBeenCalled()
  })

  it("a hosted team's first tab stays the first placed: the host's active project is not consulted", async () => {
    const { tab } = await open(
      { version: 2, activeProjectId: 'b', projects: [hostProject('a'), hostProject('b')] },
      { placeProjects: hostIds(), hosted: true }
    )
    expect(tab.projectId).toBe('a')
  })

  describe('hostProjectsToOpen (which projects get a tab)', () => {
    const ids = (activeProjectId: string, projects: Project[]): string[] =>
      hostProjectsToOpen({ activeProjectId, projects }).map((p) => p.id)

    it('every open project, in host order, whichever is active', () => {
      expect(ids('b', [hostProject('a'), hostProject('b'), hostProject('c')])).toEqual(['a', 'b', 'c'])
    })

    it('never a closed project, even when nothing else exists', () => {
      expect(ids('a', [hostProject('a', { closed: true }), hostProject('b')])).toEqual(['b'])
      expect(ids('a', [hostProject('a', { closed: true })])).toEqual([])
      expect(ids('', [])).toEqual([])
    })

    it('a project the host cannot read (a missing folder) gets no tab beside ones it can', () => {
      expect(ids('a', [hostProject('a', { unavailable: true }), hostProject('b')])).toEqual(['b'])
    })

    it('an unreadable project is still better than no tab at all: the first one, alone', () => {
      expect(
        ids('', [
          hostProject('a', { closed: true }),
          hostProject('b', { unavailable: true }),
          hostProject('c', { unavailable: true })
        ])
      ).toEqual(['b'])
    })

    it("ignores an entry that is not a project (this list is another machine's wire data)", () => {
      expect(ids('', [null as unknown as Project, hostProject('a')])).toEqual(['a'])
      expect(hostProjectsToOpen({ activeProjectId: '', projects: undefined as unknown as Project[] })).toEqual([])
    })
  })

  describe('hostProjectToOpen (which of them takes the screen)', () => {
    const pick = (activeProjectId: string, projects: Project[]): string | undefined =>
      hostProjectToOpen({ activeProjectId, projects })?.id

    it('prefers the active project, then host order', () => {
      expect(pick('b', [hostProject('a'), hostProject('b')])).toBe('b')
      expect(pick('', [hostProject('a'), hostProject('b')])).toBe('a')
      expect(pick('gone', [hostProject('a'), hostProject('b')])).toBe('a')
    })

    it('never answers a closed project, even when nothing else exists', () => {
      expect(pick('a', [hostProject('a', { closed: true })])).toBeUndefined()
      expect(pick('', [])).toBeUndefined()
    })

    it('prefers a project the host can read over one it cannot (a missing folder)', () => {
      expect(pick('a', [hostProject('a', { unavailable: true }), hostProject('b')])).toBe('b')
    })

    it('an unavailable project is still better than no tab at all (what the old rule opened)', () => {
      expect(pick('', [hostProject('a', { closed: true }), hostProject('b', { unavailable: true })])).toBe('b')
    })

    it("is always one of the projects that get a tab", () => {
      const ws = {
        activeProjectId: 'u',
        projects: [hostProject('x', { closed: true }), hostProject('u', { unavailable: true }), hostProject('r')]
      }
      expect(hostProjectsToOpen(ws).map((p) => p.id)).toContain(hostProjectToOpen(ws)?.id)
    })
  })
})

describe('handleRelayDrop (Stage 4 Task 7 — involuntary drop → greyed reconnectable tab)', () => {
  it('marks the bound project unavailable + runs the presence teardown ONCE, never removes it', async () => {
    const { api, presenceUnsub, agentStatusUnsub } = fakeBridgedApi()
    const close = vi.fn()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close }
    const { deps } = makeDeps({ handle })
    const tab = await openRelayTab('conn-1', "Ayşe's Mac", deps)

    const setProjectUnavailable = vi.fn()
    handleRelayDrop(tab, { setProjectUnavailable })

    // The tab greys but survives — the peer left every facepile (presence teardown ran) and the
    // dead socket was closed, but the PROJECT is kept and stays bound to a 'relay' source.
    expect(setProjectUnavailable).toHaveBeenCalledWith(tab.projectId, true)
    expect(presenceUnsub).toHaveBeenCalledTimes(1)
    expect(agentStatusUnsub).toHaveBeenCalledTimes(1) // an offline tab hears no more agent status
    expect(close).toHaveBeenCalledTimes(1)
    expect(sessionForProject(tab.projectId).source).toBe('relay') // still reconnectable in place
    expect(sessionForProject(tab.projectId).status).toBe('offline')
    expect(sessionCount()).toBe(2) // local + the offline relay — NOT removed

    // Idempotent: a redundant drop (a revoke racing the FIN) re-runs no teardown.
    handleRelayDrop(tab, { setProjectUnavailable })
    expect(presenceUnsub).toHaveBeenCalledTimes(1)
    expect(agentStatusUnsub).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('reconnectRelayTab (Stage 4 Task 7 — reconnect an offline tab IN PLACE)', () => {
  function reconnectDeps(over: Partial<RelayReconnectDeps> = {}): {
    deps: RelayReconnectDeps
    connect: ReturnType<typeof vi.fn>
    mount: ReturnType<typeof vi.fn>
  } {
    const connect = vi.fn().mockResolvedValue('conn-new')
    const mount = vi.fn()
    const deps: RelayReconnectDeps = {
      promptForOffer: over.promptForOffer ?? (() => Promise.resolve('fresh-offer')),
      connect: over.connect ?? connect,
      mount: over.mount ?? mount,
      onError: over.onError ?? vi.fn(),
    }
    return { deps, connect, mount }
  }

  it('prompts for a FRESH code (the offer is single-use), connects, and mounts onto the SAME project', async () => {
    const { deps, connect, mount } = reconnectDeps()
    await reconnectRelayTab('proj-1', deps)
    expect(connect).toHaveBeenCalledWith('fresh-offer') // a fresh pairing, not a silent reuse
    expect(mount).toHaveBeenCalledWith('conn-new', 'proj-1') // reuse the existing tab, not a new one
  })

  it('connects BEFORE anything tears the stale session down (a connect failure must not strand the tab)', async () => {
    // The stale offline session is disposed by `mount`, only after the fresh session rebinds — never
    // up-front — so a connect that throws leaves the tab still bound + reconnectable. Assert mount is
    // the ONLY disposal lever and it never runs when connect fails.
    const onError = vi.fn()
    const mount = vi.fn()
    const { deps } = reconnectDeps({
      connect: vi.fn().mockRejectedValue(new Error('relay unreachable')),
      mount,
      onError,
    })
    await reconnectRelayTab('proj-1', deps)
    expect(mount).not.toHaveBeenCalled() // nothing disposed the stale session → tab stays reconnectable
    expect(onError).toHaveBeenCalledWith('relay unreachable')
  })

  it('a cancelled prompt reconnects nothing', async () => {
    const { deps, connect, mount } = reconnectDeps({
      promptForOffer: () => Promise.resolve(null),
    })
    await reconnectRelayTab('proj-1', deps)
    expect(connect).not.toHaveBeenCalled()
    expect(mount).not.toHaveBeenCalled()
  })

  it('surfaces a connect failure through onError (no throw)', async () => {
    const onError = vi.fn()
    const { deps } = reconnectDeps({
      connect: vi.fn().mockRejectedValue(new Error('relay unreachable')),
      onError,
    })
    await expect(reconnectRelayTab('proj-1', deps)).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledWith('relay unreachable')
  })
})

describe('tabClickAction (which behavior a tab click gets)', () => {
  it('an available tab switches', () => {
    expect(tabClickAction(false, 'relay')).toBe('switch')
    expect(tabClickAction(false, 'local')).toBe('switch')
  })
  it('an unavailable RELAY tab reconnects (a socket drop, clickable to reconnect)', () => {
    expect(tabClickAction(true, 'relay')).toBe('reconnect')
    expect(tabClickAction(true, 'server')).toBe('reconnect')
  })
  it('an unavailable LOCAL tab is inert (a missing folder, not clickable-to-reconnect)', () => {
    expect(tabClickAction(true, 'local')).toBe('ignore')
  })
})

// ── Hosted team tabs (joined by a `nodeterm://join` code) ─────────────────────────────────────────

function fakeHostedApi(self: HostedSelf | Error, pulled: HostedPending[] = []) {
  const log: string[] = []
  const base = fakeBridgedApi()
  const unPending = vi.fn()
  const unClosed = vi.fn()
  let pushPending: ((p: HostedPending) => void) | null = null
  const api = {
    ...base.api,
    workspace: {
      load: vi.fn(async () => {
        log.push('workspace.load')
        return { version: 2, activeProjectId: '', projects: [] }
      })
    },
    hosted: {
      self: vi.fn(async () => {
        log.push('self')
        if (self instanceof Error) throw self
        return self
      }),
      pending: vi.fn(async () => {
        log.push('pending')
        return pulled
      }),
      inviteCode: vi.fn(),
      approve: vi.fn(),
      deny: vi.fn(),
      onPeerPending: vi.fn((l: (p: HostedPending) => void) => {
        log.push('sub:pending')
        pushPending = l
        return unPending
      }),
      onPendingClosed: vi.fn(() => {
        log.push('sub:closed')
        return unClosed
      }),
      onSharedChanged: () => () => {}
    }
  } as unknown as NodeTerminalApi
  return { api, log, unPending, unClosed, push: (p: HostedPending) => pushPending?.(p) }
}

function reasonRelayClient() {
  const cbs: Array<(reason?: RelayClosedReason) => void> = []
  return {
    onClosed: vi.fn((_id: string, cb: (reason?: RelayClosedReason) => void) => {
      cbs.push(cb)
      return () => {}
    }),
    fire: (reason?: RelayClosedReason) => cbs.forEach((cb) => cb(reason))
  }
}

describe('openRelayTab — hosted team tabs', () => {
  beforeEach(() => {
    useHostedTeams.setState({ bySession: {} })
    useHostedPending.setState({ queue: EMPTY_PENDING_QUEUE, notice: null })
  })

  it('learns its role BEFORE anything mounts, gates the api on it, and records it for the UI', async () => {
    const h = fakeHostedApi({ role: 'viewer', label: 'laptop', hostLabel: 'box' })
    const setHostedRole = vi.fn()
    const handle: RelayApiHandle = { api: h.api, ready: () => Promise.resolve(), close: vi.fn(), setHostedRole }
    const { deps } = makeDeps({ handle })
    const tab = await openRelayTab('conn-h', 'from code', deps)
    expect(h.log[0]).toBe('self')
    expect(h.log.indexOf('self')).toBeLessThan(h.log.indexOf('workspace.load'))
    expect(setHostedRole).toHaveBeenCalledWith('viewer')
    expect(tab.hosted).toEqual({ role: 'viewer', teamLabel: 'box' })
    expect(useHostedTeams.getState().bySession[tab.sessionId]).toEqual({ role: 'viewer', teamLabel: 'box' })
    // A viewer is not an owner: it never subscribes to join requests, and never pulls them.
    expect(h.log).not.toContain('pending')
    expect(h.log).not.toContain('sub:pending')
  })

  it('an unreadable role is the LOWEST role (fail closed), and the tab still opens', async () => {
    const h = fakeHostedApi(new Error('You are not a member of this team.'))
    const setHostedRole = vi.fn()
    const handle: RelayApiHandle = { api: h.api, ready: () => Promise.resolve(), close: vi.fn(), setHostedRole }
    const tab = await openRelayTab('conn-h', 'box', makeDeps({ handle }).deps)
    expect(setHostedRole).toHaveBeenCalledWith('viewer')
    expect(tab.hosted).toEqual({ role: 'viewer', teamLabel: 'box' })
  })

  it('an OWNER subscribes first, then pulls the open requests into the queue (R25/R37)', async () => {
    const waiting: HostedPending = { pendingId: 'p1', sas: '123 456', peerKeyB64: 'KEY', since: 1 }
    const h = fakeHostedApi({ role: 'owner', label: 'me', hostLabel: 'box' }, [waiting])
    const handle: RelayApiHandle = { api: h.api, ready: () => Promise.resolve(), close: vi.fn(), setHostedRole: vi.fn() }
    const tab = await openRelayTab('conn-h', 'box', makeDeps({ handle }).deps)
    await new Promise((r) => setTimeout(r, 0))
    expect(h.log.indexOf('sub:pending')).toBeLessThan(h.log.indexOf('pending'))
    expect(useHostedPending.getState().queue.items.map((i) => i.pending.pendingId)).toEqual(['p1'])
    expect(useHostedPending.getState().queue.items[0]).toMatchObject({ projectId: tab.projectId, teamLabel: 'box' })
    // A second request is queued, not dropped.
    h.push({ pendingId: 'p2', sas: '9', peerKeyB64: 'K2', since: 2 })
    expect(useHostedPending.getState().queue.items).toHaveLength(2)
    // The tab dropping takes its requests (and its subscriptions) with it.
    handleRelayDrop(tab, { setProjectUnavailable: () => {} })
    expect(h.unPending).toHaveBeenCalled()
    expect(h.unClosed).toHaveBeenCalled()
    expect(useHostedPending.getState().queue.items).toEqual([])
  })

  it('a Team Access relay tab (no hosted api) takes the old path: no role, no store entry', async () => {
    const { api } = fakeBridgedApi()
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const tab = await openRelayTab('conn-legacy', 'Mac', makeDeps({ handle }).deps)
    expect(tab.hosted).toBeUndefined()
    expect(useHostedTeams.getState().bySession).toEqual({})
    expect(useHostedPending.getState().queue).toBe(EMPTY_PENDING_QUEUE)
  })

  it('a hosted refusal before approval rejects in the host\'s words and carries the reason', async () => {
    const h = fakeHostedApi({ role: 'viewer', label: '', hostLabel: 'box' })
    const handle: RelayApiHandle = { api: h.api, ready: () => new Promise<void>(() => {}), close: vi.fn(), setHostedRole: vi.fn() }
    const relayClient = reasonRelayClient()
    const bootstrap = openRelayTab('conn-h', 'box', makeDeps({ handle, relayClient }).deps)
    relayClient.fire('denied')
    const err = await bootstrap.catch((e: Error & { reason?: string }) => e)
    expect((err as Error).message).toBe('An owner declined the request.')
    expect((err as { reason?: string }).reason).toBe('denied')
  })

  it('a hosted connection closed HERE (a declined SAS) ends the approval wait at once, not after ten minutes', async () => {
    const h = fakeHostedApi({ role: 'viewer', label: '', hostLabel: 'box' })
    const close = vi.fn()
    const handle: RelayApiHandle = { api: h.api, ready: () => new Promise<void>(() => {}), close, setHostedRole: vi.fn() }
    const bootstrap = openRelayTab('conn-decl', 'box', makeDeps({ handle, relayClient: reasonRelayClient(), timeoutMs: 600_000 }).deps)
    emitLocalRelayClose('conn-decl')
    await expect(bootstrap).rejects.toThrow(/^The relay connection closed before it was approved\.$/)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('a Team Access tab does not listen for local closes (its old wait is unchanged)', async () => {
    vi.useFakeTimers()
    try {
      const { api } = fakeBridgedApi()
      const handle: RelayApiHandle = { api, ready: () => new Promise<void>(() => {}), close: vi.fn() }
      let settled = false
      const bootstrap = openRelayTab('conn-legacy-decl', 'Mac', makeDeps({ handle, timeoutMs: 50 }).deps)
      void bootstrap.catch(() => {}).finally(() => { settled = true })
      emitLocalRelayClose('conn-legacy-decl')
      await vi.advanceTimersByTimeAsync(10)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(60)
      await expect(bootstrap).rejects.toThrow(/Timed out waiting for the host to approve/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a legacy close before approval keeps its old message exactly', async () => {
    const { api } = fakeBridgedApi()
    const handle: RelayApiHandle = { api, ready: () => new Promise<void>(() => {}), close: vi.fn() }
    const relayClient = reasonRelayClient()
    const bootstrap = openRelayTab('conn-l', 'Mac', makeDeps({ handle, relayClient }).deps)
    relayClient.fire(undefined)
    await expect(bootstrap).rejects.toThrow(/^The relay connection closed before it was approved\.$/)
  })

  it('R40: a hosted reconnect whose tab closed meanwhile never binds to it: no owner subscription, no role, closed', async () => {
    const h = fakeHostedApi({ role: 'owner', label: 'me', hostLabel: 'box' }, [])
    const close = vi.fn()
    const handle: RelayApiHandle = { api: h.api, ready: () => Promise.resolve(), close, setHostedRole: vi.fn() }
    const { deps } = makeDeps({ handle })
    const gone = () => {
      throw new Error('The tab this reconnect was for is closed.')
    }
    await expect(openRelayTab('conn-gone', 'box', { ...deps, hosted: true, placeProjects: gone })).rejects.toThrow(/closed/)
    expect(h.log).not.toContain('sub:pending')
    expect(h.log).not.toContain('pending')
    expect(useHostedTeams.getState().bySession).toEqual({})
    expect(close).toHaveBeenCalledTimes(1)
    expect(sessionCount()).toBe(1) // only the local session
  })

  it('a background reconnect binds the tab without switching to it (activate: false)', async () => {
    const h = fakeHostedApi({ role: 'editor', label: '', hostLabel: 'box' })
    const handle: RelayApiHandle = { api: h.api, ready: () => Promise.resolve(), close: vi.fn(), setHostedRole: vi.fn() }
    const { deps, setActiveProject } = makeDeps({ handle })
    const tab = await openRelayTab('conn-h', 'box', { ...deps, activate: false })
    expect(setActiveProject).not.toHaveBeenCalled()
    expect(sessionForProject(tab.projectId).id).toBe(tab.sessionId) // still bound
  })
})

// ── Hosted team: one tab per shared project ───────────────────────────────────────────────────────

describe('openRelayTab — placing several shared projects (hosted team)', () => {
  const hostProjects = ['A', 'B'].map(
    (id) => ({ id, name: `Project ${id}`, color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [] }) as Project
  )

  it('binds every placed tab to the one session and activates the first, or the focused one', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: 'A', projects: hostProjects })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps, addProject, adoptProject, setActiveProject } = makeDeps({ handle })
    const placeProjects = vi.fn((_projects: Project[]) => ['A', 'B'])

    const tab = await openRelayTab('conn-1', 'Team', { ...deps, hosted: true, placeProjects })

    // The placer got every shared project, sanitized like the single adopt always was.
    expect(placeProjects).toHaveBeenCalledTimes(1)
    const placed = placeProjects.mock.calls[0][0]
    expect(placed.map((p) => p.id)).toEqual(['A', 'B'])
    expect(placed.every((p) => p.remote === true)).toBe(true)
    expect(adoptProject).not.toHaveBeenCalled()
    expect(addProject).not.toHaveBeenCalled()

    expect(tab.projectIds).toEqual(['A', 'B'])
    expect(tab.projectId).toBe('A')
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['A', 'B'])
    expect(sessionForProject('B').id).toBe(tab.sessionId)
    expect(setActiveProject).toHaveBeenCalledWith('A')
  })

  it('activates focusProjectId when it is among the placed tabs, the first one otherwise', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: 'A', projects: hostProjects })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps, setActiveProject } = makeDeps({ handle })

    const tab = await openRelayTab('conn-1', 'Team', { ...deps, hosted: true, placeProjects: () => ['A', 'B'], focusProjectId: 'B' })
    expect(tab.projectId).toBe('B')
    expect(setActiveProject).toHaveBeenCalledWith('B')

    const other = await openRelayTab('conn-2', 'Team', { ...deps, hosted: true, placeProjects: () => ['A', 'B'], focusProjectId: 'Z' })
    expect(other.projectId).toBe('A')
  })

  it('a placer that returns nothing still opens one labelled tab', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: '', projects: [] })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps, addProject } = makeDeps({ handle })

    const tab = await openRelayTab('conn-1', 'Team', { ...deps, hosted: true, placeProjects: () => [] })
    expect(addProject).toHaveBeenCalledWith('Team')
    expect(tab.projectIds).toEqual(['proj-1'])
    expect(sessionForProject('proj-1').id).toBe(tab.sessionId)
  })

  it('handleRelayDrop greys every tab the connection served', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: 'A', projects: hostProjects })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps } = makeDeps({ handle })
    const tab = await openRelayTab('conn-1', 'Team', { ...deps, placeProjects: () => ['A', 'B'] })

    const setProjectUnavailable = vi.fn()
    handleRelayDrop(tab, { setProjectUnavailable })
    expect(setProjectUnavailable.mock.calls).toEqual([
      ['A', true],
      ['B', true],
    ])
    // Both stay bound to the (now offline) relay session, so each reconnects in place.
    expect(projectIdsBoundToSession(tab.sessionId)).toEqual(['A', 'B'])
    expect(sessionForProject('B').status).toBe('offline')
  })

  it('handleRelayDrop also greys a tab a share event bound to the session after mount', async () => {
    const { api } = fakeBridgedApi({ version: 2, activeProjectId: 'A', projects: hostProjects })
    const handle: RelayApiHandle = { api, ready: () => Promise.resolve(), close: vi.fn() }
    const { deps } = makeDeps({ handle })
    const tab = await openRelayTab('conn-1', 'Team', { ...deps, placeProjects: () => ['A'] })
    bindProjectToSession('C', tab.sessionId) // the host shared C while the connection was live

    const setProjectUnavailable = vi.fn()
    handleRelayDrop(tab, { setProjectUnavailable })
    expect(setProjectUnavailable.mock.calls).toEqual([
      ['A', true],
      ['C', true],
    ])
  })
})
