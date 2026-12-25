import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const systemIdentity = vi.fn()
let focus: (() => void) | undefined
let now = 1_000_000

/** Fresh store per test: the read bookkeeping is module state. */
async function freshStore() {
  vi.resetModules()
  focus = undefined
  vi.stubGlobal('window', {
    nodeTerminal: { codexAccounts: { systemIdentity } },
    addEventListener: (type: string, fn: () => void) => {
      if (type === 'focus') focus = fn
    }
  })
  return (await import('./systemCodexAccount')).useSystemCodexAccount
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}
const later = (ms: number): void => {
  now += ms
}

beforeEach(() => {
  systemIdentity.mockReset()
  now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useSystemCodexAccount.refresh (this machine)', () => {
  it('follows a login that changed since the last read', async () => {
    systemIdentity.mockResolvedValue({ email: 'a@example.com' })
    const store = await freshStore()
    store.getState().refresh()
    await settle()
    expect(store.getState().email).toBe('a@example.com')
    expect(systemIdentity).toHaveBeenCalledWith()
    systemIdentity.mockResolvedValue({ email: 'b@example.com' })
    later(5_000)
    store.getState().refresh()
    await settle()
    expect(store.getState().email).toBe('b@example.com')
  })

  it.each([
    ['rejects', () => Promise.reject(new Error('unreadable'))],
    ['answers null', () => Promise.resolve(null)]
  ])('a first read that %s is retried by a later trigger', async (_name, fail) => {
    systemIdentity.mockImplementationOnce(fail)
    const store = await freshStore()
    store.getState().refresh()
    await settle()
    expect(store.getState().email).toBeNull()
    systemIdentity.mockResolvedValue({ email: 'a@example.com' })
    later(5_000)
    store.getState().refresh()
    await settle()
    expect(store.getState().email).toBe('a@example.com')
  })

  it.each([
    ['rejects', () => Promise.reject(new Error('unreadable'))],
    ['answers null', () => Promise.resolve(null)]
  ])('a read that %s keeps the known email', async (_name, fail) => {
    systemIdentity.mockResolvedValueOnce({ email: 'a@example.com' }).mockImplementation(fail)
    const store = await freshStore()
    store.getState().refresh()
    await settle()
    later(5_000)
    store.getState().refresh()
    await settle()
    expect(systemIdentity).toHaveBeenCalledTimes(2)
    expect(store.getState().email).toBe('a@example.com')
  })

  it('an answer that names no email clears the old one', async () => {
    systemIdentity
      .mockResolvedValueOnce({ email: 'a@example.com' })
      .mockResolvedValue({ email: null })
    const store = await freshStore()
    store.getState().refresh()
    await settle()
    later(5_000)
    store.getState().refresh()
    await settle()
    expect(store.getState().email).toBeNull()
  })

  it('asks once while a read is in flight, and once per 2 s after it', async () => {
    let answer: (v: unknown) => void = () => {}
    systemIdentity.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    systemIdentity.mockResolvedValue({ email: 'a@example.com' })
    const store = await freshStore()
    store.getState().refresh()
    later(60_000)
    store.getState().refresh()
    expect(systemIdentity).toHaveBeenCalledTimes(1)
    answer({ email: 'a@example.com' })
    await settle()
    store.getState().refresh()
    await settle()
    expect(systemIdentity).toHaveBeenCalledTimes(2)
    later(1_999)
    store.getState().refresh()
    expect(systemIdentity).toHaveBeenCalledTimes(2)
    later(1)
    store.getState().refresh()
    expect(systemIdentity).toHaveBeenCalledTimes(3)
  })

  it('returning to the window re-reads this machine, never a host', async () => {
    systemIdentity.mockResolvedValue({ email: 'a@example.com' })
    const store = await freshStore()
    store.getState().refresh()
    store.getState().refreshRemote('u@box', 'proj-1')
    await settle()
    systemIdentity.mockClear()
    systemIdentity.mockResolvedValue({ email: 'b@example.com' })
    later(3_600_000)
    focus!()
    await settle()
    expect(store.getState().email).toBe('b@example.com')
    expect(systemIdentity.mock.calls).toEqual([[]])
  })
})

describe('useSystemCodexAccount.refreshRemote (an SSH host)', () => {
  it('a host that was not logged in shows the login that happens afterwards', async () => {
    systemIdentity.mockResolvedValue({ email: null })
    const store = await freshStore()
    store.getState().refreshRemote('u@box', 'proj-1')
    await settle()
    expect(store.getState().remoteEmails['u@box']).toBeNull()
    systemIdentity.mockResolvedValue({ email: 'a@example.com' })
    later(30_000)
    store.getState().refreshRemote('u@box', 'proj-1')
    await settle()
    expect(store.getState().remoteEmails['u@box']).toBe('a@example.com')
    expect(systemIdentity).toHaveBeenLastCalledWith({ projectId: 'proj-1' })
  })

  it('runs at most one read per host in 30 s, failed ones included', async () => {
    systemIdentity.mockResolvedValue(null)
    const store = await freshStore()
    store.getState().refreshRemote('u@box', 'proj-1')
    store.getState().refreshRemote('u@box', 'proj-1')
    await settle()
    later(29_999)
    store.getState().refreshRemote('u@box', 'proj-1')
    expect(systemIdentity).toHaveBeenCalledTimes(1)
    later(1)
    store.getState().refreshRemote('u@box', 'proj-1')
    expect(systemIdentity).toHaveBeenCalledTimes(2)
  })

  it('an unreachable host keeps the email it had', async () => {
    systemIdentity.mockResolvedValueOnce({ email: 'a@example.com' }).mockResolvedValue(null)
    const store = await freshStore()
    store.getState().refreshRemote('u@box', 'proj-1')
    await settle()
    later(30_000)
    store.getState().refreshRemote('u@box', 'proj-1')
    await settle()
    expect(systemIdentity).toHaveBeenCalledTimes(2)
    expect(store.getState().remoteEmails['u@box']).toBe('a@example.com')
  })

  it('keeps every machine in its own slot', async () => {
    systemIdentity.mockImplementation(async (ctx?: { projectId: string }) => ({
      email: `${ctx?.projectId ?? 'local'}@example.com`
    }))
    const store = await freshStore()
    store.getState().refreshRemote('u@one', 'p-a')
    store.getState().refreshRemote('u@two', 'p-b')
    await settle()
    expect(store.getState().email).toBeNull()
    expect(store.getState().remoteEmails).toEqual({
      'u@one': 'p-a@example.com',
      'u@two': 'p-b@example.com'
    })
  })
})
