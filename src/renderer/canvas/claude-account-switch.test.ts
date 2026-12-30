import { describe, it, expect, vi } from 'vitest'
import type { ClaudeAccount } from '@shared/types'
import {
  bulkMoveAfterAsking,
  claudeSwitchTargets,
  planClaudeAccountSwitch,
  planSelectionSwitch,
  selectionSwitchTargets,
  startBulkSwitch,
  summarizeSelectionSwitch
} from './claude-account-switch'

const acct = (id: string, extra: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  id,
  label: id,
  createdAt: 0,
  ...extra
})
const accounts = [acct('a'), acct('b'), acct('pend', { pending: true }), acct('rem', { host: 'u@h' })]
const node = { agentId: 'claude', accountId: 'a', remote: false, sessionId: 'sid-1' }

describe('claudeSwitchTargets', () => {
  it('offers only settled accounts on the node\'s own machine', () => {
    expect(claudeSwitchTargets(accounts).map((x) => x.id)).toEqual(['a', 'b'])
    const hosted = [...accounts, acct('rem2', { host: 'u@h' }), acct('other', { host: 'x@y' })]
    expect(claudeSwitchTargets(hosted, 'u@h').map((x) => x.id)).toEqual(['rem', 'rem2'])
  })
})

describe('planClaudeAccountSwitch — SSH', () => {
  const ssh = { agentId: 'claude', accountId: 'rem', remote: false, hostKey: 'u@h', sessionId: 's' }
  const hosted = [...accounts, acct('rem2', { host: 'u@h' }), acct('other', { host: 'x@y' })]
  it('switches between accounts pinned to the node\'s host, and to the host system dir', () => {
    expect(planClaudeAccountSwitch(ssh, 'rem2', hosted)).toEqual({
      ok: true,
      plan: { sessionId: 's', sourceAccountId: 'rem', targetAccountId: 'rem2' }
    })
    expect(planClaudeAccountSwitch(ssh, undefined, hosted)).toMatchObject({ ok: true })
  })
  it('refuses a local account or another host\'s account for an SSH node', () => {
    expect(planClaudeAccountSwitch(ssh, 'a', hosted)).toEqual({ ok: false, reason: 'unavailable' })
    expect(planClaudeAccountSwitch(ssh, 'other', hosted)).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('planClaudeAccountSwitch', () => {
  it('plans a switch that resumes the SAME conversation id', () => {
    expect(planClaudeAccountSwitch(node, 'b', accounts)).toEqual({
      ok: true,
      plan: { sessionId: 'sid-1', sourceAccountId: 'a', targetAccountId: 'b' }
    })
  })

  it('switches to and from the system account (undefined)', () => {
    expect(planClaudeAccountSwitch(node, undefined, accounts)).toMatchObject({
      ok: true,
      plan: { targetAccountId: undefined }
    })
    expect(
      planClaudeAccountSwitch({ ...node, accountId: undefined }, 'b', accounts)
    ).toMatchObject({ ok: true, plan: { sourceAccountId: undefined, targetAccountId: 'b' } })
  })

  it('reads the transcript from where the readers look (the observed account)', () => {
    expect(
      planClaudeAccountSwitch({ ...node, accountId: undefined, readAccountId: 'a' }, 'b', accounts)
    ).toMatchObject({ ok: true, plan: { sourceAccountId: 'a' } })
  })

  it('refuses — never substitutes — what cannot work', () => {
    const r = (n: Partial<typeof node> & { readAccountId?: string }, t: string | undefined) =>
      planClaudeAccountSwitch({ ...node, ...n }, t, accounts)
    expect(r({ agentId: 'codex' }, 'b')).toEqual({ ok: false, reason: 'not-claude' })
    // A custom agent on the claude harness never carries an account (boundAccountId).
    expect(r({ agentId: 'my-claude-wrapper' }, 'b')).toEqual({ ok: false, reason: 'not-claude' })
    expect(r({ remote: true }, 'b')).toEqual({ ok: false, reason: 'remote' })
    expect(r({}, 'a')).toEqual({ ok: false, reason: 'same-account' })
    expect(r({}, 'pend')).toEqual({ ok: false, reason: 'unavailable' })
    expect(r({}, 'rem')).toEqual({ ok: false, reason: 'unavailable' })
    expect(r({}, 'gone')).toEqual({ ok: false, reason: 'unavailable' })
    expect(r({ sessionId: undefined as unknown as string }, 'b')).toEqual({
      ok: false,
      reason: 'no-session'
    })
  })
})

describe('bulk move', () => {
  const node = (id: string, over: Partial<import('./claude-account-switch').BulkSwitchNode> = {}) => ({
    id,
    agentId: 'claude',
    busy: false,
    ...over
  })

  it('picks the Claude sessions on the source account and on the scoped machine only', async () => {
    const { bulkSwitchCandidates } = await import('./claude-account-switch')
    const nodes = [
      node('sys'),
      node('work', { accountId: 'w' }),
      node('busy-sys', { busy: true }),
      node('codex', { agentId: 'codex' }),
      node('remote-sys', { hostKey: 'u@h' })
    ]
    const local = bulkSwitchCandidates(nodes, undefined, undefined)
    expect(local.ready.map((n) => n.id)).toEqual(['sys'])
    expect(local.busy.map((n) => n.id)).toEqual(['busy-sys'])
    expect(bulkSwitchCandidates(nodes, 'w', undefined).ready.map((n) => n.id)).toEqual(['work'])
    expect(bulkSwitchCandidates(nodes, undefined, 'u@h').ready.map((n) => n.id)).toEqual(['remote-sys'])
  })

  it('summarizes what moved, what stayed and what was skipped', async () => {
    const { summarizeBulkSwitch } = await import('./claude-account-switch')
    expect(summarizeBulkSwitch([{ kind: 'switched' }, { kind: 'switched' }], 0, 'Work')).toEqual({
      kind: 'info',
      text: 'Moved 2 sessions to Work.'
    })
    const mixed = summarizeBulkSwitch(
      [
        { kind: 'switched' },
        { kind: 'copy-failed', reason: 'diverged' },
        { kind: 'not-restarted', outcome: 'not-eligible' }
      ],
      1,
      'Work'
    )
    expect(mixed.kind).toBe('error')
    expect(mixed.text).toBe(
      'Moved 1 session to Work · 1 resumed on their old account (the conversation could not be copied) · 2 skipped (busy, not attached or without a conversation yet).'
    )
  })

  it('says nothing for a same-account pick and names the reason otherwise', async () => {
    const { switchOutcomeNotice } = await import('./claude-account-switch')
    expect(switchOutcomeNotice({ kind: 'same-account' }, 'X')).toBeNull()
    expect(switchOutcomeNotice({ kind: 'refused', reason: 'no-connection' }, 'X')?.text).toMatch(
      /not connected/
    )
  })
})

describe('startBulkSwitch', () => {
  // The bulk move used to await each switch before starting the next: N sessions took N exits in a
  // row, and a project switch mid-run unmounted every node that had not started yet, so they were
  // silently skipped. Every switch must be under way before the first one settles.
  it('starts every switch before any of them settles, and returns every outcome', async () => {
    const started: string[] = []
    const release: Array<() => void> = []
    const run = (id: string): Promise<string> => {
      started.push(id)
      return new Promise((r) => release.push(() => r(`done-${id}`)))
    }
    const all = startBulkSwitch(['a', 'b', 'c'], run)
    expect(started).toEqual(['a', 'b', 'c'])
    release.forEach((f) => f())
    expect(await all).toEqual(['done-a', 'done-b', 'done-c'])
  })

  it('one switch that rejects does not swallow the others', async () => {
    const out = await startBulkSwitch(['a', 'b'], (id) =>
      id === 'a' ? Promise.reject(new Error('boom')) : Promise.resolve('ok')
    )
    expect(out).toEqual([undefined, 'ok'])
  })
})

describe('selection move', () => {
  const sel = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    agentId: 'claude',
    accountId: 'a',
    remote: false,
    sessionId: `sid-${id}`,
    busy: false,
    ...extra
  })
  const hosted = [...accounts, acct('rem2', { host: 'u@h' })]

  it('moves the matching Claude nodes and counts every other node by reason', () => {
    const plan = planSelectionSwitch(
      [
        sel('ok'),
        sel('busy', { busy: true }),
        sel('codex', { agentId: 'codex' }),
        sel('there', { accountId: 'b' }),
        sel('nosid', { sessionId: undefined }),
        sel('ssh', { hostKey: 'u@h', accountId: 'rem' }),
        sel('relay', { remote: true })
      ],
      'b',
      hosted
    )
    expect(plan.move).toEqual(['ok'])
    expect(plan.busy).toEqual(['busy'])
    expect(plan.skipped).toEqual({
      otherAgent: 1,
      alreadyThere: 1,
      noSession: 1,
      otherMachine: 1,
      unswitchable: 1
    })
  })

  it('the system account is valid on every machine', () => {
    const plan = planSelectionSwitch(
      [sel('l'), sel('r', { hostKey: 'u@h', accountId: 'rem' })],
      undefined,
      hosted
    )
    expect(plan.move).toEqual(['l', 'r'])
  })

  it('offers the accounts of every machine the selected Claude nodes run on', () => {
    const nodes = [sel('l'), sel('r', { hostKey: 'u@h' }), sel('x', { agentId: 'codex', hostKey: 'z@z' })]
    expect(selectionSwitchTargets(nodes, hosted).map((x) => x.id)).toEqual(['a', 'b', 'rem', 'rem2'])
    expect(selectionSwitchTargets([sel('l')], hosted).map((x) => x.id)).toEqual(['a', 'b'])
    expect(selectionSwitchTargets([sel('x', { agentId: 'codex' })], hosted)).toEqual([])
  })

  it('summarizes without calling a deliberate skip an error', () => {
    const skipped = { otherAgent: 2, alreadyThere: 0, noSession: 0, otherMachine: 1, unswitchable: 0 }
    expect(summarizeSelectionSwitch([{ kind: 'switched' }, { kind: 'switched' }], 0, skipped, 'Work')).toEqual({
      kind: 'info',
      text: 'Moved 2 sessions to Work · 3 left alone (other agent or machine).'
    })
    expect(
      summarizeSelectionSwitch([{ kind: 'switched' }], 1, { ...skipped, otherAgent: 0, otherMachine: 0 }, 'Work')
    ).toMatchObject({ kind: 'error' })
  })

  it('counts selected nodes that are not sessions, so every selected node is accounted for', () => {
    const plan = planSelectionSwitch([sel('ok')], 'b', hosted, 2)
    expect(plan.move).toEqual(['ok'])
    expect(plan.skipped.otherAgent).toBe(2)
  })

  it('a node that came back same-account is left alone, not lost from the count', () => {
    const none = { otherAgent: 0, alreadyThere: 0, noSession: 0, otherMachine: 0, unswitchable: 0 }
    expect(summarizeSelectionSwitch([{ kind: 'switched' }, { kind: 'same-account' }], 0, none, 'Work')).toEqual({
      kind: 'info',
      text: 'Moved 1 session to Work · 1 left alone (other agent or machine).'
    })
  })
})

describe('bulkMoveAfterAsking — the one-bulk-move latch around a move that asks first', () => {
  it('a question that is never answered leaves the latch free for the next move', async () => {
    // The confirm slot can be replaced by another dialog without this one ever being answered.
    const latch = { current: false }
    const run = vi.fn(async () => {})
    void bulkMoveAfterAsking(latch, () => new Promise<boolean>(() => {}), run, () => {})
    await Promise.resolve()
    expect(latch.current).toBe(false)
    // ...so the next move (this menu's, or the usage popover's) is not refused.
    const next = vi.fn(async () => {})
    await bulkMoveAfterAsking(latch, async () => true, next, () => {})
    expect(next).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
  })

  it('holds the latch for exactly the run, and releases it when the run throws', async () => {
    const latch = { current: false }
    let during: boolean | undefined
    await bulkMoveAfterAsking(latch, async () => true, async () => { during = latch.current }, () => {})
    expect(during).toBe(true)
    expect(latch.current).toBe(false)
    await expect(
      bulkMoveAfterAsking(latch, async () => true, async () => { throw new Error('boom') }, () => {})
    ).rejects.toThrow('boom')
    expect(latch.current).toBe(false)
  })

  it('a move already running refuses out loud, before asking', async () => {
    const latch = { current: true }
    const ask = vi.fn(async () => true)
    const run = vi.fn(async () => {})
    const onBusy = vi.fn()
    await bulkMoveAfterAsking(latch, ask, run, onBusy)
    expect(ask).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    expect(onBusy).toHaveBeenCalledTimes(1)
    expect(latch.current).toBe(true) // the running move's latch is not ours to release
  })

  it('a move that started while the question was open is reported, never dropped in silence', async () => {
    const latch = { current: false }
    const run = vi.fn(async () => {})
    const onBusy = vi.fn()
    await bulkMoveAfterAsking(
      latch,
      async () => {
        latch.current = true // another bulk move took the latch while the dialog was up
        return true
      },
      run,
      onBusy
    )
    expect(run).not.toHaveBeenCalled()
    expect(onBusy).toHaveBeenCalledTimes(1)
    expect(latch.current).toBe(true)
  })

  it('a declined question runs nothing and says nothing', async () => {
    const latch = { current: false }
    const run = vi.fn(async () => {})
    const onBusy = vi.fn()
    await bulkMoveAfterAsking(latch, async () => false, run, onBusy)
    expect(run).not.toHaveBeenCalled()
    expect(onBusy).not.toHaveBeenCalled()
    expect(latch.current).toBe(false)
  })
})
