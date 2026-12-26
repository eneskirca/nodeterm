import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import {
  buildSessionList,
  buildStatusList,
  groupSessionCount,
  groupSessionRows,
  liveCollapseKeys,
  pruneCollapsedItems,
  sessionStatusKind,
  sessionStatusGroup,
  sessionStateAgeLabel,
  projectIdAtIndex,
  isGroupCollapsed,
  projectHeadClickAction,
  groupSignalCounts,
  projectSignalCounts,
  type ProjectInput,
  type SessionRowVM,
  type SessionGroup
} from './sessionList'
import type { AgentNodeStatus } from '../state/agentStatus'
import { createAgentStatusSession } from '../state/agentStatus'
import { useAgentNodes } from '../state/agentNodes'
import { applyAgentEvent } from '../state/applyAgentEvent'
import { WORKING_STALE_MS } from '@shared/agents/stale'
import type { NormalizedAgentEvent } from '@shared/agents/normalize'
import { fanoutWorksFor, parseWorkingFanoutSig, workingFanoutSigOf } from './completionAlert'
import type { AgentStatusLookup } from '../session/agent-status-lookup'

// The builders ask a per-PROJECT lookup (a node id can be in two projects that read different
// stores, bug D). Most cases here have one store, so a map that ignores the project stands in.
const lookupFromMap =
  (byId: Record<string, AgentNodeStatus>): AgentStatusLookup =>
  (_projectId, nodeId) =>
    byId[nodeId]

// The fan-out lookup the sidebar passes: these node ids have a working background subagent.
const fanoutOf =
  (...ids: string[]) =>
  (_projectId: string, nodeId: string): boolean =>
    ids.includes(nodeId)

const node = (id: string, over: Partial<ProjectInput['nodes'][number]> = {}) => ({
  id,
  kind: 'terminal' as const,
  title: id,
  color: '#888',
  ...over
})

const projects = (): ProjectInput[] => [
  { id: 'p1', name: 'Alpha', color: '#111', cwd: '/a', nodes: [node('t1'), node('a1', { agentId: 'claude' })] },
  { id: 'p2', name: 'Beta', color: '#222', nodes: [node('t2'), node('s1', { kind: 'sticky' }), node('e1', { kind: 'editor' })] }
]

describe('sessionStatusKind', () => {
  it('maps agent states to status kinds', () => {
    expect(sessionStatusKind('working')).toBe('working')
    expect(sessionStatusKind('waiting')).toBe('attention')
    expect(sessionStatusKind('blocked')).toBe('attention')
    // A done turn is its OWN kind, not attention: the unread mark already carries "new for you".
    expect(sessionStatusKind('done')).toBe('done')
    expect(sessionStatusKind(undefined)).toBe('unknown')
  })
})

describe('sessionStatusKind — a parent whose background subagents still work', () => {
  it('reads Running when its own turn ended but a subagent is still working', () => {
    expect(sessionStatusKind('done', true)).toBe('working')
    // No hook state this run (after a reload) but a card that is still working: same answer.
    expect(sessionStatusKind(undefined, true)).toBe('working')
  })
  it('a question or approval still wins: the user must act, whatever the subagents do', () => {
    expect(sessionStatusKind('waiting', true)).toBe('attention')
    expect(sessionStatusKind('blocked', true)).toBe('attention')
  })
  it('changes nothing without a working subagent', () => {
    expect(sessionStatusKind('done', false)).toBe('done')
    expect(sessionStatusKind(undefined, false)).toBe('unknown')
    expect(sessionStatusKind('working', false)).toBe('working')
  })
})

describe('sessionStatusGroup — the status-mode section, unread-aware', () => {
  it('attention wins over everything, even an unread flag', () => {
    expect(sessionStatusGroup('attention', false)).toBe('attention')
    expect(sessionStatusGroup('attention', true)).toBe('attention')
  })
  it('a live turn is Running even when flagged unread (matches the project glyph)', () => {
    expect(sessionStatusGroup('working', false)).toBe('working')
    expect(sessionStatusGroup('working', true)).toBe('working')
  })
  it('a settled-but-unlooked-at session is Unread', () => {
    expect(sessionStatusGroup('done', true)).toBe('unread')
    expect(sessionStatusGroup('unknown', true)).toBe('unread')
  })
  it('a read, finished turn is Idle; a read no-state session is Unknown', () => {
    expect(sessionStatusGroup('done', false)).toBe('idle')
    expect(sessionStatusGroup('unknown', false)).toBe('unknown')
  })
  it('a no-state session last known done is Idle (issue #1523); any other last-known state stays Unknown', () => {
    expect(sessionStatusGroup('unknown', false, 'done')).toBe('idle')
    expect(sessionStatusGroup('unknown', false, 'working')).toBe('unknown')
    expect(sessionStatusGroup('unknown', false, 'waiting')).toBe('unknown')
    expect(sessionStatusGroup('unknown', false, 'blocked')).toBe('unknown')
    expect(sessionStatusGroup('unknown', false, undefined)).toBe('unknown')
  })
  it('the last-known state never outranks a live signal or the unread mark', () => {
    expect(sessionStatusGroup('unknown', true, 'done')).toBe('unread')
    expect(sessionStatusGroup('working', false, 'done')).toBe('working')
    expect(sessionStatusGroup('attention', false, 'done')).toBe('attention')
  })
})

