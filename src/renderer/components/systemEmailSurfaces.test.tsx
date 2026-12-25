// @vitest-environment jsdom
// Issue #1539: Settings and the usage popover name the system login from ONE store, and opening
// either asks main again, so a `claude /login` done meanwhile shows without a restart.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ClaudeUsage } from '@shared/types'
import { useSettings } from '../state/settings'
import { useSystemAccount } from '../state/systemAccount'
import { AccountsSection } from './settings/sections/AccountsSection'
import { UsageIndicator } from './UsageIndicator'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const snap = (email: string | null, status: ClaudeUsage['status'] = 'ok'): ClaudeUsage => ({
  limits: [], session: null, weekly: null, email, updatedAt: Date.now(), status
})
let current: ClaudeUsage
const listeners = new Set<(u: ClaudeUsage) => void>()
const push = (u: ClaudeUsage): void => listeners.forEach((l) => l(u))
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  current = snap('a@example.com')
  useSystemAccount.setState({ email: null })
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, claudeAccounts: [] } })
  window.nodeTerminal = {
    usage: {
      fetch: vi.fn(async () => current),
      refresh: vi.fn(async () => current),
      providers: async () => [],
      onUpdate: (l: (u: ClaudeUsage) => void) => {
        listeners.add(l)
        return () => listeners.delete(l)
      }
    },
    ssh: { list: async () => [] },
    codexAccounts: { systemIdentity: async () => null, identity: async () => null },
    settings: { save: async () => {} }
  } as unknown as typeof window.nodeTerminal
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useSettings.setState({ settings: DEFAULT_SETTINGS })
})

it('opening Settings → Accounts shows the login that is current now', async () => {
  await act(async () => root.render(<AccountsSection isActive={false} />))
  expect(useSystemAccount.getState().email).toBe('a@example.com')
  current = snap('b@example.com')
  await act(async () => root.render(<AccountsSection isActive />))
  expect(host.textContent).toContain('b@example.com')
  expect(host.textContent).not.toContain('a@example.com')
})

it('opening the usage popover reads the login again, for every surface', async () => {
  await act(async () => root.render(<UsageIndicator />))
  current = snap('b@example.com')
  await act(async () => host.querySelector<HTMLButtonElement>('.usage-pill')!.click())
  expect(host.querySelector('.usage-account__email')?.textContent).toBe('b@example.com')
  expect(useSystemAccount.getState().email).toBe('b@example.com')
})

it('the popover keeps the email the rest of the app shows through a failed read', async () => {
  await act(async () => root.render(<UsageIndicator />))
  current = snap(null, 'error')
  await act(async () => {
    push(current)
    host.querySelector<HTMLButtonElement>('.usage-pill')!.click()
  })
  expect(host.querySelector('.usage-account__email')?.textContent).toBe('a@example.com')
})

it('follows a push with no usage indicator on screen', async () => {
  await act(async () => root.render(<AccountsSection isActive />))
  expect(host.textContent).toContain('a@example.com')
  await act(async () => push(snap('b@example.com')))
  expect(host.textContent).toContain('b@example.com')
})
