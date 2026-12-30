// ⟳ on a linked/managed account whose access token has expired: core has the CLI renew the login,
// then reads usage. The runner, clock, credentials and network are all fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { IPC } from '../../shared/ipc'
import type { ClaudeUsage } from '../../shared/types'
import { initPlatform, resetPlatformForTests } from '../platform'
import { fakePlatform, type FakePlatform } from '../platform-fake'
import { registerClaudeAccountsSource, resetClaudeAccountsSourceForTests } from '../claude-config-dir'
import type { RenewalOutcome } from './claude-login-renewal'
import { parseCreds, startUsageService, type UsageService } from './usage-service'

const { keychain } = vi.hoisted(() => ({ keychain: vi.fn() }))
vi.mock('child_process', () => ({ execFile: keychain }))
vi.mock('fs', async (original) => {
  const actual = await original<typeof import('fs')>()
  return { ...actual, promises: { ...actual.promises, readFile: vi.fn() } }
})
vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>()
  return { ...actual, default: { ...actual, homedir: () => '/fixture-home' } }
})

const T0 = 1_800_000_000_000
const HOUR = 3_600_000
const EXPIRED = T0 - 1000
const VALID = T0 + 8 * HOUR

let files: Record<string, string>
let platform: FakePlatform
let service: UsageService | undefined
const renewLogin = vi.fn<(dir: string) => Promise<RenewalOutcome>>()
const ok = (): Response =>
  new Response(JSON.stringify({ limits: [{ kind: 'session', group: 'session', percent: 40 }] }))
const limited = (): Response => new Response('{}', { status: 429 })
const fetchStub = vi.fn(async (_url: string, _init: RequestInit) => ok())

const dirOf = (id: string): string => (id ? `/meter-${id}` : '/fixture-home/.claude')
const login = (id: string, expiresAt?: number, token = 'old'): void => {
  files[`${dirOf(id)}/.credentials.json`] = JSON.stringify({
    claudeAiOauth: { accessToken: token, email: `${id || 'me'}@example.test`, expiresAt }
  })
}
const renewsTo = (expiresAt: number): void => {
  renewLogin.mockImplementation(async (dir) => {
    login(dir.replace('/meter-', ''), expiresAt, 'new')
    return 'attempted'
  })
}
const refresh = (id?: string): Promise<ClaudeUsage> =>
  platform.handlers[IPC.usageRefresh](id) as Promise<ClaudeUsage>
const fetchCached = (id?: string): Promise<ClaudeUsage> =>
  platform.handlers[IPC.usageFetch](id) as Promise<ClaudeUsage>
const tokensSent = (): string[] =>
  fetchStub.mock.calls.map(([, init]) => (init.headers as Record<string, string>).authorization)

beforeEach(() => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  files = {}
  platform = fakePlatform({ userDataDir: '/fixture-data' })
  initPlatform(platform)
  registerClaudeAccountsSource(() => [
    { id: 'a', label: 'A', createdAt: 0, configDir: '/meter-a' },
    { id: 'b', label: 'B', createdAt: 0, configDir: '/meter-b' },
    { id: 'ssh', label: 'S', createdAt: 0, host: 'me@box' }
  ])
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.mocked(fs.readFile).mockImplementation(async (file) => {
    const raw = files[String(file).replace(/\\/g, '/')] // `path.join` answers `\` on Windows
    if (raw === undefined) throw new Error('fixture missing')
    return raw
  })
  keychain.mockReset()
  keychain.mockImplementation((_cmd, _args, cb) => cb(new Error('fixture missing')))
  fetchStub.mockReset()
  fetchStub.mockImplementation(async () => ok())
  renewLogin.mockReset()
  renewLogin.mockResolvedValue('attempted')
  vi.stubGlobal('fetch', fetchStub)
  service = startUsageService({ shouldPoll: () => false, renewLogin })
})

afterEach(() => {
  service?.dispose()
  service = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  resetClaudeAccountsSourceForTests()
  resetPlatformForTests()
})

describe('parseCreds expiry', () => {
  it('reads expiresAt beside the token, and nothing it cannot use', () => {
    const at = (expiresAt: unknown): number | null =>
      parseCreds(JSON.stringify({ claudeAiOauth: { accessToken: 't', expiresAt } })).expiresAt
    expect(at(EXPIRED)).toBe(EXPIRED)
    for (const bad of [undefined, null, 0, -1, 'soon']) expect(at(bad)).toBeNull()
  })

  it('does not take seconds (or a lifetime) for a millisecond expiry', () => {
    const at = (expiresAt: unknown): number | null =>
      parseCreds(JSON.stringify({ claudeAiOauth: { accessToken: 't', expiresAt } })).expiresAt
    for (const notMs of [Math.floor(VALID / 1000), 28_800, 999_999_999_999]) expect(at(notMs)).toBeNull()
    expect(at(1e12)).toBe(1e12)
  })
})