describe('a session with no live state, last known done (issue #1523)', () => {
  // After a quit + reopen nothing has reported yet: `state` is unset, only the persisted clock
  // (`lastSeen`) says what each session was last doing.
  const restored = (state?: AgentNodeStatus['state']): AgentNodeStatus => ({
    unread: false,
    lastSeen: state ? { at: 1000, state, restored: true } : { at: 1000, restored: true }
  })
  const status: Record<string, AgentNodeStatus> = {
    lkDone: restored('done'),
    lkWorking: restored('working'),
    lkWaiting: restored('waiting'),
    lkBlocked: restored('blocked'),
    lkNone: restored(),
    noClock: { unread: false },
    // A stateless event in THIS run (a cold-restore SessionStart) kept the last known state.
    seenDone: { unread: false, lastSeen: { at: 2000, known: 'done' } },
    unreadDone: { ...restored('done'), unread: true },
    // The CLI announced its exit: last known done says nothing about a pane a shell now owns.
    endedDone: { ...restored('done'), sessionEnded: true },
    liveDone: { unread: false, state: 'done', lastEventAt: 3000 }
  }
  const proj: ProjectInput[] = [
    { id: 'p1', name: 'Alpha', color: '#111', nodes: Object.keys(status).map((id) => node(id, { agentId: 'claude' })) }
  ]
  const ids = (sections: ReturnType<typeof buildStatusList>, kind: string): string[] =>
    (sections.find((s) => s.kind === kind)?.rows.map((r) => r.id) ?? []).sort()

  it('goes in Idle; working / waiting / blocked / no last-known state stay in Unknown', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '')
    expect(ids(sections, 'idle')).toEqual(['liveDone', 'lkDone', 'seenDone'])
    expect(ids(sections, 'unknown')).toEqual(['endedDone', 'lkBlocked', 'lkNone', 'lkWaiting', 'lkWorking', 'noClock'])
    expect(ids(sections, 'unread')).toEqual(['unreadDone'])
  })

  it('stays display-only: the row is still unknown, and says its Done is a last-known value', () => {
    const rows = buildStatusList(proj, null, 'p1', lookupFromMap(status), '').flatMap((s) => s.rows)
    const lk = rows.find((r) => r.id === 'lkDone')!
    expect(lk.statusKind).toBe('unknown')
    expect(lk.stateLabel).toBe('Last known: Done')
    expect(lk.statusClock).toBe('restored')
    expect(lk.lastSeenState).toBe('done')
    expect(rows.find((r) => r.id === 'seenDone')!.stateLabel).toBe('Last known: Done')
    // A live done keeps its plain label; an Unknown row keeps "Unknown".
    expect(rows.find((r) => r.id === 'liveDone')!.stateLabel).toBe('Done')
    expect(rows.find((r) => r.id === 'lkWorking')!.stateLabel).toBe('Unknown')
    expect(rows.find((r) => r.id === 'endedDone')!.stateLabel).toBe('Unknown')
  })

  it('a working background subagent still lifts it to Running (#1503)', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '', fanoutOf('lkDone'))
    expect(ids(sections, 'working')).toEqual(['lkDone'])
    expect(sections.find((s) => s.kind === 'working')!.rows[0].stateLabel).toBe('Running')
  })

  it('project mode keeps the unknown glyph and badge counts; only the label names the last-known state', () => {
    const [group] = buildSessionList(proj, null, 'p1', lookupFromMap(status), '')
    const lk = group.ungrouped.find((r) => r.id === 'lkDone')!
    expect(lk.statusKind).toBe('unknown')
    expect(lk.stateLabel).toBe('Last known: Done')
    expect(projectSignalCounts(group)).toEqual({ attention: 0, unread: 1, working: 0 })
  })
})

describe('sessionStateAgeLabel', () => {
  it('formats an observed transition and does not invent an age for unknown history', () => {
    const now = 10 * 60_000
    expect(sessionStateAgeLabel(now - 5 * 60_000, now)).toBe('5m ago')
    expect(sessionStateAgeLabel(undefined, now)).toBeUndefined()
  })
})

describe('projectIdAtIndex', () => {
  const list = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }]

  it('maps a 1-based index to the project at that position', () => {
    expect(projectIdAtIndex(list, 1)).toBe('p1')
    expect(projectIdAtIndex(list, 3)).toBe('p3')
  })

  it('returns null past the end of the list', () => {
    expect(projectIdAtIndex(list, 4)).toBeNull()
  })

  it('returns null for index 0 or above 9', () => {
    expect(projectIdAtIndex(list, 0)).toBeNull()
    expect(projectIdAtIndex(list, 10)).toBeNull()
  })

  it('returns null for an empty project list', () => {
    expect(projectIdAtIndex([], 1)).toBeNull()
  })
})

describe('isGroupCollapsed', () => {
  it('defaults to expanded for the active project and collapsed for the rest', () => {
    expect(isGroupCollapsed({}, 'p1', true)).toBe(false)
    expect(isGroupCollapsed({}, 'p2', false)).toBe(true)
  })

  it('lets an explicit override win over the default', () => {
    expect(isGroupCollapsed({ p1: true }, 'p1', true)).toBe(true) // active but user collapsed
    expect(isGroupCollapsed({ p2: false }, 'p2', false)).toBe(false) // inactive but user expanded
  })

  it('with autoCollapse off, everything defaults to expanded (overrides still win)', () => {
    expect(isGroupCollapsed({}, 'p1', true, false)).toBe(false)
    expect(isGroupCollapsed({}, 'p2', false, false)).toBe(false) // inactive stays expanded
    expect(isGroupCollapsed({ p2: true }, 'p2', false, false)).toBe(true) // user collapsed
  })
})

describe('projectHeadClickAction', () => {
  it('switches to an inactive project and toggles the active one (never both, never nothing)', () => {
    expect(projectHeadClickAction(false)).toBe('switch')
    // No dead zone: the active row still does what the whole header used to do.
    expect(projectHeadClickAction(true)).toBe('toggle-collapse')
  })

  it('needs no collapse write on a switch: the target expands from the DEFAULT', () => {
    // With autoCollapse ON the sidebar wipes every override on the activeProjectId change, so
    // a toggle written by the click would be clobbered a tick later anyway — and is pointless,
    // because the newly active project is expanded by the default rule.
    expect(projectHeadClickAction(false)).toBe('switch')
    expect(isGroupCollapsed({}, 'p2', true)).toBe(false)
  })

  it("with autoCollapse off, a switch leaves the target's explicit collapse choice alone", () => {
    // Documented contract: "off = switches never touch the user's choices". The click writes no
    // override, so a project the user collapsed by hand stays collapsed after switching to it.
    const overrides = { p2: true }
    expect(projectHeadClickAction(false)).toBe('switch')
    expect(isGroupCollapsed(overrides, 'p2', true, false)).toBe(true)
  })
})

