import { describe, expect, it } from 'vitest'
import type { AgentNodeStatus } from '../state/agentStatus'
import { cardBadge } from './kanbanStatusChips'
import { swimlaneOrder, swimlaneRank, type SwimlaneOrderInput } from './swimlaneOrder'

const lane = (statuses: Array<Record<string, unknown> | undefined>, kind = 'terminal'): SwimlaneOrderInput => ({
  sessions: statuses.map((_, i) => ({ id: `n${i}`, kind })),
  statusById: Object.fromEntries(statuses.map((s, i) => [`n${i}`, s])) as SwimlaneOrderInput['statusById']
})
const attention = lane([{ state: 'blocked' }])
const unread = lane([{ state: 'done', unread: true }])
const running = lane([{ state: 'working' }])
const idle = lane([{ state: 'done', unread: false }])
const unknown = lane([undefined])
const empty = lane([])

describe('swimlaneOrder', () => {
  it('ranks lanes in the app-wide status order, empty lanes last', () => {
    expect(swimlaneOrder([empty, unknown, idle, running, unread, attention])).toEqual([5, 4, 3, 2, 1, 0])
  })

  it('puts a question before a finished turn nobody has looked at, whatever their clocks say', () => {
    const olderUnread = lane([{ state: 'done', unread: true, lastEventAt: 1 }])
    const newerQuestion = lane([{ state: 'waiting', lastEventAt: 9 }])
    expect(swimlaneOrder([olderUnread, newerQuestion])).toEqual([1, 0])
  })

  it('ranks a lane as its most urgent session', () => {
    expect(swimlaneRank(lane([{ state: 'done' }, { state: 'working' }, { state: 'waiting' }]))).toBe(swimlaneRank(attention))
  })

  it('a session that died unannounced needs the user', () => {
    expect(swimlaneRank(lane([{ state: 'done', dropped: true }]))).toBe(swimlaneRank(attention))
  })

  it('a sticky note never ranks a lane by a status', () => {
    expect(swimlaneRank(lane([{ state: 'working' }], 'sticky'))).toBe(swimlaneRank(unknown))
  })

  it('ranks a lane by the facts its card badges show, for every mix of them', () => {
    const states = [undefined, 'working', 'waiting', 'blocked', 'done'] as const
    const flags = [false, true]
    for (const state of states) {
      for (const unread of flags) {
        for (const dropped of flags) {
          for (const paused of flags) {
            for (const hibernated of flags) {
              const status = { state, unread, dropped, paused, hibernated }
              const badge = cardBadge('terminal', status as AgentNodeStatus)
              const rank = swimlaneRank(lane([status]))
              const said = JSON.stringify(status)
              expect(rank === swimlaneRank(attention), said).toBe(badge === 'needs' || badge === 'dropped')
              expect(rank === swimlaneRank(running), said).toBe(badge === 'running')
            }
          }
        }
      }
    }
  })

  it('breaks ties by tab order only: neither a clock nor a count moves a lane', () => {
    const one = lane([{ state: 'working', lastEventAt: 9 }])
    const three = lane([{ state: 'working', lastEventAt: 1 }, { state: 'working' }, { state: 'working' }])
    expect(swimlaneOrder([one, three])).toEqual([0, 1])
    expect(swimlaneOrder([three, one])).toEqual([0, 1])
  })
})
