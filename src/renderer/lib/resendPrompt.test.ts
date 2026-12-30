import { describe, expect, it, vi } from 'vitest'
import type { AgentState } from '@shared/agents/normalize'
import { TEXT_NOT_SUBMITTED, type ChatPromptResult } from '@shared/text-delivery'
import type { NodePrompt } from '@shared/node-prompts'
import type { ChatPaneRefusal } from './chatPaneGate'
import { resendPrompt, type ResendDeps, type ResendStatus } from './resendPrompt'

const prompt = (over: Partial<NodePrompt> = {}): NodePrompt => ({ id: 'p1', text: 'proceed', at: 1, ...over })

function deps(
  over: { status?: ResendStatus; pane?: ChatPaneRefusal | Error; delivered?: ChatPromptResult } = {}
): ResendDeps & { sendPrompt: ReturnType<typeof vi.fn>; paneRefusal: ReturnType<typeof vi.fn> } {
  return {
    status: () => over.status,
    paneRefusal: vi.fn(async () => {
      if (over.pane instanceof Error) throw over.pane
      return over.pane ?? null
    }),
    sendPrompt: vi.fn(async () => over.delivered ?? true)
  }
}

describe('resendPrompt', () => {
  it('sends the prompt to the agent the node was created with', async () => {
    const d = deps({ status: { state: 'done' } })
    expect(await resendPrompt('n1', prompt(), d, 'claude')).toEqual({ ok: true })
    expect(d.sendPrompt).toHaveBeenCalledWith('n1', 'proceed', 'claude')
    expect(d.paneRefusal).toHaveBeenCalledWith('n1', 'claude')
  })

  it('falls back to the agent the hooks reported, and sends nothing when no agent is known', async () => {
    const known = deps({ status: { state: 'done', agentId: 'codex' } })
    expect(await resendPrompt('n1', prompt(), known)).toEqual({ ok: true })
    expect(known.sendPrompt).toHaveBeenCalledWith('n1', 'proceed', 'codex')
    const unknown = deps({ status: { state: 'done' } })
    expect(await resendPrompt('n1', prompt(), unknown)).toMatchObject({ ok: false, reason: expect.stringContaining('which agent') })
    expect(unknown.paneRefusal).not.toHaveBeenCalled()
    expect(unknown.sendPrompt).not.toHaveBeenCalled()
  })

  it('sends the original with its line breaks, not the one-line display copy', async () => {
    const d = deps()
    await resendPrompt('n1', prompt({ text: 'fix the login bug', full: 'fix the\nlogin bug' }), d, 'claude')
    expect(d.sendPrompt).toHaveBeenCalledWith('n1', 'fix the\nlogin bug', 'claude')
  })

  it('never sends a prompt only a clipped copy of survives', async () => {
    const d = deps()
    const out = await resendPrompt('n1', prompt({ text: 'aaa…', partial: true }), d, 'claude')
    expect(out.ok).toBe(false)
    expect(d.sendPrompt).not.toHaveBeenCalled()
  })

  // `blocked` is Claude's permission prompt; `waiting` is Claude's question picker AND Codex's
  // permission prompt (shared/agents/normalize.ts). Text + Enter answers either one.
  it.each([
    ['blocked', 'claude'],
    ['waiting', 'claude'],
    ['waiting', 'codex'],
    ['blocked', 'gemini']
  ] as const)('refuses while the agent is %s (%s), because the text would answer the dialog', async (state, agent) => {
    const d = deps({ status: { state } })
    const out = await resendPrompt('n1', prompt(), d, agent)
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining('waiting for an answer') })
    expect(d.paneRefusal).not.toHaveBeenCalled()
    expect(d.sendPrompt).not.toHaveBeenCalled()
  })

  it('refuses while a request is held, even when a late hook already moved the state on', async () => {
    const d = deps({ status: { state: 'done', held: { pendingId: 'x' } } })
    expect((await resendPrompt('n1', prompt(), d, 'claude')).ok).toBe(false)
    expect(d.sendPrompt).not.toHaveBeenCalled()
  })

  it('queues behind a running turn only for an agent measured to queue, and only a plain prompt', async () => {
    const queued = deps({ status: { state: 'working' } })
    expect(await resendPrompt('n1', prompt(), queued, 'claude')).toEqual({ ok: true })
    const command = deps({ status: { state: 'working' } })
    expect((await resendPrompt('n1', prompt({ text: '/loop 5m check ci' }), command, 'claude')).ok).toBe(false)
    expect(command.sendPrompt).not.toHaveBeenCalled()
    for (const agent of ['codex', 'gemini', 'copilot', 'grok']) {
      const d = deps({ status: { state: 'working' } })
      const out = await resendPrompt('n1', prompt(), d, agent)
      expect(out, agent).toMatchObject({ ok: false, reason: expect.stringContaining('still working') })
      expect(d.sendPrompt, agent).not.toHaveBeenCalled()
    }
  })

  it.each(['done', undefined] as const)('sends when the agent state is %s', async (state) => {
    const d = deps({ status: { state } })
    expect(await resendPrompt('n1', prompt(), d, 'claude')).toEqual({ ok: true })
  })

  it.each([{ hibernated: true }, { paused: true }, { dropped: true }, { sessionEnded: true }])(
    'refuses when the agent is known to have left the pane (%o)',
    async (flags) => {
      const d = deps({ status: { state: 'done', ...flags } })
      const out = await resendPrompt('n1', prompt(), d, 'claude')
      expect(out).toMatchObject({ ok: false, reason: expect.stringContaining('not running') })
      expect(d.sendPrompt).not.toHaveBeenCalled()
    }
  )

  it('refuses when the kernel says another program owns the pane', async () => {
    const d = deps({ status: { state: 'done' }, pane: 'exited' })
    const out = await resendPrompt('n1', prompt(), d, 'codex')
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining('not running') })
    expect(d.sendPrompt).not.toHaveBeenCalled()
  })

  it.each(['unverified', new Error('ssh is gone')] as const)(
    'refuses when the pane cannot be read (%s): unknown is not safe',
    async (pane) => {
      const d = deps({ status: { state: 'done' }, pane })
      const out = await resendPrompt('n1', prompt(), d, 'claude')
      expect(out).toMatchObject({ ok: false, reason: expect.stringContaining('Could not confirm') })
      expect(d.sendPrompt).not.toHaveBeenCalled()
    }
  )

  it('reports a dialog core found on the screen, which fired no hook', async () => {
    const d = deps({ status: { state: 'done' }, delivered: { blocked: 'screen', dialog: 'Do you trust this folder?' } })
    const out = await resendPrompt('n1', prompt(), d, 'claude')
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining('dialog') })
  })

  it('never calls a possibly-pasted prompt sent, and says to check the terminal', async () => {
    const out = await resendPrompt('n1', prompt(), deps({ delivered: 'pasted-not-submitted' }), 'claude')
    expect(out).toEqual({ ok: false, reason: TEXT_NOT_SUBMITTED })
  })

  it('reports a delivery failure', async () => {
    const out = await resendPrompt('n1', prompt(), deps({ delivered: false }), 'claude')
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining('Could not send') })
  })
})