describe('buildSessionList', () => {
  it('keeps store order (mirrors the tab bar) regardless of which project is active', () => {
    const groups = buildSessionList(projects(), null, 'p2', lookupFromMap({}), '')
    expect(groups.map((g) => g.projectId)).toEqual(['p1', 'p2'])
    expect(groups.find((g) => g.projectId === 'p2')!.isActive).toBe(true)
  })

  it('keeps only terminal/agent nodes and flags agents', () => {
    const groups = buildSessionList(projects(), null, 'p1', lookupFromMap({}), '')
    const p2 = groups.find((g) => g.projectId === 'p2')!
    expect(p2.ungrouped.map((s) => s.id)).toEqual(['t2']) // sticky + editor dropped
    const p1 = groups.find((g) => g.projectId === 'p1')!
    expect(p1.ungrouped.find((s) => s.id === 'a1')!.isAgent).toBe(true)
    expect(p1.ungrouped.find((s) => s.id === 't1')!.isAgent).toBe(false)
  })

  it('attaches status and unread from the status map', () => {
    const status: Record<string, AgentNodeStatus> = {
      a1: { unread: true, state: 'working', agentId: 'claude', session: 'fix bug', sessionId: 'sess-1' }
    }
    const groups = buildSessionList(projects(), null, 'p1', lookupFromMap(status), '')
    const a1 = groups[0].ungrouped.find((s) => s.id === 'a1')!
    expect(a1.statusKind).toBe('working')
    expect(a1.unread).toBe(true)
    expect(a1.session).toBe('fix bug')
    expect(a1.sessionId).toBe('sess-1')
    expect(a1.usesContext).toBe(true) // claude is USAGE_CAPABLE
  })

  it('uses live nodes for the active project instead of serialized ones', () => {
    const live = [node('t1', { title: 'renamed live' })]
    const groups = buildSessionList(projects(), live, 'p1', lookupFromMap({}), '')
    const p1 = groups.find((g) => g.projectId === 'p1')!
    expect(p1.ungrouped.map((s) => s.title)).toEqual(['renamed live'])
  })

  it('nests sessions under their canvas group and separates ungrouped ones', () => {
    const proj: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [
          node('g1', { kind: 'group', title: 'Frontend', color: '#abc' }),
          node('t1', { parentId: 'g1' }),
          node('t2', { parentId: 'g1' }),
          node('t3'), // ungrouped
          node('t4', { parentId: 'missing' }) // dangling parent → ungrouped
        ]
      }
    ]
    const [p1] = buildSessionList(proj, null, 'p1', lookupFromMap({}), '')
    expect(p1.groups).toHaveLength(1)
    expect(p1.groups[0]).toMatchObject({ id: 'g1', title: 'Frontend', color: '#abc' })
    expect(p1.groups[0].sessions.map((s) => s.id)).toEqual(['t1', 't2'])
    expect(p1.groups[0].children).toEqual([])
    expect(p1.ungrouped.map((s) => s.id)).toEqual(['t3', 't4'])
  })

  it('keeps empty groups without a filter and hides them when filtering', () => {
    const proj: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [
          node('g1', { kind: 'group', title: 'Empty', color: '#abc' }),
          node('g2', { kind: 'group', title: 'Has match', color: '#def' }),
          node('t1', { title: 'special', parentId: 'g2' })
        ]
      }
    ]
    const unfiltered = buildSessionList(proj, null, 'p1', lookupFromMap({}), '')
    expect(unfiltered[0].groups.map((b) => b.id)).toEqual(['g1', 'g2']) // empty g1 kept

    const filtered = buildSessionList(proj, null, 'p1', lookupFromMap({}), 'spec')
    expect(filtered[0].groups.map((b) => b.id)).toEqual(['g2']) // empty g1 dropped
    expect(filtered[0].groups[0].sessions.map((s) => s.id)).toEqual(['t1'])
  })

  it('filters by title and session name, hiding empty projects only when filtering', () => {
    const status: Record<string, AgentNodeStatus> = { a1: { unread: false, session: 'special' } }
    const filtered = buildSessionList(projects(), null, 'p1', lookupFromMap(status), 'spec')
    expect(filtered.map((g) => g.projectId)).toEqual(['p1'])
    expect(filtered[0].ungrouped.map((s) => s.id)).toEqual(['a1'])

    const unfiltered = buildSessionList(projects(), null, 'p1', lookupFromMap({}), '')
    expect(unfiltered.length).toBe(2) // both projects kept when no filter
  })

  it('builds nested canvas groups as a recursive tree and preserves ancestors when filtering', () => {
    const proj: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [
          node('outer', { kind: 'group', title: 'Outer' }),
          node('inner', { kind: 'group', title: 'Inner', parentId: 'outer' }),
          node('deep', { kind: 'group', title: 'Deep', parentId: 'inner' }),
          node('direct', { parentId: 'outer' }),
          node('target', { title: 'Needle session', parentId: 'deep' })
        ]
      }
    ]
    const [all] = buildSessionList(
      proj,
      null,
      'p1',
      lookupFromMap({ target: { unread: false, state: 'waiting' } }),
      ''
    )
    const outer = all.groups[0]
    expect(outer.children[0].children[0].id).toBe('deep')
    expect(groupSessionRows(outer).map((row) => row.id)).toEqual(['direct', 'target'])
    expect(groupSessionCount(outer)).toBe(2)
    // A nested session still reaches the project header badges.
    expect(projectSignalCounts(all)).toEqual({ attention: 1, unread: 0, working: 0 })

    // Filtering keeps the ancestors of a match — otherwise the hit is unreachable in the tree.
    const [filtered] = buildSessionList(proj, null, 'p1', lookupFromMap({}), 'needle')
    expect(filtered.groups[0].id).toBe('outer')
    expect(filtered.groups[0].children[0].children[0].sessions.map((row) => row.id)).toEqual([
      'target'
    ])
  })

  it('promotes groups with dangling or cyclic parents to a reachable root', () => {
    const proj: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [
          node('dangling', { kind: 'group', parentId: 'missing' }),
          node('a', { kind: 'group', parentId: 'b' }),
          node('b', { kind: 'group', parentId: 'a' })
        ]
      }
    ]
    const [group] = buildSessionList(proj, null, 'p1', lookupFromMap({}), '')
    expect(new Set(group.groups.map((bucket) => bucket.id))).toEqual(
      new Set(['dangling', 'a', 'b'])
    )
  })
})

describe('sidebar disclosure keys', () => {
  const proj: ProjectInput[] = [
    {
      id: 'p1',
      name: 'Alpha',
      color: '#111',
      nodes: [
        node('outer', { kind: 'group', title: 'Outer' }),
        node('inner', { kind: 'group', title: 'Inner', parentId: 'outer' }),
        node('t1', { parentId: 'inner' })
      ]
    }
  ]

  it('lists a key for the project and for every frame at any depth', () => {
    const keys = liveCollapseKeys(buildSessionList(proj, null, 'p1', lookupFromMap({}), ''))
    expect(keys).toEqual(
      new Set(['project:p1', 'project:p1:group:outer', 'project:p1:group:inner'])
    )
  })

  it('drops keys whose project or frame is gone, and keeps the key being written', () => {
    const live = liveCollapseKeys(buildSessionList(proj, null, 'p1', lookupFromMap({}), ''))
    const stored = {
      'project:p1': true,
      'project:p1:group:inner': true,
      'project:p1:group:deleted': true,
      'project:closed-long-ago': true
    }
    expect(pruneCollapsedItems(stored, live)).toEqual({
      'project:p1': true,
      'project:p1:group:inner': true
    })
    // A filtered tree does not list every frame, so the key being toggled is always kept.
    expect(pruneCollapsedItems(stored, new Set<string>(), 'project:p1:group:deleted')).toEqual({
      'project:p1:group:deleted': true
    })
  })

  it('returns the same object when there is nothing to prune (no needless settings write)', () => {
    const live = liveCollapseKeys(buildSessionList(proj, null, 'p1', lookupFromMap({}), ''))
    const stored = { 'project:p1': true }
    expect(pruneCollapsedItems(stored, live)).toBe(stored)
  })
})

