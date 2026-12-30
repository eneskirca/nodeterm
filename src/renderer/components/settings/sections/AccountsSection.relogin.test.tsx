// @vitest-environment jsdom
// Follow-up to #1540: opening Settings → Accounts names the login each machine has now.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { SshServer } from '@shared/ssh'
import { AccountsSection } from './AccountsSection'
import { useProjects } from '../../../state/projects'
import { useSettings } from '../../../state/settings'
import { useSshConn } from '../../../state/sshConn'
import { useSshServers } from '../../../state/sshServers'
import { useSystemCodexAccount } from '../../../state/systemCodexAccount'

const box = { id: 's1', host: 'box', user: 'dev', label: 'Box' } as SshServer
const BOX = 'dev@box'
let now = 1_000_000
let emails: Record<string, string | null>
const systemIdentity = vi.fn(async (ctx?: { projectId?: string }) => ({
  email: emails[ctx?.projectId ?? 'local']
}))
let host: HTMLElement
let root: Root
const show = (isActive: boolean): Promise<void> =>
  act(async () => root.render(<AccountsSection isActive={isActive} />))
const panel = (remote: boolean): string =>
  [...host.querySelectorAll('section[aria-label^="Accounts on"]')].find(
    (p) => (p.getAttribute('aria-label') === `Accounts on ${BOX}`) === remote
  )?.textContent ?? ''

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  now += 10_000_000 // the stores remember their last read across tests
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  systemIdentity.mockClear()
  emails = { local: 'a@example.com', p1: null }
  useSystemCodexAccount.setState({ email: null, remoteEmails: {} })
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, hydrated: true })
  useSshServers.setState({ servers: [box] })
  useProjects.setState({
    projects: [{ id: 'p1', name: 'box', nodes: [], ssh: { server: box, remoteCwd: '/srv' } } as never],
    activeProjectId: 'p1'
  })
  useSshConn.setState({ byProject: { p1: {} } as never })
  window.nodeTerminal = {
    usage: { fetch: async () => null, onUpdate: () => () => {} },
    ssh: { list: async () => [box] },
    settings: { save: async () => {} },
    codexAccounts: { systemIdentity, identity: async () => null }
  } as unknown as typeof window.nodeTerminal
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  await useSettings.getState().flush()
  useSettings.setState({ settings: DEFAULT_SETTINGS })
  useSshConn.setState({ byProject: {} })
  useSshServers.setState({ servers: [] })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows a system Codex login that changed on this machine and one that appeared on a host', async () => {
  await show(true)
  expect(panel(false)).toContain('a@example.com')
  expect(panel(true)).toContain(`~/.codex on ${BOX}`)
  await show(false)
  emails = { local: 'b@example.com', p1: 'c@example.com' }
  now += 30_000
  await show(true)
  expect(panel(false)).toContain('b@example.com')
  expect(panel(false)).not.toContain('a@example.com')
  expect(panel(true)).toContain('c@example.com')
  expect(panel(false)).not.toContain('c@example.com')
})

it('does not ask a host again on a re-render or a quick reopen', async () => {
  await show(true)
  await act(async () => useSshConn.setState({ byProject: { p1: {} } as never }))
  await show(false)
  now += 10_000
  await show(true)
  expect(systemIdentity.mock.calls.filter(([ctx]) => ctx)).toHaveLength(1)
})

it('keeps the generic text where the shell has no Codex accounts', async () => {
  systemIdentity.mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'E_UNSUPPORTED' }))
  await show(true)
  expect(panel(false)).toContain('~/.codex')
  expect(panel(false)).not.toContain('@example.com')
  systemIdentity.mockReset()
  systemIdentity.mockImplementation(async (ctx?: { projectId?: string }) => ({
    email: emails[ctx?.projectId ?? 'local']
  }))
})

it('a managed account logged in as someone else shows, and saves, the new email', async () => {
  const usageRead = vi.fn(async (id?: string) => (id ? { email: 'b@example.com', status: 'ok', limits: [] } : null))
  Object.assign(window.nodeTerminal, {
    usage: { fetch: usageRead, onUpdate: () => () => {} },
    codexAccounts: { systemIdentity, identity: async () => ({ email: 'd@example.com' }) }
  })
  useSettings.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      claudeAccounts: [{ id: 'cl', label: 'Work', email: 'a@example.com', createdAt: 1 }],
      codexAccounts: [
        { id: 'cx', label: 'c@example.com', email: 'c@example.com' },
        { id: 'cr', label: 'Host', email: 'c@example.com', host: BOX }
      ]
    }
  })
  await show(false)
  expect(usageRead).not.toHaveBeenCalledWith('cl')
  await show(true)
  const { claudeAccounts, codexAccounts } = useSettings.getState().settings
  expect(claudeAccounts).toEqual([{ id: 'cl', label: 'Work', email: 'b@example.com', createdAt: 1 }])
  expect(codexAccounts).toEqual([
    { id: 'cx', label: 'd@example.com', email: 'd@example.com' },
    { id: 'cr', label: 'Host', email: 'd@example.com', host: BOX }
  ])
  expect(panel(false)).toContain('b@example.com')
  expect(panel(true)).toContain('d@example.com')
  // The write does not start another round of reads.
  expect(usageRead.mock.calls.filter(([id]) => id === 'cl')).toHaveLength(1)
})
