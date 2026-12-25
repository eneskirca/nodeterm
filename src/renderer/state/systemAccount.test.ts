import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeUsage, RemoteAccountUsage } from '@shared/types'
import { noteRemoteSystemEmails, useSystemAccount } from './systemAccount'
import { systemAccountDisplayOn } from './workspace'

const usage = (email: string | null): ClaudeUsage => ({ email }) as ClaudeUsage

describe('systemAccountDisplayOn', () => {
  const local = { label: 'Personal', email: 'me@local.dev' }

  it('names a local project after this machine', () => {
    expect(systemAccountDisplayOn(undefined, local)).toBe('Personal')
    expect(systemAccountDisplayOn(undefined, { email: 'me@local.dev' })).toBe('me@local.dev')
  })

  it('never borrows this machine\'s label or email for an SSH project', () => {
    expect(systemAccountDisplayOn('root@box', local)).toBe('System account (root@box)')
  })

  it('shows the host\'s own login once it is known', () => {
    expect(systemAccountDisplayOn('root@box', local, 'ops@server.dev')).toBe('ops@server.dev')
  })
})

describe('noteRemoteSystemEmails', () => {
  beforeEach(() => useSystemAccount.setState({ remoteEmails: {} }))

  it('records only a host\'s SYSTEM Claude row', () => {
    const rows = [
      { hostKey: 'root@box', accountId: null, label: 'root@box', usage: usage('ops@server.dev') },
      { hostKey: 'root@box', accountId: 'acct1', label: 'Work', usage: usage('work@server.dev') },
      { hostKey: 'root@other', accountId: null, label: 'x', provider: 'codex', usage: {} }
    ] as RemoteAccountUsage[]
    noteRemoteSystemEmails(rows)
    expect(useSystemAccount.getState().remoteEmails).toEqual({ 'root@box': 'ops@server.dev' })
  })

  it('keeps a known email when a later read carries none', () => {
    noteRemoteSystemEmails([{ hostKey: 'root@box', accountId: null, label: 'h', usage: usage('ops@server.dev') }])
    noteRemoteSystemEmails([{ hostKey: 'root@box', accountId: null, label: 'h', usage: usage(null) }])
    expect(useSystemAccount.getState().remoteEmails['root@box']).toBe('ops@server.dev')
  })
})

// Issue #1539: the label was read once per app session, so a `claude /login` never reached it.
describe('the local system email', () => {
  type Store = typeof import('./systemAccount')
  const snap = (email: string | null, status: ClaudeUsage['status'] = 'ok'): ClaudeUsage =>
    ({ email, status, limits: [], session: null, weekly: null, updatedAt: 1 })
  let store: Store['useSystemAccount']
  let push: (u: ClaudeUsage) => void
  const fetch = vi.fn<() => Promise<ClaudeUsage>>()
  const onUpdate = vi.fn((cb: (u: ClaudeUsage) => void) => {
    push = cb
    return () => {}
  })
  const email = (): string | null => store.getState().email
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

  beforeEach(async () => {
    fetch.mockReset()
    onUpdate.mockClear()
    vi.stubGlobal('window', { nodeTerminal: { usage: { fetch, onUpdate } } })
    vi.resetModules() // the subscription is once per app session
    store = (await import('./systemAccount')).useSystemAccount
  })
  afterEach(() => vi.unstubAllGlobals())

  const signedInAs = async (who: string): Promise<void> => {
    fetch.mockResolvedValue(snap(who))
    store.getState().ensure()
    await settle()
    expect(email()).toBe(who)
  }

  it('follows a pushed snapshot that carries another login', async () => {
    await signedInAs('a@example.com')
    push(snap('b@example.com'))
    expect(email()).toBe('b@example.com')
  })

  it('asks again after a first read that failed', async () => {
    fetch.mockRejectedValueOnce(new Error('offline'))
    store.getState().ensure()
    await settle()
    expect(email()).toBeNull()
    await signedInAs('a@example.com')
  })

  it('asks again after a first read that came back empty', async () => {
    fetch.mockResolvedValueOnce(snap(null, 'unavailable'))
    store.getState().ensure()
    await settle()
    await signedInAs('a@example.com')
  })

  it('subscribes once, and shares one read between concurrent askers', async () => {
    fetch.mockResolvedValue(snap('a@example.com'))
    for (let i = 0; i < 5; i++) store.getState().ensure()
    await settle()
    store.getState().ensure() // known now: nothing to ask
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('refresh asks again even when an email is known', async () => {
    await signedInAs('a@example.com')
    fetch.mockResolvedValue(snap('b@example.com'))
    store.getState().refresh()
    await settle()
    expect(email()).toBe('b@example.com')
  })

  it.each(['ok', 'error'] as const)('keeps the known email through an email-less %s read', async (status) => {
    await signedInAs('a@example.com')
    push(snap(null, status))
    expect(email()).toBe('a@example.com')
  })

  it('drops the email once there is no usable login', async () => {
    await signedInAs('a@example.com')
    push(snap(null, 'unavailable'))
    expect(email()).toBeNull()
  })
})