describe('projectSignalCounts', () => {
  const group = (sessions: Partial<SessionRowVM>[]): SessionGroup => ({
    projectId: 'p1',
    projectName: 'P',
    projectColor: '#111',
    isActive: false,
    groups: [],
    ungrouped: sessions.map((s, i) => ({
      id: `s${i}`,
      title: `s${i}`,
      color: '#888',
      isAgent: false,
      statusKind: 'unknown' as const,
      stateLabel: 'Unknown',
      unread: false,
      usesContext: false,
      ...s
    }))
  })

  // Restored from before the working badge: the original a–f matrix. It pins the row-glyph
  // PRECEDENCE (attention beats unread, a working session is not yet unread) across both
  // ungrouped and grouped sessions, which the narrower fixtures below do not reach. The working
  // count is asserted alongside it rather than replacing it.
  it('counts attention and unread across ungrouped and grouped sessions', () => {
    const proj: ProjectInput[] = [
      {
        id: 'p1',
        name: 'P1',
        color: '#123',
        nodes: [
          node('g1', { kind: 'group', title: 'G', color: '#abc' }),
          node('a'), // waiting → attention
          node('b', { parentId: 'g1' }), // blocked → attention
          node('c'), // done + unread → unread ('done' is not attention; unread carries the signal)
          node('d'), // unknown + unread → unread (state lost, unread persisted)
          node('e'), // working + unread → NOT counted (mirrors the row glyph precedence)
          node('f') // plain unknown → neither
        ]
      }
    ]
    const status: Record<string, AgentNodeStatus> = {
      a: { unread: false, state: 'waiting' },
      b: { unread: true, state: 'blocked' }, // attention wins over unread
      c: { unread: true, state: 'done' },
      d: { unread: true },
      e: { unread: true, state: 'working' }
    }
    const [g] = buildSessionList(proj, null, 'p1', lookupFromMap(status), '')
    // `e` is the load-bearing one: it is the single working session AND carries an unread mark,
    // so it must land in `working` and NOT in `unread`. `c` (done+unread) now counts as unread,
    // not attention — the user's call: unread already signals "there's something new here".
    expect(projectSignalCounts(g)).toEqual({ attention: 2, unread: 2, working: 1 })
  })

  it('returns zeros for a quiet project', () => {
    const [g] = buildSessionList(
      [{ id: 'p1', name: 'P1', color: '#123', nodes: [node('x')] }],
      null,
      'p1',
      lookupFromMap({}),
      ''
    )
    expect(projectSignalCounts(g)).toEqual({ attention: 0, unread: 0, working: 0 })
  })

  it('counts working sessions alongside attention/unread', () => {
    const g = group([
      { statusKind: 'working' },
      { statusKind: 'working' },
      { statusKind: 'attention' },
      { statusKind: 'unknown' }
    ])
    expect(projectSignalCounts(g)).toEqual({ attention: 1, unread: 0, working: 2 })
  })

  it('workflow attention wins over unread when nothing is running', () => {
    const g = group([{ statusKind: 'unknown' }, { statusKind: 'attention', unread: true }])
    expect(projectSignalCounts(g)).toEqual({ attention: 1, unread: 0, working: 0 })
  })

  it('drives through buildSessionList: counts grouped sessions, attention wins over unread, working is not double-counted as unread', () => {
    const proj: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [
          node('g1', { kind: 'group', title: 'Frontend', color: '#abc' }),
          node('a1', { agentId: 'claude', parentId: 'g1' }), // attention + unread -> attention only
          node('a2', { agentId: 'claude', parentId: 'g1' }), // working + unread -> working only
          node('t1') // ungrouped, unknown
        ]
      }
    ]
    const status: Record<string, AgentNodeStatus> = {
      a1: { unread: true, state: 'blocked', agentId: 'claude', session: 'blocked task', sessionId: 'sess-a1' },
      a2: { unread: true, state: 'working', agentId: 'claude', session: 'working task', sessionId: 'sess-a2' }
    }
    const [p1] = buildSessionList(proj, null, 'p1', lookupFromMap(status), '')
    expect(p1.groups[0].sessions.map((s) => s.id)).toEqual(['a1', 'a2']) // sanity: sessions really live under group.groups
    expect(projectSignalCounts(p1)).toEqual({ attention: 1, unread: 0, working: 1 })
  })
})

describe('groupSignalCounts', () => {
  // One frame holding a nested frame, so the subtree walk is exercised rather than assumed:
  // g1 { a1 blocked, g2 { c1 working } } plus an ungrouped working session in the project.
  const proj: ProjectInput[] = [
    {
      id: 'p1',
      name: 'Alpha',
      color: '#111',
      nodes: [
        node('g1', { kind: 'group', title: 'Team A', color: '#abc' }),
        node('g2', { kind: 'group', title: 'Sub', color: '#abc', parentId: 'g1' }),
        node('a1', { agentId: 'claude', parentId: 'g1' }),
        node('c1', { agentId: 'claude', parentId: 'g2' }),
        node('t1', { agentId: 'claude' })
      ]
    }
  ]
  const status: Record<string, AgentNodeStatus> = {
    a1: { unread: true, state: 'blocked' }, // attention wins over unread
    c1: { unread: true, state: 'working' }, // working is not counted as unread
    t1: { unread: false, state: 'working' } // outside the frame entirely
  }

  it('counts the frame whole subtree, nested frames included', () => {
    const [g] = buildSessionList(proj, null, 'p1', lookupFromMap(status), '')
    expect(groupSignalCounts(g.groups[0])).toEqual({ attention: 1, unread: 0, working: 1 })
  })

  it('counts only its own subtree, not the rest of the project', () => {
    const [g] = buildSessionList(proj, null, 'p1', lookupFromMap(status), '')
    // The inner frame sees only c1; the ungrouped t1 belongs to no frame and is the difference
    // between the frame totals and the project total.
    expect(groupSignalCounts(g.groups[0].children[0])).toEqual({
      attention: 0,
      unread: 0,
      working: 1
    })
    expect(projectSignalCounts(g)).toEqual({ attention: 1, unread: 0, working: 2 })
  })

  it('counts a parent with a working background subagent as running in the header badges', () => {
    const quiet: ProjectInput[] = [
      { id: 'p1', name: 'Alpha', color: '#111', nodes: [node('x', { agentId: 'claude' })] }
    ]
    const st = lookupFromMap({ x: { unread: false, state: 'done', lastEventAt: 5 } })
    const [before] = buildSessionList(quiet, null, 'p1', st, '')
    expect(before.ungrouped[0].statusKind).toBe('done')
    const [after] = buildSessionList(quiet, null, 'p1', st, '', fanoutOf('x'))
    expect(after.ungrouped[0].statusKind).toBe('working')
    expect(projectSignalCounts(after)).toEqual({ attention: 0, unread: 0, working: 1 })
  })

  it('asks the lookup per row with its project and current agent session, in a frame or not', () => {
    const framed: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [node('g', { kind: 'group', title: 'Frame' }), node('in', { parentId: 'g' }), node('out')]
      }
    ]
    const st = lookupFromMap({
      in: { unread: false, state: 'done', sessionId: 'sess-in' },
      out: { unread: false, state: 'done', sessionId: 'sess-out' }
    })
    const calls: [string, string, string | undefined][] = []
    buildSessionList(framed, null, 'p1', st, '', (p, n, sid) => {
      calls.push([p, n, sid])
      return false
    })
    // The session id is what keeps a card left by an earlier CLI in the pane from lifting the row.
    expect(calls).toContainEqual(['p1', 'in', 'sess-in'])
    expect(calls).toContainEqual(['p1', 'out', 'sess-out'])
  })

  it('is zero for a frame with nothing running or waiting', () => {
    const quiet: ProjectInput[] = [
      {
        id: 'p1',
        name: 'Alpha',
        color: '#111',
        nodes: [node('g1', { kind: 'group', title: 'Team A', color: '#abc' }), node('x', { parentId: 'g1' })]
      }
    ]
    // The absence of a working badge is what tells the user the task is waiting for them, so a
    // quiet frame must report zeros rather than anything the header could render.
    const [g] = buildSessionList(quiet, null, 'p1', lookupFromMap({}), '')
    expect(groupSignalCounts(g.groups[0])).toEqual({ attention: 0, unread: 0, working: 0 })
  })

  it('counts the rows the sidebar is showing, so an active filter narrows it', () => {
    const [g] = buildSessionList(proj, null, 'p1', lookupFromMap(status), 'c1')
    // a1 is filtered out of the tree, so the badge must not claim an attention the user cannot
    // see or click — the same rule the project badge already follows.
    expect(groupSignalCounts(g.groups[0])).toEqual({ attention: 0, unread: 0, working: 1 })
  })
})

