import { describe, expect, it } from 'vitest'
import {
  fanoutStillWorking,
  fanoutWorksFor,
  parseWorkingFanoutSig,
  workingFanoutSig,
  workingFanoutSigOf
} from './completionAlert'
import { useAgentNodes } from '../state/agentNodes'
import { WORKING_STALE_MS } from '@shared/agents/stale'

const cards = (...cs: { parentNodeId: string; state?: string }[]): typeof cs => cs

describe('fanoutStillWorking — the completion alert’s quiet gate (issue #708)', () => {
  it('is loud with no cards at all — the ordinary agent node must never lose its chime', () => {
    expect(fanoutStillWorking([], 'n1')).toBe(false)
  })

  it('is quiet while this parent still holds a working card', () => {
    expect(fanoutStillWorking(cards({ parentNodeId: 'n1', state: 'working' }), 'n1')).toBe(true)
  })

  it('is loud once every card of this parent is done — the last one lands, the chime fires', () => {
    expect(
      fanoutStillWorking(
        cards(
          { parentNodeId: 'n1', state: 'done' },
          { parentNodeId: 'n1', state: 'done' },
          { parentNodeId: 'n1', state: 'done' }
        ),
        'n1'
      )
    ).toBe(false)
  })

  it('is quiet with nine done and one still working — the case in the report', () => {
    const nine = Array.from({ length: 9 }, () => ({ parentNodeId: 'n1', state: 'done' }))
    expect(fanoutStillWorking([...nine, { parentNodeId: 'n1', state: 'working' }], 'n1')).toBe(true)
  })

  it('is scoped per parent — another node’s live fan-out never silences this one', () => {
    expect(fanoutStillWorking(cards({ parentNodeId: 'n2', state: 'working' }), 'n1')).toBe(false)
  })

  it('is LOUD for an unknown/absent state — the opposite direction from Eco’s liveSubagents', () => {
    // Eco counts anything not provably `done` as live, because being wrong there kills running
    // work. Being wrong HERE swallows a completion, so only a positive `working` may silence.
    expect(fanoutStillWorking(cards({ parentNodeId: 'n1' }), 'n1')).toBe(false)
    expect(fanoutStillWorking(cards({ parentNodeId: 'n1', state: 'queued' }), 'n1')).toBe(false)
  })
})

describe('the real store feeds it the shape it expects', () => {
  const P = 'parent-708'
  const reset = (): void => useAgentNodes.getState().clearForParent(P)

  it('goes quiet on start() and loud again on finish() — no adapter in between', () => {
    reset()
    const values = (): { parentNodeId: string; state?: string }[] =>
      Object.values(useAgentNodes.getState().byId)

    useAgentNodes.getState().start('t1', { parentNodeId: P })
    useAgentNodes.getState().start('t2', { parentNodeId: P })
    expect(fanoutStillWorking(values(), P)).toBe(true)

    useAgentNodes.getState().finish('t1', {})
    expect(fanoutStillWorking(values(), P)).toBe(true) // t2 still out there

    useAgentNodes.getState().finish('t2', {})
    expect(fanoutStillWorking(values(), P)).toBe(false)
    reset()
  })

  it('the 20-minute stale decay is what bounds a lost subagent end', () => {
    // A subagent whose end never arrives would otherwise silence this node's chimes forever.
    reset()
    useAgentNodes.getState().start('t3', { parentNodeId: P })
    const startedAt = useAgentNodes.getState().byId['t3'].startedAt
    const values = (): { parentNodeId: string; state?: string }[] =>
      Object.values(useAgentNodes.getState().byId)

    useAgentNodes.getState().sweepStaleWorking(startedAt + WORKING_STALE_MS - 1)
    expect(fanoutStillWorking(values(), P)).toBe(true)

    useAgentNodes.getState().sweepStaleWorking(startedAt + WORKING_STALE_MS + 1)
    expect(fanoutStillWorking(values(), P)).toBe(false)
    reset()
  })
})

