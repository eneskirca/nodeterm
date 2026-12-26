// A failed Antigravity read (an `agy` start that times out, an answer it does not recognise) keeps
// the row's last good numbers instead of blanking it, exactly like a failed Codex read. Other
// providers are not held. fetchAntigravityUsage is mocked: this exercises the SERVICE's hold.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { ProviderUsage } from '../../shared/types'
import { initPlatform, resetPlatformForTests } from '../platform'
import { fakePlatform, type FakePlatform } from '../platform-fake'

const { fetchAntigravityUsage, fetchGrokUsage } = vi.hoisted(() => ({
  fetchAntigravityUsage: vi.fn<() => Promise<ProviderUsage>>(),
  fetchGrokUsage: vi.fn<() => Promise<ProviderUsage>>()
}))

vi.mock('./antigravity-usage', () => ({ fetchAntigravityUsage }))
vi.mock('./grok-usage', () => ({ fetchGrokUsage }))
vi.mock('./codex-usage', () => ({ fetchCodexUsage: async () => unavailableRow('codex') }))
vi.mock('./cursor-usage', () => ({ fetchCursorUsage: async () => unavailableRow('cursor') }))
vi.mock('./gemini-usage', () => ({ fetchGeminiUsage: async () => unavailableRow('gemini') }))
vi.mock('./kimi-usage', () => ({ fetchKimiUsage: async () => unavailableRow('kimi') }))
vi.mock('./minimax-usage', () => ({ fetchMinimaxUsage: async () => unavailableRow('minimax') }))
vi.mock('./opencode-usage', () => ({ fetchOpencodeUsage: async () => unavailableRow('opencode') }))

import { startUsageService, type UsageService } from './usage-service'

function unavailableRow(provider: string): ProviderUsage {
  return { provider, account: null, limits: [], updatedAt: 0, status: 'unavailable' }
}

function goodRow(provider: string): ProviderUsage {
  return {
    provider,
    account: null,
    updatedAt: Date.now(),
    status: 'ok',
    limits: [
      {
        kind: 'session',
        group: 'session',
        usedPercent: 67,
        severity: null,
        resetsAt: Date.now() + 3_600_000,
        windowMinutes: 300,
        scopeLabel: '5h',
        isActive: false
      }
    ]
  }
}

function failedRow(provider: string): ProviderUsage {
  return { provider, account: null, limits: [], updatedAt: Date.now(), status: 'error' }
}

const row = (rows: ProviderUsage[], provider: string): ProviderUsage | undefined =>
  rows.find((r) => r.provider === provider)

let platform: FakePlatform
let service: UsageService | undefined

beforeEach(() => {
  resetPlatformForTests()
  platform = fakePlatform()
  initPlatform(platform)
  fetchAntigravityUsage.mockReset()
  fetchGrokUsage.mockReset()
})

afterEach(() => {
  service?.dispose()
  service = undefined
  resetPlatformForTests()
})

describe('Antigravity usage through a failed read', () => {
  it('keeps the last good numbers, marked as an error', async () => {
    fetchAntigravityUsage.mockResolvedValueOnce(goodRow('antigravity')).mockResolvedValueOnce(failedRow('antigravity'))
    fetchGrokUsage.mockResolvedValue(unavailableRow('grok'))
    service = startUsageService({ shouldPoll: () => false })

    await platform.handlers[IPC.usageProviders](true)
    const rows = (await platform.handlers[IPC.usageProviders](true)) as ProviderUsage[]
    expect(row(rows, 'antigravity')).toMatchObject({ status: 'error' })
    expect(row(rows, 'antigravity')?.limits.map((l) => l.usedPercent)).toEqual([67])
  })

  it('reports a plain failure when there was never a good read to keep', async () => {
    fetchAntigravityUsage.mockResolvedValue(failedRow('antigravity'))
    fetchGrokUsage.mockResolvedValue(unavailableRow('grok'))
    service = startUsageService({ shouldPoll: () => false })

    const rows = (await platform.handlers[IPC.usageProviders](true)) as ProviderUsage[]
    expect(row(rows, 'antigravity')).toMatchObject({ status: 'error', limits: [] })
  })

  it('leaves the other providers unheld', async () => {
    fetchAntigravityUsage.mockResolvedValue(unavailableRow('antigravity'))
    fetchGrokUsage.mockResolvedValueOnce(goodRow('grok')).mockResolvedValueOnce(failedRow('grok'))
    service = startUsageService({ shouldPoll: () => false })

    await platform.handlers[IPC.usageProviders](true)
    const rows = (await platform.handlers[IPC.usageProviders](true)) as ProviderUsage[]
    expect(row(rows, 'grok')).toMatchObject({ status: 'error', limits: [] })
  })
})