describe('buildStatusList', () => {
  // Two projects, sessions in various states spread across them.
  const status: Record<string, AgentNodeStatus> = {
    a1: { unread: false, state: 'waiting', lastEventAt: 100 }, // attention, oldest
    a2: { unread: false, state: 'blocked', lastEventAt: 300 }, // attention, newest
    d1: { unread: false, state: 'done', lastEventAt: 200 }, // completed + READ turn → Idle
    w1: { unread: false, state: 'working', lastEventAt: 400 }, // working
    i1: { unread: false } // unknown (no state or transition time)
  }
  const proj: ProjectInput[] = [
    {
      id: 'p1',
      name: 'Alpha',
      color: '#111',
      cwd: '/a',
      nodes: [node('a1', { title: 'zebra' }), node('d1', { title: 'apple' }), node('i1', { title: 'unknown1' })]
    },
    {
      id: 'p2',
      name: 'Beta',
      color: '#222',
      nodes: [node('a2', { title: 'mid' }), node('w1', { title: 'runner' }), node('s1', { kind: 'sticky' })]
    }
  ]

  it('moves a parent with a working background subagent from Idle to Running', () => {
    // d1's own turn ended and was read (Idle); its subagent is still working.
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '', fanoutOf('d1'))
    const running = sections.find((s) => s.kind === 'working')!
    expect(running.rows.map((r) => r.id).sort()).toEqual(['d1', 'w1'])
    expect(running.rows.find((r) => r.id === 'd1')!.stateLabel).toBe('Running')
    const idleIds = sections.find((s) => s.kind === 'idle')?.rows.map((r) => r.id) ?? []
    expect(idleIds).not.toContain('d1')
  })

  it('an unread parent stays under Unread until it has been read, then reads Running', () => {
    // Its own turn ended with a result the user has not seen: the Unread row and badge keep that.
    const unread = { ...status, d1: { ...status.d1, unread: true } }
    const before = buildStatusList(proj, null, 'p1', lookupFromMap(unread), '', fanoutOf('d1'))
    expect(before.find((s) => s.kind === 'unread')!.rows.map((r) => r.id)).toContain('d1')
    const runningIds = before.find((s) => s.kind === 'working')?.rows.map((r) => r.id) ?? []
    expect(runningIds).not.toContain('d1')
    // Read (the user opened it): Running while the subagents work.
    const after = buildStatusList(proj, null, 'p1', lookupFromMap(status), '', fanoutOf('d1'))
    expect(after.find((s) => s.kind === 'working')!.rows.map((r) => r.id)).toContain('d1')
  })

  it("shows no age for a row lifted to Running: its clock is its finished turn's", () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '', fanoutOf('d1'))
    const d1 = sections.find((s) => s.kind === 'working')!.rows.find((r) => r.id === 'd1')!
    expect(d1.statusUpdatedAt).toBeUndefined()
    expect(d1.statusClock).toBeUndefined()
    // A session that is itself working keeps its own clock.
    const w1 = sections.find((s) => s.kind === 'working')!.rows.find((r) => r.id === 'w1')!
    expect(w1.statusUpdatedAt).toBe(400)
  })

  it('asks the lookup with the row project and its current agent session', () => {
    const calls: [string, string, string | undefined][] = []
    const withSession = { ...status, d1: { ...status.d1, sessionId: 'sess-d1' } }
    buildStatusList(proj, null, 'p1', lookupFromMap(withSession), '', (p, n, sid) => {
      calls.push([p, n, sid])
      return false
    })
    expect(calls).toContainEqual(['p1', 'd1', 'sess-d1'])
    expect(calls).toContainEqual(['p2', 'w1', undefined])
  })

  it('lifts a live node no project has saved yet, asked with the active project', () => {
    // A node just created on the active canvas: in `liveActiveNodes`, in no project's stored nodes.
    const live = [node('fresh', { title: 'fresh', agentId: 'claude' })]
    const st = lookupFromMap({ ...status, fresh: { unread: false, state: 'done', sessionId: 'sess-fresh' } })
    const calls: [string, string, string | undefined][] = []
    const sections = buildStatusList(proj, live, 'p2', st, '', (p, n, sid) => {
      calls.push([p, n, sid])
      return n === 'fresh'
    })
    expect(calls).toContainEqual(['p2', 'fresh', 'sess-fresh'])
    expect(sections.find((s) => s.kind === 'working')!.rows.map((r) => r.id)).toContain('fresh')
  })

  it('does not lift a row last seen asking the user before a reload', () => {
    // After a reload the host replays the running subagent cards, but the session's own state is
    // unknown until its next hook. One whose last event was an approval is most likely still
    // waiting: it keeps its Unknown row and its "seen" clock instead of reading Running.
    const asked = (state: 'blocked' | 'waiting'): Record<string, AgentNodeStatus> => ({
      ...status,
      i1: { unread: false, lastSeen: { at: 50, state, restored: true } }
    })
    for (const state of ['blocked', 'waiting'] as const) {
      const sections = buildStatusList(proj, null, 'p1', lookupFromMap(asked(state)), '', fanoutOf('i1'))
      const row = sections.find((s) => s.kind === 'unknown')!.rows.find((r) => r.id === 'i1')!
      expect(row.statusClock).toBe('restored')
      expect(row.lastSeenState).toBe(state)
      expect(row.statusUpdatedAt).toBe(50)
    }
    // Last seen finished (the reported case, after a reload): Running while its subagents work.
    const finished: Record<string, AgentNodeStatus> = {
      ...status,
      i1: { unread: false, lastSeen: { at: 50, state: 'done', restored: true } }
    }
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(finished), '', fanoutOf('i1'))
    expect(sections.find((s) => s.kind === 'working')!.rows.map((r) => r.id)).toContain('i1')
  })

  it('does not lift a session whose CLI is known to be gone', () => {
    // Subagents run inside the parent's process. A card still working under a session we exited,
    // that announced its exit or that was seen dead can only be a lost end.
    const gone: Partial<AgentNodeStatus>[] = [
      { dropped: true },
      { hibernated: true },
      { paused: true },
      { sessionEnded: true }
    ]
    for (const fact of gone) {
      const st = { ...status, d1: { ...status.d1, ...fact } }
      const sections = buildStatusList(proj, null, 'p1', lookupFromMap(st), '', fanoutOf('d1'))
      const idle = sections.find((s) => s.kind === 'idle')!.rows.find((r) => r.id === 'd1')
      expect(idle, JSON.stringify(fact)).toBeDefined()
      // Not lifted, so it keeps the clock of its finished turn.
      expect(idle!.statusUpdatedAt).toBe(200)
    }
  })

  it('never lifts a parent that needs the user out of Need attention', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '', fanoutOf('a1'))
    expect(sections.find((s) => s.kind === 'attention')!.rows.map((r) => r.id)).toContain('a1')
  })

  it('groups by status in the fixed order attention → unread → working → idle → unknown', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '')
    expect(sections.map((s) => s.kind)).toEqual([
      'attention',
      'unread',
      'working',
      'idle',
      'unknown'
    ])
  })

  it('flattens across projects and tags each row with its project', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '')
    const attention = sections.find((s) => s.kind === 'attention')!
    expect(attention.rows.map((r) => r.id).sort()).toEqual(['a1', 'a2'])
    expect(sections.find((s) => s.kind === 'idle')!.rows.map((r) => r.id)).toEqual(['d1'])
    const a1 = attention.rows.find((r) => r.id === 'a1')!
    expect(a1.projectId).toBe('p1')
    expect(a1.projectName).toBe('Alpha')
    expect(a1.projectColor).toBe('#111')
    expect(a1.statusUpdatedAt).toBe(100)
    const a2 = attention.rows.find((r) => r.id === 'a2')!
    expect(a2.projectId).toBe('p2')
  })

  it('sorts rows within a section by descending state-change time', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '')
    // a2 (300) before a1 (100); d1 (read + done) sits in Idle, not between them.
    expect(sections.find((s) => s.kind === 'attention')!.rows.map((r) => r.id)).toEqual([
      'a2',
      'a1'
    ])
    expect(sections.find((s) => s.kind === 'idle')!.rows.map((r) => r.id)).toEqual(['d1'])
  })

  it('keeps only terminal nodes (drops stickies/editors)', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '')
    const ids = sections.flatMap((s) => s.rows.map((r) => r.id))
    expect(ids).not.toContain('s1')
  })

  it('uses live nodes for the active project', () => {
    const live = [node('a1', { title: 'renamed live', agentId: 'claude' })]
    const sections = buildStatusList(proj, live, 'p1', lookupFromMap(status), '')
    const a1 = sections.flatMap((s) => s.rows).find((r) => r.id === 'a1')!
    expect(a1.title).toBe('renamed live')
  })

  it('keeps empty sections while filtering rows by title/session', () => {
    // 'runner' only matches w1 (working)
    const filtered = buildStatusList(proj, null, 'p1', lookupFromMap(status), 'runner')
    expect(filtered.map((s) => s.kind)).toEqual([
      'attention',
      'unread',
      'working',
      'idle',
      'unknown'
    ])
    expect(filtered.find((s) => s.kind === 'working')!.rows.map((r) => r.id)).toEqual(['w1'])
    expect(filtered.filter((s) => s.kind !== 'working').every((s) => s.rows.length === 0)).toBe(true)
  })

  it('returns every section even when some headers have no sessions', () => {
    // Waiting → attention, read-done → Idle; unread/working/unknown stay present and empty.
    const onlyTwo: ProjectInput[] = [
      { id: 'p1', name: 'Alpha', color: '#111', nodes: [node('a1'), node('d1')] }
    ]
    const two: Record<string, AgentNodeStatus> = { a1: { unread: false, state: 'waiting' }, d1: { unread: false, state: 'done' } }
    const sections = buildStatusList(onlyTwo, null, 'p1', lookupFromMap(two), '')
    expect(sections.map((s) => s.kind)).toEqual([
      'attention',
      'unread',
      'working',
      'idle',
      'unknown'
    ])
    expect(sections.find((s) => s.kind === 'attention')!.rows.map((row) => row.id)).toEqual(['a1'])
    expect(sections.find((s) => s.kind === 'idle')!.rows.map((row) => row.id)).toEqual(['d1'])
    expect(sections.find((s) => s.kind === 'unread')!.rows).toEqual([])
    expect(sections.find((s) => s.kind === 'working')!.rows).toEqual([])
    expect(sections.find((s) => s.kind === 'unknown')!.rows).toEqual([])
  })

  it('collects unlooked-at sessions into the Unread section — but a live turn stays in Running', () => {
    const glowing: Record<string, AgentNodeStatus> = {
      d1: { unread: true, state: 'done' }, // finished + unread → Unread
      i1: { unread: true }, // no state + unread → Unread
      w1: { unread: true, state: 'working' } // actively working → Running (working wins over unread)
    }
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(glowing), '')
    const unread = sections.find((s) => s.kind === 'unread')!
    expect(unread.label).toBe('Unread')
    expect(unread.rows.map((r) => r.id).sort()).toEqual(['d1', 'i1'])
    expect(unread.rows.every((r) => r.unread)).toBe(true)
    // A live turn is Running even when flagged unread — consistent with the project-mode glyph.
    expect(sections.find((s) => s.kind === 'working')!.rows.map((r) => r.id)).toEqual(['w1'])
    // Nothing left over in Idle: both settled sessions were unread, so both are in Unread.
    expect(sections.find((s) => s.kind === 'idle')!.rows).toEqual([])
    expect(sections.find((s) => s.kind === 'attention')!.rows).toEqual([])
  })

  it('falls through to Unknown when no live state is known', () => {
    const sections = buildStatusList(proj, null, 'p1', lookupFromMap(status), '')
    const unknown = sections.find((s) => s.kind === 'unknown')!
    expect(unknown.label).toBe('Unknown')
    expect(unknown.rows.map((r) => r.id)).toEqual(['i1'])
  })

  it('never emits a node twice during a cross-project switch window', () => {
    // Simulates the duplication bug: `activeProjectId` has already flipped to p2 (the focus
    // target), but `liveActiveNodes` still holds p1's nodes (React Flow hasn't flushed yet).
    // The naive "active = liveActiveNodes" read tagged the stale nodes with p2 while p1's
    // just-committed p.nodes emitted them again — same node under two project tags.
    const p1Nodes = [node('a1', { title: 'Align to Grid', agentId: 'claude' })]
    const proj2: ProjectInput[] = [
      { id: 'p1', name: 'nodeterm', color: '#111', nodes: p1Nodes },
      { id: 'p2', name: 'ImmyBot', color: '#222', nodes: [node('b1', { title: 'other' })] }
    ]
    // activeProjectId is now p2, but liveActiveNodes still carries p1's a1 (stale window).
    const sections = buildStatusList(proj2, p1Nodes, 'p2', lookupFromMap({ a1: { unread: false } }), '')
    const allRows = sections.flatMap((s) => s.rows)
    // a1 appears exactly once…
    expect(allRows.filter((r) => r.id === 'a1')).toHaveLength(1)
    // …owned by its real project (p1), NOT mis-tagged as p2.
    expect(allRows.find((r) => r.id === 'a1')!.projectId).toBe('p1')
  })
})

