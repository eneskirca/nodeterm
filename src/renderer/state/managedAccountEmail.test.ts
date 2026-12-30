import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ClaudeAccount, type ClaudeUsage, type RemoteAccountUsage } from '@shared/types'
import { useSettings } from './settings'
import {
  followLiveEmail,
  noteClaudeAccountUsage,
  noteRemoteClaudeAccountUsage,
  refreshLocalManagedEmails,
  refreshRemoteCodexEmails
} from './managedAccountEmail'

const A = 'a@example.com'
const B = 'b@example.com'
const acct = (over: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  id: 'x', label: A, email: A, createdAt: 7, ...over
})
const usage = (email: string | null, status: ClaudeUsage['status'] = 'ok'): ClaudeUsage => ({
  limits: [], session: null, weekly: null, email, updatedAt: 1, status
})

describe('followLiveEmail', () => {
  it('moves the email, and a label that was the old email, and nothing else', () => {
    const before = acct({ color: '#fff', configDir: '/x' })
    expect(followLiveEmail([before], { id: 'x', email: B })).toEqual([{ ...before, email: B, label: B }])
  })

  it.each(['New account', 'New Codex account'])('replaces the generated label %s', (label) => {
    expect(followLiveEmail([acct({ label })], { id: 'x', email: B })[0]).toMatchObject({ label: B, email: B })
  })

  it('keeps a label the user chose', () => {
    expect(followLiveEmail([acct({ label: 'Work' })], { id: 'x', email: B })[0]).toMatchObject({
      label: 'Work', email: B
    })
  })

  it('names an account that was linked before it was logged in, keeping its folder label', () => {
    const linked = acct({ label: '.claude-2', email: undefined, configDir: '/home/u/.claude-2' })
    expect(followLiveEmail([linked], { id: 'x', email: B })[0]).toMatchObject({ label: '.claude-2', email: B })
  })

  it.each([[null], [undefined], [''], ['  '], [A]])('returns the same list for a live email of %j', (email) => {
    const list = [acct()]
    expect(followLiveEmail(list, { id: 'x', email })).toBe(list)
  })

  it('leaves a pending account to its own login wait', () => {
    const list = [acct({ pending: true })]
    expect(followLiveEmail(list, { id: 'x', email: B })).toBe(list)
  })

  it('never revives a removed account', () => {
    const list = [acct({ id: 'other' })]
    expect(followLiveEmail(list, { id: 'x', email: B })).toBe(list)
  })

  it('never applies one machine’s identity to another machine’s account', () => {
    const remote = [acct({ host: 'u@one' })]
    expect(followLiveEmail(remote, { id: 'x', email: B })).toBe(remote)
    expect(followLiveEmail(remote, { id: 'x', host: 'u@two', email: B })).toBe(remote)
    const local = [acct()]
    expect(followLiveEmail(local, { id: 'x', host: 'u@one', email: B })).toBe(local)
    expect(followLiveEmail(remote, { id: 'x', host: 'u@one', email: B })[0].email).toBe(B)
  })
})

