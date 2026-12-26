// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SETTINGS,
  type ClaudeUsage,
  type ProviderUsage,
  type RemoteAccountUsage,
  type UsageLimit
} from '@shared/types'
import { useProjects } from '../state/projects'
import { useSettings } from '../state/settings'
import { useSshConn } from '../state/sshConn'
import { UsageIndicator } from './UsageIndicator'

const limit: UsageLimit = {
  kind: 'session', group: 'session', usedPercent: 37, severity: null,
  resetsAt: null, windowMinutes: 300, scopeLabel: null, isActive: false
}
const claude: ClaudeUsage = {
  status: 'ok', limits: [limit], session: null, weekly: null, email: null, updatedAt: 0
}
const grokFailed: ProviderUsage = {
  provider: 'grok', account: null, status: 'error', limits: [], updatedAt: 0,
  diagnostics: [{ view: 'credits', reason: 'http', httpStatus: 401 }]
}
const grokRecovered: ProviderUsage = {
  provider: 'grok', account: null, status: 'ok', limits: [limit], updatedAt: 1
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, usagePercentMode: 'remaining' } })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSettings.setState({ settings: DEFAULT_SETTINGS })
  vi.unstubAllGlobals()
})

async function mountWith(usage: Record<string, unknown>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('nodeTerminal', { usage: { fetch: async () => claude, onUpdate: () => () => {}, ...usage } })
  await act(async () => root.render(<UsageIndicator />))
}

async function hoverOpen() {
  await act(async () => host.querySelector('.usage-indicator')!.dispatchEvent(
    new MouseEvent('mouseover', { bubbles: true })
  ))
}

async function openWith(usage: Record<string, unknown>) {
  await mountWith(usage)
  await hoverOpen()
}

async function clickRefresh() {
  const refresh = host.querySelector('button[title="Refresh usage"]') as HTMLButtonElement
  await act(async () => refresh.click())
}

it('⟳ on a local project also re-reads the other providers, past their debounce', async () => {
  // The service answers from its cache unless forced — the one path a stale 401 can clear on.
  const providers = vi.fn(async (force?: boolean) => [force ? grokRecovered : grokFailed])
  await openWith({ refresh: async () => claude, providers })
  expect(host.textContent).toContain('Grok authentication failed (HTTP 401)')

  await clickRefresh()

  expect(providers).toHaveBeenCalledWith(true)
  expect(host.textContent).not.toContain('Grok authentication failed (HTTP 401)')
})

it('a failed Claude read on ⟳ does not throw away the providers\' fresh answer', async () => {
  const providers = vi.fn(async (force?: boolean) => [force ? grokRecovered : grokFailed])
  await openWith({ refresh: async () => { throw new Error('boom') }, providers })
  expect(host.textContent).toContain('Grok authentication failed (HTTP 401)')

  await clickRefresh()

  expect(host.textContent).not.toContain('Grok authentication failed (HTTP 401)')
  expect(host.querySelector('button[title="Refresh usage"]')?.hasAttribute('disabled')).toBe(false)
})

const account = (id: string, extra: object = {}) => ({ id, label: id, createdAt: 0, ...extra })
const withAccounts = (extra: object = {}) => useSettings.setState({ settings: {
  ...DEFAULT_SETTINGS, usagePercentMode: 'remaining',
  claudeAccounts: [account('one'), account('two'), account('box', { host: 'me@box' }), account('new', { pending: true })],
  ...extra
} })
const expired: ClaudeUsage = { ...claude, status: 'error', limits: [], loginExpired: 'renewable' }

it('⟳ refreshes the system row and every local account row, even with the popover closed', async () => {
  withAccounts()
  const refresh = vi.fn(async (_id?: string) => claude)
  await mountWith({ refresh, providers: async () => [] })
  expect(host.querySelector('.usage-popover')).toBeNull()

  await clickRefresh()

  expect(refresh.mock.calls.map(([id]) => id)).toEqual([undefined, 'one', 'two'])
})

