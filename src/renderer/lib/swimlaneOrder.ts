import type { AgentNodeStatus } from '../state/agentStatus'
import { STATUS_GROUP_ORDER, sessionStatusGroup, sessionStatusKind } from './sessionList'

/**
 * Lane order of the all-projects board in "Sort: Priority".
 *
 * A lane ranks as its most urgent session, and "urgent" is the app's ONE status order
 * (`STATUS_GROUP_ORDER`: attention, unread, running, idle, unknown), so this board can never
 * disagree with the sessions sidebar about the same session. A lane with no sessions is last.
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
