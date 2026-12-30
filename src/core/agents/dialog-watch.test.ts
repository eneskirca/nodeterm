import { describe, expect, it } from 'vitest'
import type { NormalizedAgentEvent } from '../../shared/agents/normalize'
import type { ClaudeScreen } from '../../shared/agents/claude-screen'
import {
  DIALOG_WATCH_AFTER_MS,
  DIALOG_WATCH_MAX_READS,
  DIALOG_WATCH_MAX_UNREADABLE,
  DIALOG_WATCH_WINDOW_MS,
  DialogWatch,
  type DialogWatchSession
} from './dialog-watch'

function harness(opts: { sessions: DialogWatchSession[]; screen: ClaudeScreen; lastEventAt?: number; sessionKnown?: boolean }) {
  let now = 1_000_000
  let screen = opts.screen
  let lastEventAt = opts.lastEventAt
  const emitted: NormalizedAgentEvent[] = []
  const reports: [string, boolean][] = []
  let reads = 0
  const watch = new DialogWatch({
    now: () => now,
    sessions: () => opts.sessions,
    lastEventAt: () => lastEventAt,
    sessionKnown: () => opts.sessionKnown === true,
    readScreen: async () => {
      reads++
      return screen
    },
    emit: (ev) => {
      emitted.push(ev)
      lastEventAt = now // the mirror commits our own event
    },
    reportAtDialog: (id, on) => reports.push([id, on])
  })
  return {
    watch,
    emitted,
    reports,
    reads: () => reads,
    advance: (ms: number) => (now += ms),
    setScreen: (s: ClaudeScreen) => (screen = s),
    hook: () => (lastEventAt = now + 1)
  }
}

const claude = (since: number): DialogWatchSession => ({ nodeId: 'n1', agentId: 'claude', since })