it('⟳ replaces an expired row in place, without waiting for a slower account', async () => {
  withAccounts()
  const refresh = (id?: string) => id === 'two' ? new Promise<ClaudeUsage>(() => {}) : Promise.resolve(claude)
  await openWith({ fetch: async (id?: string) => (id ? expired : claude), refresh, providers: async () => [] })
  const empties = () => [...host.querySelectorAll('.usage-popover__empty')].map((e) => e.textContent)
  expect(empties()).toEqual(Array(2).fill('Login expired — press refresh to renew it.'))

  await clickRefresh()

  expect(empties()).toEqual(['Login expired — press refresh to renew it.'])
})

it('⟳ leaves the account rows alone while Claude is hidden', async () => {
  withAccounts({ hiddenUsageProviders: ['claude'] })
  const refresh = vi.fn(async (_id?: string) => claude)
  await mountWith({ refresh, providers: async () => [grokRecovered] })

  await clickRefresh()

  expect(refresh.mock.calls.map(([id]) => id)).toEqual([undefined])
})

describe('with no system login and no other provider', () => {
  const none: ClaudeUsage = { ...claude, status: 'unavailable', limits: [] }
  const bridge = (refresh: (id?: string) => Promise<ClaudeUsage>) => ({
    fetch: async (id?: string) => (id ? expired : none), refresh, providers: async () => []
  })

  it('names the pill while no account has been read yet, instead of leaving it empty', async () => {
    withAccounts()
    await mountWith(bridge(async () => none))
    expect(host.querySelector('.usage-pill__summary')?.textContent).toBe('Usage')
  })

  it('keeps ⟳ mounted for local accounts, so an expired login can still be renewed', async () => {
    withAccounts()
    const refresh = vi.fn(async (id?: string) => (id ? claude : none))
    await openWith(bridge(refresh))
    expect(host.querySelector('.usage-pill__summary')?.textContent).toBe('⚠')
    expect(host.textContent).toContain('Login expired — press refresh to renew it.')

    await clickRefresh()

    expect(refresh.mock.calls.map(([id]) => id)).toEqual([undefined, 'one', 'two'])
    expect(host.textContent).not.toContain('Login expired')
    expect(host.querySelectorAll('.usage-row')).toHaveLength(2)
  })

  it.each([
    ['there are no local accounts', { claudeAccounts: [account('box', { host: 'me@box' }), account('new', { pending: true })] }],
    ['Claude is hidden', { hiddenUsageProviders: ['claude'] }]
  ])('renders nothing when %s', async (_n, extra) => {
    withAccounts(extra)
    await mountWith(bridge(async () => none))
    expect(host.querySelector('.usage-indicator')).toBeNull()
  })
})

// The indicator is scoped to the machine of the active project (lib/usageScope.ts). The refresh
// button can now start the Claude CLI on THIS machine, so the rule has a second reason to hold: on
// an SSH project a click is about the host's numbers and must not touch a local login.
describe('on an SSH project', () => {
  const none: ClaudeUsage = { ...claude, status: 'unavailable', limits: [] }
  const hostRow: RemoteAccountUsage = { hostKey: 'me@box', accountId: null, label: 'me@box', usage: claude }
  const sshProject = {
    id: 'p', name: 'p', nodes: [], ssh: { server: { host: 'box', user: 'me', port: 22 }, remoteCwd: '/srv' }
  }

  beforeEach(() => {
    useProjects.setState({ projects: [sshProject] as never, activeProjectId: 'p' })
    useSshConn.setState({ byProject: { p: { controlPath: '/p' } } as never })
  })
  afterEach(() => {
    useProjects.setState({ projects: [], activeProjectId: '' })
    useSshConn.setState({ byProject: {} })
  })

  it('⟳ re-reads the host only: no local account is refreshed, so nothing is renewed on this machine', async () => {
    withAccounts()
    const refresh = vi.fn(async (_id?: string) => claude)
    const remote = vi.fn(async (_q?: { hostKey?: string; force?: boolean }) => [hostRow])
    await mountWith({ refresh, remote, providers: async () => [] })

    await clickRefresh()

    expect(refresh).not.toHaveBeenCalled()
    expect(remote).toHaveBeenLastCalledWith({ hostKey: 'me@box', force: true })
  })

  it('local account rows do not keep the control mounted when the host has nothing to show', async () => {
    withAccounts()
    await mountWith({
      fetch: async (id?: string) => (id ? expired : none), remote: async () => [], providers: async () => []
    })
    expect(host.querySelector('.usage-indicator')).toBeNull()
  })
})