describe('a login whose stored expiry is not in milliseconds', () => {
  // Read as milliseconds, a seconds timestamp is a date in January 1970: the login would be
  // "expired" for ever, its token never sent, and every refresh would start the CLI for nothing.
  it('keeps reporting usage, for the system account and a linked one, and starts no CLI', async () => {
    login('', Math.floor(VALID / 1000))
    login('a', Math.floor(VALID / 1000))
    expect((await refresh()).status).toBe('ok')
    expect((await refresh('a')).status).toBe('ok')
    expect(renewLogin).not.toHaveBeenCalled()
    expect(tokensSent()).toEqual(['Bearer old', 'Bearer old'])
  })
})

describe('refresh on an expired managed login', () => {
  it('renews through the CLI, then reads usage with the new token', async () => {
    login('a', EXPIRED)
    renewsTo(VALID)
    const u = await refresh('a')
    expect(renewLogin.mock.calls).toEqual([['/meter-a']])
    expect(tokensSent()).toEqual(['Bearer new'])
    expect(u).toMatchObject({ status: 'ok' })
    expect(u.loginExpired).toBeUndefined()
  })

  it('takes the expiry from the scoped Keychain entry the token came from', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    login('a', EXPIRED) // a stale file beside a good Keychain entry must not trigger anything
    keychain.mockImplementation((_cmd, _args, cb) => cb(null, {
      stdout: JSON.stringify({ claudeAiOauth: { accessToken: 'kc', expiresAt: VALID } }), stderr: ''
    }))
    expect((await refresh('a')).status).toBe('ok')
    expect(renewLogin).not.toHaveBeenCalled()
    expect(tokensSent()).toEqual(['Bearer kc'])
  })

  it('renews within the last minute too, and still reads if that fails while the token is valid', async () => {
    login('a', T0 + 30_000)
    expect((await refresh('a')).status).toBe('ok')
    expect(renewLogin).toHaveBeenCalledTimes(1)
  })

  it.each([['valid', VALID], ['unknown', undefined]])('runs no CLI for a token with %s expiry', async (_n, at) => {
    login('a', at as number | undefined)
    expect((await refresh('a')).status).toBe('ok')
    expect(renewLogin).not.toHaveBeenCalled()
  })

  it('never renews the system login, and never sends its expired token', async () => {
    login('', EXPIRED)
    expect(await refresh()).toMatchObject({ status: 'error', loginExpired: 'system' })
    expect(renewLogin).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('never renews an SSH account', async () => {
    files['/fixture-data/claude-accounts/ssh/.credentials.json'] =
      JSON.stringify({ accessToken: 't', expiresAt: EXPIRED })
    await refresh('ssh')
    expect(renewLogin).not.toHaveBeenCalled()
  })

  it('a cached fetch and the background poll do not renew; the row asks for a refresh', async () => {
    login('a', EXPIRED)
    expect(await fetchCached('a')).toMatchObject({ status: 'error', loginExpired: 'renewable', limits: [] })
    service?.dispose()
    service = startUsageService({ shouldPoll: () => true, localAccounts: () => ['a'], renewLogin })
    await vi.waitFor(() => expect(service?.snapshot().some((r) => r.accountId === 'a')).toBe(true))
    expect(renewLogin).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('judges the expiry when it is about to use the token, not when it began reading it', async () => {
    login('a', T0 + 500)
    const read = vi.mocked(fs.readFile).getMockImplementation()!
    vi.mocked(fs.readFile).mockImplementation(async (...args) => {
      // A slow Keychain/file read during which the token lapses. Only the CREDENTIALS read: the
      // identity file is read before `fetchUsage` begins, and moving the clock there would let a
      // version that judges with its own start time pass.
      if (String(args[0]).endsWith('.credentials.json')) vi.setSystemTime(T0 + 1000)
      return read(...args)
    })
    expect((await fetchCached('a')).loginExpired).toBe('renewable')
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('one renewal and one read per account for concurrent clicks; accounts run in parallel', async () => {
    login('a', EXPIRED)
    login('b', EXPIRED)
    const release: Array<() => void> = []
    renewLogin.mockImplementation((dir) => new Promise((resolve) => release.push(() => {
      login(dir.replace('/meter-', ''), VALID, 'new')
      resolve('attempted')
    })))
    const all = Promise.all([refresh('a'), refresh('a'), refresh('b')])
    await vi.waitFor(() => expect(release).toHaveLength(2))
    release.forEach((r) => r())
    expect((await all).map((u) => u.status)).toEqual(['ok', 'ok', 'ok'])
    expect(renewLogin).toHaveBeenCalledTimes(2)
    expect(fetchStub).toHaveBeenCalledTimes(2)
  })

  it('rows sharing one credentials file renew it once, not at the same time', async () => {
    login('a', EXPIRED)
    // Both dirs resolve to one file, as two links to the same dir do.
    vi.spyOn(fs, 'realpath').mockImplementation(async (p) => String(p).replace('meter-b', 'meter-a'))
    const read = vi.mocked(fs.readFile).getMockImplementation()!
    vi.mocked(fs.readFile).mockImplementation((file, ...rest) =>
      read(String(file).replace('meter-b', 'meter-a'), ...rest))
    // The renewal lands in the one file both names reach, whichever row gets to it first. Which
    // row that is depends on real filesystem calls, and `renewsTo` writes under the name it was
    // called with: a renewal through the second name went to a file nothing here reads.
    renewLogin.mockImplementation(async () => {
      login('a', VALID, 'new')
      return 'attempted'
    })
    const both = await Promise.all([refresh('a'), refresh('b')])
    expect(both.map((u) => u.status)).toEqual(['ok', 'ok'])
    expect(renewLogin).toHaveBeenCalledTimes(1)
  })

  it('a row sharing a credentials file waits for the renewal in flight; no second CLI beside it', async () => {
    login('a', EXPIRED)
    vi.spyOn(fs, 'realpath').mockImplementation(async (p) => String(p).replace('meter-b', 'meter-a'))
    const read = vi.mocked(fs.readFile).getMockImplementation()!
    vi.mocked(fs.readFile).mockImplementation((file, ...rest) =>
      read(String(file).replace('meter-b', 'meter-a'), ...rest))
    // The CLI takes its time: two of them at once would race for one refresh token.
    let finish: () => void = () => {}
    renewLogin.mockImplementation(() => new Promise((resolve) => {
      finish = () => {
        login('a', VALID, 'new')
        resolve('attempted')
      }
    }))
    const both = Promise.all([refresh('a'), refresh('b')])
    await vi.waitFor(() => expect(renewLogin).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 50)) // every chance for the second row to start its own
    expect(renewLogin).toHaveBeenCalledTimes(1)
    finish()
    expect((await both).map((u) => u.status)).toEqual(['ok', 'ok'])
    expect(renewLogin).toHaveBeenCalledTimes(1)
  })

  it('does not adopt a read that started with the old token', async () => {
    login('a', T0 + 30_000)
    let answerOld: (r: Response) => void = () => {}
    fetchStub.mockImplementationOnce(() => new Promise<Response>((r) => { answerOld = r }))
    const background = fetchCached('a')
    await vi.waitFor(() => expect(fetchStub).toHaveBeenCalledTimes(1))
    renewsTo(VALID)
    const clicked = refresh('a')
    await vi.waitFor(() => expect(renewLogin).toHaveBeenCalled())
    answerOld(limited())
    expect((await background).rateLimited).toBe(true)
    expect((await clicked).status).toBe('ok')
    expect(tokensSent()).toEqual(['Bearer old', 'Bearer new'])
  })

  it('an earlier 429 does not hold back the read after a renewal', async () => {
    login('a', VALID)
    fetchStub.mockImplementationOnce(async () => limited())
    expect((await refresh('a')).rateLimited).toBe(true)
    login('a', EXPIRED)
    renewsTo(VALID)
    const u = await refresh('a')
    expect(u.status).toBe('ok')
    expect(u.rateLimited).toBeUndefined()
  })
})

describe('a renewal that did not work', () => {
  it.each([
    ['resolves without a new token', async () => 'attempted' as const],
    ['rejects', async () => { throw new Error('boom') }],
    ['leaves no login behind', async () => {
      delete files['/meter-a/.credentials.json']
      return 'attempted' as const
    }]
  ])('asks for a sign-in when it %s, without calling the endpoint', async (_n, impl) => {
    login('a', EXPIRED)
    renewLogin.mockImplementation(impl)
    expect(await refresh('a')).toMatchObject({ status: 'error', loginExpired: 'sign-in' })
    expect(fetchStub).not.toHaveBeenCalled()
    // A later passive read must not go back to promising that a refresh will help.
    vi.setSystemTime(T0 + 6 * 60_000)
    expect((await fetchCached('a')).loginExpired).toBe('sign-in')
  })

  it.each([
    ['an outdated', 'unsupported-cli', 'outdated-cli'],
    ['a missing', 'no-cli', 'no-cli']
  ] as const)('names %s CLI, which signing in again would not fix', async (_n, outcome, why) => {
    login('a', EXPIRED)
    renewLogin.mockResolvedValue(outcome)
    expect(await refresh('a')).toMatchObject({ status: 'error', loginExpired: why })
    expect(fetchStub).not.toHaveBeenCalled()
    vi.setSystemTime(T0 + 6 * 60_000)
    expect((await fetchCached('a')).loginExpired).toBe(why)
  })

  it('keeps the last good numbers', async () => {
    login('a', T0 + 10 * 60_000)
    const good = await refresh('a')
    vi.setSystemTime(T0 + 11 * 60_000)
    const held = await refresh('a')
    expect(held).toMatchObject({ status: 'error', loginExpired: 'sign-in', updatedAt: good.updatedAt })
    expect(held.limits).toEqual(good.limits)
  })

  it('is forgotten once the account has a working login again', async () => {
    login('a', EXPIRED)
    await refresh('a')
    login('a', VALID)
    expect((await refresh('a')).status).toBe('ok')
    login('a', T0 - 5)
    vi.setSystemTime(T0 + 6 * 60_000)
    expect((await fetchCached('a')).loginExpired).toBe('renewable')
  })

  it('retries on the next click', async () => {
    login('a', EXPIRED)
    await refresh('a')
    renewsTo(VALID)
    expect((await refresh('a')).status).toBe('ok')
  })
})