describe('sidebar filter matches the PROJECT itself (issue #543)', () => {
  const proj = (): ProjectInput[] => [
    {
      id: 'p1',
      name: 'dot-github',
      color: '#111',
      cwd: '/repos/dot-github',
      // The reported case: a project with no sessions at all could not survive ANY filter.
      nodes: [node('g1', { kind: 'group', title: 'Frame' })]
    },
    {
      id: 'p2',
      name: 'Website',
      color: '#222',
      cwd: '/repos/website',
      nodes: [
        node('t1', { title: 'build' }),
        node('t2', { title: 'deploy', parentId: 'gw' }),
        node('gw', { kind: 'group', title: 'Ops' })
      ]
    }
  ]

  it('keeps a session-less project that the needle NAMES, and drops the others', () => {
    const filtered = buildSessionList(proj(), null, 'p2', lookupFromMap({}), 'dot-github')
    expect(filtered.map((g) => g.projectId)).toEqual(['p1'])
    // Shown whole: an empty frame stays, exactly as it does unfiltered.
    expect(filtered[0].groups.map((b) => b.id)).toEqual(['g1'])
  })

  it('matches the project cwd too — the identity the row tooltip already shows', () => {
    const filtered = buildSessionList(proj(), null, 'p1', lookupFromMap({}), '/repos/website')
    expect(filtered.map((g) => g.projectId)).toEqual(['p2'])
  })

  it('a project matched by name comes back with ALL of its sessions, not just matching ones', () => {
    const filtered = buildSessionList(proj(), null, 'p1', lookupFromMap({}), 'website')
    expect(filtered.map((g) => g.projectId)).toEqual(['p2'])
    expect(filtered[0].ungrouped.map((s) => s.id)).toEqual(['t1'])
    expect(filtered[0].groups[0].sessions.map((s) => s.id)).toEqual(['t2'])
  })

  it('a session-level needle still narrows inside projects it does not name', () => {
    const filtered = buildSessionList(proj(), null, 'p1', lookupFromMap({}), 'deploy')
    expect(filtered.map((g) => g.projectId)).toEqual(['p2'])
    expect(filtered[0].ungrouped).toEqual([])
    expect(filtered[0].groups[0].sessions.map((s) => s.id)).toEqual(['t2'])
  })

  it('status mode keeps every row of a project the needle names (same rule, per row)', () => {
    const sections = buildStatusList(proj(), null, 'p1', lookupFromMap({}), 'website')
    const ids = sections.flatMap((s) => s.rows.map((r) => r.id))
    expect(ids.sort()).toEqual(['t1', 't2'])
  })

  it('status mode still narrows by row for projects the needle does not name', () => {
    const sections = buildStatusList(proj(), null, 'p1', lookupFromMap({}), 'deploy')
    expect(sections.flatMap((s) => s.rows.map((r) => r.id))).toEqual(['t2'])
  })

  it('an unfiltered list is untouched by the project rule', () => {
    const unfiltered = buildSessionList(proj(), null, 'p1', lookupFromMap({}), '')
    expect(unfiltered.map((g) => g.projectId)).toEqual(['p1', 'p2'])
  })
})

