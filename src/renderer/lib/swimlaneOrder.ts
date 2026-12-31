import type { AgentNodeStatus } from '../state/agentStatus'
import { STATUS_GROUP_ORDER, sessionStatusGroup, sessionStatusKind } from './sessionList'

/**
 * Lane order of the all-projects board in "Sort: Priority".
 *
 * A lane ranks as its most urgent session, and "urgent" is the app's ONE status order
 * (`STATUS_GROUP_ORDER`: attention, unread, running, idle, unknown). A lane with no sessions is
 * last.
 *
 * The rank reads the facts the card badges in the lane read (`cardBadge`), so a lane is among the
 * "needs you" ones exactly when a card in it says NEEDS YOU or DROPPED, and among the running ones
 * only with a RUNNING card. The sessions sidebar knows one thing more: it lists a session whose
 * turn ended while its background subagents still work under Running. Neither the badge nor this
 * order does. Teach the board that rule in both places or in neither, or a lane climbs for a
 * reason no card in it shows.
 *
 * Ties keep the TAB order, a fixed key, on purpose. A clock or a count (the last event, the last
 * board edit, how many agents run) moves a lane whose rank did not change: dragging a card, or a
 * second agent starting, would pull the lane out from under the user's pointer.
 *
 * Which COLUMN a card sits in is not read: a column's name is the user's own text, and a plain
 * terminal filed under "In Progress" is not a running agent.
 */
export interface SwimlaneOrderInput {
  sessions: ReadonlyArray<{ id: string; kind: string }>
  statusById: Readonly<
    Record<string, Pick<AgentNodeStatus, 'state' | 'unread'> & { dropped?: AgentNodeStatus['dropped'] } | undefined>
  >
}

export function swimlaneRank({ sessions, statusById }: SwimlaneOrderInput): number {
  let rank = sessions.length ? STATUS_GROUP_ORDER.indexOf('unknown') : STATUS_GROUP_ORDER.length
  for (const s of sessions) {
    const status = s.kind === 'sticky' ? undefined : statusById[s.id]
    if (!status) continue
    // A dropped CLI died without saying so; its `done` is stale, and the user has to act.
    const group = status.dropped
      ? 'attention'
      : sessionStatusGroup(sessionStatusKind(status.state), !!status.unread)
    rank = Math.min(rank, STATUS_GROUP_ORDER.indexOf(group))
  }
  return rank
}

/** Indexes into `lanes` (which is in tab order), in the order the board shows them. */
export function swimlaneOrder(lanes: readonly SwimlaneOrderInput[]): number[] {
  const ranks = lanes.map(swimlaneRank)
  return lanes.map((_, i) => i).sort((a, b) => ranks[a] - ranks[b] || a - b)
}
