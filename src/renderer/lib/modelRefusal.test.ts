import { describe, expect, it } from 'vitest'
import {
  confirmUnknownModel,
  gatewayCatalogueKey,
  modelCheckApplies,
  unknownModelRefusal,
  type ModelRefusalInput
} from './modelRefusal'
import type { ProjectLaunchInfo } from '@shared/project-settings'

const gateway = { baseUrl: 'https://gw.example', apiKey: '${env:GW_KEY}' }
const info = (agents: ProjectLaunchInfo['resolved']['agents'] = {}): ProjectLaunchInfo => ({
  resolved: { setup: {}, worktree: {}, agents, terminal: {} },
  trusted: { agents: true, shell: true }
})
const base = (over: Partial<ModelRefusalInput> = {}): ModelRefusalInput => ({
  agentId: 'claude',
  model: 'claude-sonnet-9',
  catalogue: {
    models: [{ id: 'anthropic/claude-opus-5' }, { id: 'gpt-6' }, { id: 'claude-haiku-5' }],
    status: 'ready',
    forKey: gatewayCatalogueKey(gateway)
  },
  gateway,
  launchMode: 'gateway',
  projectInfo: info(),
  ...over
})

describe('unknownModelRefusal (issue #519) — refuses only a confident negative', () => {
  it('refuses an id the current, finished catalogue does not list, naming the list', () => {
    const r = unknownModelRefusal(base())
    expect(r).toMatch(/--model "claude-sonnet-9" is not in the model list your model gateway reports for claude/)
    expect(r).toMatch(/anthropic\/claude-opus-5, gpt-6, claude-haiku-5/)
    expect(r).toMatch(/Nothing was opened/)
  })

  it('accepts listed ids, provider-prefixed in either direction, any case', () => {
    for (const model of ['claude-haiku-5', 'CLAUDE-HAIKU-5', 'claude-opus-5', 'anthropic/claude-haiku-5', 'claude-opus-5[1m]'])
      expect(unknownModelRefusal(base({ model })), model).toBeNull()
  })

  it('passes claude aliases through: the CLI resolves them itself', () => {
    for (const model of ['sonnet', 'opus', 'haiku', 'opusplan', 'sonnet[1m]'])
      expect(unknownModelRefusal(base({ model })), model).toBeNull()
  })

  it('passes through whenever the list is not a trustworthy answer', () => {
    const cases: Partial<ModelRefusalInput>[] = [
      { model: undefined },
      { model: '  ' },
      { agentId: 'grok' },
      { agentId: 'gemini' },
      { agentId: 'custom:abc' },
      { launchMode: 'subscription' },
      { gateway: { baseUrl: '', apiKey: '' } },
      { gateway: { baseUrl: 'https://other.example', apiKey: 'k' } },
      { catalogue: { models: [{ id: 'x' }], status: 'loading', forKey: gatewayCatalogueKey(gateway) } },
      { catalogue: { models: [{ id: 'x' }], status: 'error', forKey: gatewayCatalogueKey(gateway) } },
      { catalogue: { models: [], status: 'ready', forKey: gatewayCatalogueKey(gateway) } },
      { projectInfo: null },
      { projectInfo: undefined },
      { relay: true },
      { ssh: true },
      { agentId: 'codex' },
      { agentId: 'cursor' },
      { agentId: 'antigravity' },
      { launchOverride: 'my-claude-wrapper' },
      { projectInfo: info({ env: { value: { ANTHROPIC_BASE_URL: 'x' }, source: 'local' } }) },
      { projectInfo: info({ launchCmd: { value: 'my-claude', source: 'shared' } }) }
    ]
    for (const c of cases) expect(unknownModelRefusal(base(c)), JSON.stringify(c)).toBeNull()
  })

  it('copilot is checked the same way', () => {
    expect(unknownModelRefusal(base({ agentId: 'copilot', model: 'openai/gpt-7' }))).toMatch(/for copilot/)
  })

  // Measured on codex 0.163.0: with OPENAI_BASE_URL/OPENAI_API_KEY set (all nodeterm emits) every
  // request went to api.openai.com / chatgpt.com, none to the gateway, so its list proves nothing.
  it('never refuses codex: its launch does not reach the gateway', () => {
    for (const model of ['gpt-7', 'gpt-6-codex', 'openai/gpt-7'])
      expect(unknownModelRefusal(base({ agentId: 'codex', model })), model).toBeNull()
  })

  it('a blank global launch command is no override', () => {
    expect(unknownModelRefusal(base({ launchOverride: '  ' }))).toMatch(/Nothing was opened/)
  })

  const listing = (...ids: string[]): Partial<ModelRefusalInput> => ({
    catalogue: { models: ids.map((id) => ({ id })), status: 'ready', forKey: gatewayCatalogueKey(gateway) }
  })

  it('tolerates a snapshot date or `latest` on one side only', () => {
    const ok: [string, string][] = [
      ['claude-haiku-4-5', 'anthropic/claude-haiku-4-5-20251001'],
      ['claude-haiku-4-5', 'claude-haiku-4-5@20251001'],
      ['claude-haiku-4-5-20251001', 'claude-haiku-4-5'],
      ['claude-haiku-4-5-latest', 'claude-haiku-4-5'],
      ['anthropic/claude-haiku-4-5[1m]', 'claude-haiku-4-5-20251001']
    ]
    for (const [model, id] of ok) expect(unknownModelRefusal(base({ model, ...listing(id) })), model).toBeNull()
    const no: [string, string][] = [
      ['claude-haiku-4-5-20250101', 'claude-haiku-4-5-20251001'],
      ['claude-haiku-4', 'claude-haiku-4-5']
    ]
    for (const [model, id] of no) expect(unknownModelRefusal(base({ model, ...listing(id) })), model).not.toBeNull()
  })

  it('accepts an id listed with its own [1m] suffix, verbatim', () => {
    expect(unknownModelRefusal(base({ model: 'claude-opus-5-5[1m]', ...listing('claude-opus-5-5[1m]') }))).toBeNull()
  })

  it('a wildcard route in the list means the list is not exhaustive', () => {
    expect(unknownModelRefusal(base(listing('gpt-6', 'anthropic/*')))).toBeNull()
  })

  describe('confirmUnknownModel — a negative is confirmed against a fresh read', () => {
    const fresh = (...ids: string[]) => async () => listing(...ids).catalogue!
    const never = async (): Promise<never> => {
      throw new Error('must not re-read')
    }

    it('passes a model the gateway gained since the list was read', async () => {
      expect(unknownModelRefusal(base())).not.toBeNull()
      expect(await confirmUnknownModel(base(), fresh('claude-sonnet-9'))).toBeNull()
    })
    it('refuses with the fresh list when the id is still missing', async () => {
      expect(await confirmUnknownModel(base(), fresh('only-this'))).toMatch(/\(only-this\)/)
    })
    it('passes when the re-read fails', async () => {
      expect(await confirmUnknownModel(base(), async () => null)).toBeNull()
    })
    it('does not re-read when nothing would be refused', async () => {
      expect(await confirmUnknownModel(base({ model: 'gpt-6' }), never)).toBeNull()
    })
  })

  it('does not quote hostile ids from the gateway or the caller', () => {
    const r = unknownModelRefusal(base({
      model: 'bad\u001b[31m',
      catalogue: { models: [{ id: 'ok-1' }, { id: 'evil\nline' }], status: 'ready', forKey: gatewayCatalogueKey(gateway) }
    }))
    expect(r).toMatch(/--model "that id"/)
    expect(r).toMatch(/\(ok-1\)/)
    expect(r).not.toMatch(/evil/)
  })

  it('modelCheckApplies says false before any lookup is needed', () => {
    expect(modelCheckApplies(base())).toBe(true)
    expect(modelCheckApplies(base({ model: 'sonnet' }))).toBe(false)
    expect(modelCheckApplies(base({ launchMode: 'subscription' }))).toBe(false)
  })
})
