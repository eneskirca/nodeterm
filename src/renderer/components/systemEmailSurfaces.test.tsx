// @vitest-environment jsdom
// Issue #1539: Settings and the usage popover name the system login from ONE store, and opening
// either asks main again, so a `claude /login` done meanwhile shows without a restart.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ClaudeUsage } from '@shared/types'
import { useSettings } from '../state/settings'
import { useProjects } from '../state/projects'
import { useSshConn } from '../state/sshConn'
import { useSystemAccount } from '../state/systemAccount'
import { AccountsSection } from './settings/sections/AccountsSection'
import { AccountChip, useAccountChip } from './AccountChip'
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

it('a managed account that the popover reads as another login is saved, and its chip follows', async () => {
  useSettings.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      claudeAccounts: [{ id: 'm', label: 'a@example.com', email: 'a@example.com', createdAt: 1 }]
    }
  })
  const Chip = (): React.JSX.Element | null => <AccountChip chip={useAccountChip('m', undefined)} />
  await act(async () => root.render(<><UsageIndicator /><Chip /></>))
  expect(host.querySelector('[title*="a@example.com"]')).toBeTruthy()
  current = snap('b@example.com')
  await act(async () => host.querySelector<HTMLButtonElement>('.usage-pill')!.click())
  expect(useSettings.getState().settings.claudeAccounts).toEqual([
    { id: 'm', label: 'b@example.com', email: 'b@example.com', createdAt: 1 }
  ])
  expect(host.querySelector('[title*="a@example.com"]')).toBeNull()
  expect(host.querySelector('[title*="b@example.com"]')).toBeTruthy()
})

it('on an SSH project, the host’s usage rows update that host’s managed account', async () => {
  const server = { id: 's1', host: 'box', user: 'dev', label: 'Box' }
  const rows = [
    { hostKey: 'dev@box', accountId: 'm', label: 'Work', usage: snap('b@example.com') },
    { hostKey: 'dev@box', accountId: null, label: 'System', usage: snap('host@example.com') }
  ]
  Object.assign(window.nodeTerminal.usage, { remote: async () => rows })
  useSettings.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      claudeAccounts: [
        { id: 'm', label: 'Work', email: 'a@example.com', host: 'dev@box', createdAt: 1 },
        { id: 'l', label: 'Local', email: 'a@example.com', createdAt: 1 }
      ]
    }
  })
  const before = useProjects.getState()
  useProjects.setState({
    projects: [{ id: 'p1', name: 'box', nodes: [], ssh: { server, remoteCwd: '/srv' } } as never],
    activeProjectId: 'p1'
  })
  useSshConn.setState({ byProject: { p1: {} } as never })
  try {
    await act(async () => root.render(<UsageIndicator />))
    expect(useSettings.getState().settings.claudeAccounts.map((a) => a.email)).toEqual([
      'b@example.com', 'a@example.com'
    ])
  } finally {
    useSshConn.setState({ byProject: {} })
    useProjects.setState({ projects: before.projects, activeProjectId: before.activeProjectId })
  }
})