describe('a node id shared by two projects (bug D)', () => {
  // The field shape: a handed-off SSH project (closed in the field; a local session, so the default
  // store) and the team tab now serving the same canvas (a relay session with its own store) hold
  // the SAME node id. Each row must read its own project's answer, never the other project's.
  const SSH = 'project-ssh-handed-off'
  const TEAM = 'project-team-tab'
  const NODE = 'term-shared-node'
  const ssh: ProjectInput = { id: SSH, name: 'ssh', color: '#111', nodes: [node(NODE, { agentId: 'claude' })] }
  const team: ProjectInput = { id: TEAM, name: 'team', color: '#222', nodes: [node(NODE, { agentId: 'claude' })] }
  const lookup: AgentStatusLookup = (projectId, nodeId) => {
    if (nodeId !== NODE) return undefined
    if (projectId === SSH) return { unread: false, state: 'done' }
    if (projectId === TEAM) return { unread: false, state: 'working' }
    return undefined
  }
  const rowFor = (projectId: string, nodeId: string): SessionRowVM => {
    const group = buildSessionList([ssh, team], null, TEAM, lookup, '').find((g) => g.projectId === projectId)
    const row = group?.ungrouped.find((r) => r.id === nodeId)
    expect(row, `${projectId}/${nodeId}`).toBeDefined()
    return row!
  }

  it('a shared node id resolves per project', () => {
    expect(rowFor(TEAM, NODE).statusKind).toBe('working')
    expect(rowFor(SSH, NODE).statusKind).not.toBe('working')
    expect(rowFor(SSH, NODE).statusKind).toBe('done')
    // Status mode asks the lookup with the row's own project too (the sidebar passes only the open
    // projects, so the closed SSH project is not in it).
    const working = buildStatusList([team], null, TEAM, lookup, '').find((s) => s.kind === 'working')!
    expect(working.rows.map((r) => [r.projectId, r.id])).toEqual([[TEAM, NODE]])
  })
})