describe('working fan-out for the sessions sidebar', () => {
  const fanoutOf = (cs: { parentNodeId: string; state?: string; sessionId?: string }[]) =>
    parseWorkingFanoutSig(workingFanoutSig(cs))

  it('agrees with fanoutStillWorking per parent when no session is known', () => {
    const cs = cards(
      { parentNodeId: 'n1', state: 'working' },
      { parentNodeId: 'n2' },
      { parentNodeId: 'n3', state: 'done' }
    )
    const fanout = fanoutOf(cs)
    for (const id of ['n1', 'n2', 'n3', 'n4']) {
      expect(fanoutWorksFor(fanout, id, undefined)).toBe(fanoutStillWorking(cs, id))
    }
  })

  it('counts only cards launched from the session running now', () => {
    const fanout = fanoutOf([{ parentNodeId: 'n1', state: 'working', sessionId: 'old' }])
    expect(fanoutWorksFor(fanout, 'n1', 'old')).toBe(true)
    // A new CLI in the same pane (a missed SessionEnd): the old card is not its work.
    expect(fanoutWorksFor(fanout, 'n1', 'new')).toBe(false)
    // A card that recorded no session still counts, like fanoutStillWorking.
    expect(fanoutWorksFor(fanoutOf([{ parentNodeId: 'n1', state: 'working' }]), 'n1', 'new')).toBe(true)
  })

  it('keeps its signature when a card finishes but the parent still has a working one', () => {
    const before = workingFanoutSig([
      { parentNodeId: 'n1', state: 'working', sessionId: 's' },
      { parentNodeId: 'n1', state: 'working', sessionId: 's' }
    ])
    const after = workingFanoutSig([
      { parentNodeId: 'n1', state: 'done', sessionId: 's' },
      { parentNodeId: 'n1', state: 'working', sessionId: 's' }
    ])
    expect(after).toBe(before)
    expect(workingFanoutSig([{ parentNodeId: 'n1', state: 'done' }])).toBe('')
  })

  it('is the same for the same working pairs in any card order', () => {
    // The card map's key order follows start order; the signature must not, or two maps that hold
    // the same working sessions would rebuild the sidebar list.
    const a = { parentNodeId: 'n1', state: 'working', sessionId: 's1' }
    const b = { parentNodeId: 'n2', state: 'working', sessionId: 's2' }
    expect(workingFanoutSig([a, b])).toBe(workingFanoutSig([b, a]))
  })

  it('an id that holds the separators cannot name another node as working', () => {
    // Node ids come from a hand-editable project file, session ids from a hook payload.
    const forgedByNode = fanoutOf([{ parentNodeId: 'x\nvictim', state: 'working' }])
    expect(fanoutWorksFor(forgedByNode, 'victim', undefined)).toBe(false)
    expect(fanoutWorksFor(forgedByNode, 'x\nvictim', undefined)).toBe(true)
    const forgedBySession = fanoutOf([{ parentNodeId: 'x', state: 'working', sessionId: 's\nvictim\t' }])
    expect(fanoutWorksFor(forgedBySession, 'victim', undefined)).toBe(false)
    expect(fanoutWorksFor(forgedBySession, 'x', 's\nvictim\t')).toBe(true)
    expect(fanoutWorksFor(forgedBySession, 'x', 's')).toBe(false)
  })

  it('computes the signature once per card map', () => {
    const byId = { c1: { parentNodeId: 'n1', state: 'working', sessionId: 's' } }
    const first = workingFanoutSigOf(byId)
    byId.c1.state = 'done' // the store never does this; it proves the second read is cached
    expect(workingFanoutSigOf(byId)).toBe(first)
    expect(workingFanoutSigOf({ ...byId })).toBe('')
  })

  it('reads the live card store, session included', () => {
    useAgentNodes.setState({ byId: {} })
    useAgentNodes.getState().start('c1', { parentNodeId: 'p', sessionId: 's1' })
    const fanout = parseWorkingFanoutSig(workingFanoutSig(Object.values(useAgentNodes.getState().byId)))
    expect(fanoutWorksFor(fanout, 'p', 's1')).toBe(true)
    expect(fanoutWorksFor(fanout, 'p', 's2')).toBe(false)
    useAgentNodes.setState({ byId: {} })
  })
})