describe('DialogWatch', () => {
  it('raises NEEDS YOU and the station notice for a CLI at its own dialog, once', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'trust?' } })
    h.advance(DIALOG_WATCH_AFTER_MS - 1)
    await h.watch.sweep()
    expect(h.reads()).toBe(0) // too early: the CLI may still post its first hook
    h.advance(2)
    await h.watch.sweep()
    await h.watch.sweep()
    expect(h.emitted).toEqual([{ nodeId: 'n1', agentId: 'claude', kind: 'state', state: 'waiting', atDialog: true }])
    expect(h.reports).toEqual([['n1', true]])
  })

  it('never quotes the pane into the event', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'secret text' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    expect(JSON.stringify(h.emitted)).not.toContain('secret')
  })

  it.each<ClaudeScreen>([{ kind: 'prompt' }, { kind: 'no-prompt' }, { kind: 'unknown' }])(
    'raises nothing for %j',
    async (screen) => {
      const h = harness({ sessions: [claude(1_000_000)], screen })
      h.advance(DIALOG_WATCH_AFTER_MS + 1)
      await h.watch.sweep()
      expect(h.emitted).toEqual([])
      expect(h.reports).toEqual([])
    }
  )

  it('leaves a session that has sent a hook alone, and withdraws on a hook after the report', async () => {
    const heard = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' }, lastEventAt: 1_000_500 })
    heard.advance(DIALOG_WATCH_AFTER_MS + 1)
    await heard.watch.sweep()
    expect(heard.reads()).toBe(0)

    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    h.advance(1000)
    h.hook()
    await h.watch.sweep()
    expect(h.reports).toEqual([['n1', true], ['n1', false]])
  })

  it('ends the NEEDS YOU as an exit only after two reads with no input box (No, exit)', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    h.setScreen({ kind: 'no-prompt' })
    await h.watch.sweep()
    expect(h.emitted).toHaveLength(1)
    await h.watch.sweep()
    expect(h.emitted[1]).toEqual({ nodeId: 'n1', agentId: 'claude', kind: 'session', sessionPhase: 'end' })
    expect(h.reports.at(-1)).toEqual(['n1', false])
  })

  it('ends its own NEEDS YOU as a started session when the input box appears and no hook came', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    h.setScreen({ kind: 'prompt' })
    await h.watch.sweep()
    // Not an exit, and not silence: with no hook arriving, nothing else would clear the `waiting`.
    expect(h.emitted[1]).toEqual({ nodeId: 'n1', agentId: 'claude', kind: 'session', sessionPhase: 'start' })
    expect(h.emitted).toHaveLength(2)
    expect(h.reports.at(-1)).toEqual(['n1', false])
    const reads = h.reads()
    await h.watch.sweep()
    expect(h.reads()).toBe(reads) // and it is not read again
  })

  it('reads only agents with a measured screen reader, and only inside the window', async () => {
    const other = harness({
      sessions: [{ nodeId: 'n2', agentId: 'codex', since: 1_000_000 }],
      screen: { kind: 'dialog', text: 'x' }
    })
    other.advance(DIALOG_WATCH_AFTER_MS + 1)
    await other.watch.sweep()
    expect(other.reads()).toBe(0)

    const late = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' } })
    late.advance(DIALOG_WATCH_WINDOW_MS + 1)
    await late.watch.sweep()
    expect(late.reads()).toBe(0)
  })

  it('reads a session seen at its input box once, never again', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'prompt' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    await h.watch.sweep()
    await h.watch.sweep()
    expect(h.reads()).toBe(1)
    expect(h.emitted).toEqual([])
  })

  it('leaves a session the mirror already knows alone (restored after a restart)', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' }, sessionKnown: true })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    expect(h.reads()).toBe(0)
    expect(h.emitted).toEqual([])
  })

  it('gives up on a pane that stays unreadable', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'unknown' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    for (let i = 0; i < DIALOG_WATCH_MAX_UNREADABLE + 3; i++) await h.watch.sweep()
    expect(h.reads()).toBe(DIALOG_WATCH_MAX_UNREADABLE)
  })

  it('a node restarted in place (a new `since`) is watched afresh', async () => {
    const sessions = [claude(1_000_000)]
    const h = harness({ sessions, screen: { kind: 'prompt' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    expect(h.reads()).toBe(1)
    sessions[0] = claude(1_000_000 + DIALOG_WATCH_AFTER_MS + 2)
    h.setScreen({ kind: 'dialog', text: 'x' })
    h.advance(DIALOG_WATCH_AFTER_MS + 2)
    await h.watch.sweep()
    expect(h.emitted).toHaveLength(1)
  })
})

// More sessions waiting than one sweep reads: the bound must not decide WHO is never read.
describe('DialogWatch: the bound is fair, and reads one pane at a time', () => {
  const many = (n: number): DialogWatchSession[] =>
    Array.from({ length: n }, (_, i) => ({ nodeId: `n${i}`, agentId: 'claude', since: 1_000_000 }))

  function fleet(n: number, screenOf: (nodeId: string) => ClaudeScreen) {
    let now = 1_000_000 + DIALOG_WATCH_AFTER_MS + 1
    const order: string[] = []
    const emitted: NormalizedAgentEvent[] = []
    let inFlight = 0
    let maxInFlight = 0
    const release: (() => void)[] = []
    let hold = false
    const watch = new DialogWatch({
      now: () => now,
      sessions: () => many(n),
      lastEventAt: () => undefined,
      readScreen: async (id) => {
        order.push(id)
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        if (hold) await new Promise<void>((r) => release.push(r))
        else await Promise.resolve()
        inFlight--
        return screenOf(id)
      },
      emit: (ev) => emitted.push(ev),
      reportAtDialog: () => {}
    })
    return {
      watch,
      order,
      emitted,
      maxInFlight: () => maxInFlight,
      tick: () => (now += 15_000),
      holdReads: () => (hold = true),
      releaseAll: () => {
        hold = false
        for (const r of release.splice(0)) r()
      },
      pending: () => release.length
    }
  }

  it('a node behind a full sweep of waiting panes is read on the next sweep', async () => {
    const last = `n${DIALOG_WATCH_MAX_READS}`
    // The first twelve sit at a shell (a launch still queued): never settled, read again each time.
    const f = fleet(DIALOG_WATCH_MAX_READS + 1, (id) => (id === last ? { kind: 'dialog', text: 'trust?' } : { kind: 'no-prompt' }))
    await f.watch.sweep()
    expect(f.order).toHaveLength(DIALOG_WATCH_MAX_READS)
    expect(f.order).not.toContain(last)
    f.tick()
    await f.watch.sweep()
    expect(f.emitted).toEqual([{ nodeId: last, agentId: 'claude', kind: 'state', state: 'waiting', atDialog: true }])
  })

  it('reads one pane at a time, and a sweep that is still reading is not started again', async () => {
    const f = fleet(4, () => ({ kind: 'no-prompt' }))
    f.holdReads()
    const first = f.watch.sweep()
    await Promise.resolve()
    await f.watch.sweep() // returns at once: the first pass is still at its first read
    expect(f.order).toHaveLength(1)
    expect(f.pending()).toBe(1)
    f.releaseAll()
    await first
    expect(f.order).toHaveLength(4)
    expect(f.maxInFlight()).toBe(1)
  })
})

