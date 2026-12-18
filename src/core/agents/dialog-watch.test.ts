import { describe, expect, it } from 'vitest'
import type { NormalizedAgentEvent } from '../../shared/agents/normalize'
import type { ClaudeScreen } from '../../shared/agents/claude-screen'
import { DIALOG_WATCH_AFTER_MS, DIALOG_WATCH_WINDOW_MS, DialogWatch, type DialogWatchSession } from './dialog-watch'

function harness(opts: { sessions: DialogWatchSession[]; screen: ClaudeScreen; lastEventAt?: number }) {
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

  it('withdraws without an exit when the input box appears (trusted)', async () => {
    const h = harness({ sessions: [claude(1_000_000)], screen: { kind: 'dialog', text: 'x' } })
    h.advance(DIALOG_WATCH_AFTER_MS + 1)
    await h.watch.sweep()
    h.setScreen({ kind: 'prompt' })
    await h.watch.sweep()
    expect(h.emitted).toHaveLength(1)
    expect(h.reports.at(-1)).toEqual(['n1', false])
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
})