describe('the sidebar chain: card store → signature → lookup → status list', () => {
  it('goes Idle → Running when a subagent starts and back to Idle when the last one ends', () => {
    useAgentNodes.setState({ byId: {} })
    const proj: ProjectInput[] = [{ id: 'p1', name: 'Alpha', color: '#111', nodes: [node('n1')] }]
    const st = lookupFromMap({ n1: { unread: false, state: 'done', sessionId: 's1', lastEventAt: 1 } })
    // What SessionsSidebar does: a signature of the live card map, parsed into the lookup.
    const sectionOf = (): string | undefined => {
      const fanout = parseWorkingFanoutSig(workingFanoutSigOf(useAgentNodes.getState().byId))
      const sections = buildStatusList(proj, null, 'p1', st, '', (_p, n, sid) => fanoutWorksFor(fanout, n, sid))
      return sections.find((sec) => sec.rows.some((r) => r.id === 'n1'))?.kind
    }
    expect(sectionOf()).toBe('idle')
    useAgentNodes.getState().start('c1', { parentNodeId: 'n1', sessionId: 's1' })
    useAgentNodes.getState().start('c2', { parentNodeId: 'n1', sessionId: 's1' })
    expect(sectionOf()).toBe('working')
    useAgentNodes.getState().finish('c1', {})
    expect(sectionOf()).toBe('working')
    useAgentNodes.getState().finish('c2', {})
    expect(sectionOf()).toBe('idle')
    useAgentNodes.setState({ byId: {} })
  })
})

describe('what releases a row lifted to Running: real events, real stores', () => {
  // The risk of the lift is a session that reads Running for good. Every way a working card ends or
  // goes is driven here through the reducer the app runs (`applyAgentEvent`) and the same chain the
  // sidebar runs, so "which event clears it" is pinned and not only described.
  const N = 'lifted-parent'
  const proj: ProjectInput[] = [
    { id: 'p1', name: 'Alpha', color: '#111', nodes: [node(N, { agentId: 'claude' })] }
  ]
  let status: ReturnType<typeof createAgentStatusSession>['store']
  const resetCards = (): void =>
    useAgentNodes.setState({ byId: {}, activityById: {}, lastActivityAt: {}, expanded: {}, autoHideFinished: false })

  const apply = (e: Partial<NormalizedAgentEvent>): void => {
    applyAgentEvent(status, useAgentNodes, { nodeId: N, agentId: 'claude', kind: 'state', ...e }, {
      observationRemote: false
    })
  }
  const sectionOf = (): string | undefined => {
    const fanout = parseWorkingFanoutSig(workingFanoutSigOf(useAgentNodes.getState().byId))
    const sections = buildStatusList(
      proj,
      null,
      'p1',
      (_p, id) => status.getState().byId[id],
      '',
      (_p, n, sid) => fanoutWorksFor(fanout, n, sid)
    )
    return sections.find((sec) => sec.rows.some((r) => r.id === N))?.kind
  }
  /** A turn that launched one background subagent and ended while it runs. */
  const fanOutThenStop = (): void => {
    apply({ sessionId: 's1', state: 'working', newTurn: true })
    apply({ sessionId: 's1', kind: 'subagent-start', toolUseId: 'c1', subagentType: 'general-purpose' })
    apply({ sessionId: 's1', state: 'done' })
  }

  beforeEach(() => {
    status = createAgentStatusSession(undefined).store
    resetCards()
  })
  afterEach(resetCards)

  it('the subagent end releases it', () => {
    fanOutThenStop()
    expect(sectionOf()).toBe('working')
    apply({ sessionId: 's1', kind: 'subagent-end', toolUseId: 'c1' })
    expect(sectionOf()).toBe('idle')
  })

  it('the stale sweep releases it when the end never arrives', () => {
    fanOutThenStop()
    const startedAt = useAgentNodes.getState().byId['c1'].startedAt
    useAgentNodes.getState().sweepStaleWorking(startedAt + WORKING_STALE_MS - 1)
    expect(sectionOf()).toBe('working')
    useAgentNodes.getState().sweepStaleWorking(startedAt + WORKING_STALE_MS + 1)
    expect(sectionOf()).toBe('idle')
  })

  it('streamed output keeps it Running past the window, counted from the last chunk', () => {
    fanOutThenStop()
    const startedAt = useAgentNodes.getState().byId['c1'].startedAt
    const lastChunk = startedAt + WORKING_STALE_MS
    useAgentNodes.setState({ lastActivityAt: { c1: lastChunk } })
    useAgentNodes.getState().sweepStaleWorking(lastChunk + WORKING_STALE_MS - 1)
    expect(sectionOf()).toBe('working')
    useAgentNodes.getState().sweepStaleWorking(lastChunk + WORKING_STALE_MS + 1)
    expect(sectionOf()).toBe('idle')
  })

  it('the session end releases it at once', () => {
    fanOutThenStop()
    apply({ sessionId: 's1', kind: 'session', sessionPhase: 'end' })
    expect(useAgentNodes.getState().byId['c1']).toBeUndefined()
    expect(sectionOf()).toBe('unknown')
  })

  it('a new CLI in the same pane does not inherit it, even with no SessionEnd in between', () => {
    fanOutThenStop()
    apply({ sessionId: 's2', kind: 'session', sessionPhase: 'start' })
    // The old card is still in the store (nothing ended it), but it is not this session's work.
    expect(useAgentNodes.getState().byId['c1']?.state).toBe('working')
    expect(sectionOf()).toBe('unknown')
    apply({ sessionId: 's2', state: 'done' })
    expect(sectionOf()).toBe('idle')
  })

  it('a CLI seen dead in its pane releases it at once, and a cleared alarm lifts it again', () => {
    fanOutThenStop()
    expect(sectionOf()).toBe('working')
    // The liveness check found a bare shell where the agent was (the DROPPED chip on the node).
    status.getState().setDropped(N, true)
    expect(useAgentNodes.getState().byId['c1']?.state).toBe('working')
    expect(sectionOf()).toBe('idle')
    status.getState().setDropped(N, false)
    expect(sectionOf()).toBe('working')
  })

  it('a paused or hibernated session is not held Running by the cards it left', () => {
    fanOutThenStop()
    status.getState().setPaused(N, true)
    expect(sectionOf()).toBe('idle')
    status.getState().setPaused(N, false)
    status.getState().setHibernated(N, true)
    expect(sectionOf()).toBe('idle')
  })

  it('a question from the parent wins while the subagent runs, and the row is Running again once answered', () => {
    fanOutThenStop()
    apply({ sessionId: 's1', state: 'blocked' })
    expect(sectionOf()).toBe('attention')
    apply({ sessionId: 's1', state: 'waiting' })
    expect(sectionOf()).toBe('attention')
    apply({ sessionId: 's1', state: 'done' })
    expect(sectionOf()).toBe('working')
  })
})