describe('the saved lists', () => {
  const update = vi.spyOn(useSettings.getState(), 'update')
  const settings = () => useSettings.getState().settings
  const claude = (list: ClaudeAccount[]): void => {
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, claudeAccounts: list }, update })
  }
  let now = 1_000_000
  beforeEach(() => {
    update.mockClear()
    now += 10_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
  })
  afterEach((): void => {
    vi.unstubAllGlobals()
    useSettings.setState({ settings: DEFAULT_SETTINGS })
  })

  it('a usage read that names another login is saved once, on the current list', () => {
    claude([acct(), acct({ id: 'y', label: 'Edited meanwhile' })])
    noteClaudeAccountUsage('x', usage(B))
    expect(settings().claudeAccounts.map((a) => [a.id, a.label, a.email])).toEqual([
      ['x', B, B], ['y', 'Edited meanwhile', A]
    ])
    noteClaudeAccountUsage('x', usage(B))
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('a read without an email, or no read at all, writes nothing', () => {
    claude([acct()])
    noteClaudeAccountUsage('x', usage(null, 'unavailable'))
    noteClaudeAccountUsage('x', usage(null, 'error'))
    noteClaudeAccountUsage('x', null)
    expect(update).not.toHaveBeenCalled()
  })

  it('a host’s rows reach that host’s managed Claude accounts only', () => {
    claude([acct({ host: 'u@one' }), acct({ id: 'y', host: 'u@two' })])
    const row = (over: Partial<RemoteAccountUsage>): RemoteAccountUsage =>
      ({ hostKey: 'u@one', accountId: 'x', label: '', usage: usage(B), ...over }) as RemoteAccountUsage
    noteRemoteClaudeAccountUsage([
      row({ accountId: null }),
      row({ accountId: 'y' }),
      row({ provider: 'codex' } as never)
    ])
    expect(update).not.toHaveBeenCalled()
    noteRemoteClaudeAccountUsage([row({})])
    expect(settings().claudeAccounts.map((a) => a.email)).toEqual([B, A])
  })

  const stub = (identity: unknown, fetch: unknown = async () => null): void => {
    vi.stubGlobal('window', { nodeTerminal: { codexAccounts: { identity }, usage: { fetch } } })
  }

  it('the local refresh asks for settled accounts of this machine only', async () => {
    useSettings.setState({
      update,
      settings: {
        ...DEFAULT_SETTINGS,
        claudeAccounts: [acct(), acct({ id: 'p', pending: true }), acct({ id: 'r', host: 'u@one' })],
        codexAccounts: [
          { id: 'cx', label: A, email: A },
          { id: 'cp', label: 'New Codex account', pending: true },
          { id: 'cr', label: A, email: A, host: 'u@one' }
        ]
      }
    })
    const fetch = vi.fn(async () => usage(B))
    const identity = vi.fn(async () => ({ email: B }))
    stub(identity, fetch)
    refreshLocalManagedEmails()
    await vi.waitFor(() => expect(settings().codexAccounts[0]).toEqual({ id: 'cx', label: B, email: B }))
    expect(settings().claudeAccounts.map((a) => a.email)).toEqual([B, A, A])
    expect(fetch.mock.calls).toEqual([['x']])
    expect(identity.mock.calls).toEqual([['cx']])
    expect(settings().codexAccounts.slice(1).map((a) => a.email)).toEqual([undefined, A])
  })

  it('a failed identity read changes nothing', async () => {
    useSettings.setState({
      update,
      settings: { ...DEFAULT_SETTINGS, claudeAccounts: [acct()], codexAccounts: [{ id: 'cx', label: A, email: A }] }
    })
    const identity = vi
      .fn()
      .mockRejectedValueOnce(new Error('unsupported'))
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ email: null })
    stub(identity, async () => { throw new Error('offline') })
    for (let i = 0; i < 3; i++) {
      refreshLocalManagedEmails()
      await new Promise((r) => setTimeout(r, 0))
    }
    expect(identity).toHaveBeenCalledTimes(3)
    expect(update).not.toHaveBeenCalled()
  })

  it('a remote Codex account is asked over its own connected host, at most once per 30 s', async () => {
    useSettings.setState({
      update,
      settings: {
        ...DEFAULT_SETTINGS,
        codexAccounts: [
          { id: 'c1', label: 'Work', email: A, host: 'u@one' },
          { id: 'c2', label: A, email: A, host: 'u@off' },
          { id: 'c3', label: A, email: A }
        ]
      }
    })
    const identity = vi.fn(async () => ({ email: B }))
    stub(identity)
    const projectFor = (h?: string): string | undefined => (h === 'u@one' ? 'p1' : undefined)
    refreshRemoteCodexEmails(projectFor)
    refreshRemoteCodexEmails(projectFor)
    await vi.waitFor(() => expect(settings().codexAccounts[0]).toMatchObject({ label: 'Work', email: B }))
    expect(identity.mock.calls).toEqual([['c1', { projectId: 'p1' }]])
    now += 29_999
    refreshRemoteCodexEmails(projectFor)
    expect(identity).toHaveBeenCalledTimes(1)
    now += 1
    refreshRemoteCodexEmails(projectFor)
    expect(identity).toHaveBeenCalledTimes(2)
  })
})
