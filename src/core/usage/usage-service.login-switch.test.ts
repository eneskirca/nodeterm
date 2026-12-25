// Issue #1539: `claude /login` rewrites the credentials under a running app. The service caches a
// read for five minutes, and that cache kept answering the PREVIOUS login's email (and numbers).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { IPC } from '../../shared/ipc'
import type { ClaudeUsage } from '../../shared/types'
import { initPlatform, resetPlatformForTests } from '../platform'
import { fakePlatform, type FakePlatform } from '../platform-fake'
import { startUsageService, type UsageService } from './usage-service'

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

const CREDS = '/fixture-home/.claude/.credentials.json'
const IDENTITY = '/fixture-home/.claude.json'
const identity = (email: string, org = 'org-1', extra = {}): string =>
  JSON.stringify({ ...extra, oauthAccount: { emailAddress: email, organizationUuid: org, organizationName: org } })

let files: Record<string, string>
let platform: FakePlatform
let service: UsageService
const fetchStub = vi.fn(async () => new Response(JSON.stringify({ five_hour: { utilization: 12 } })))

/** What a completed login leaves behind: a new token, and the new identity beside it. */
const login = (email: string, org?: string): void => {
  files[CREDS] = JSON.stringify({ claudeAiOauth: { accessToken: `token-${email}` } })
  files[IDENTITY] = identity(email, org)
}
const usageFetch = (id?: string): Promise<ClaudeUsage> =>
  platform.handlers[IPC.usageFetch](id) as Promise<ClaudeUsage>
const pushed = (): ClaudeUsage[] =>
  platform.sent.filter((m) => m.channel === IPC.usageUpdate).map((m) => m.args[0] as ClaudeUsage)

beforeEach(() => {
  platform = fakePlatform({ userDataDir: '/fixture-data' })
  initPlatform(platform)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  files = {}
  vi.mocked(fs.readFile).mockImplementation(async (file) => {
    const raw = files[String(file)]
    if (raw === undefined) throw new Error('fixture missing')
    return raw
  })
  keychain.mockImplementation((_cmd, _args, cb) => cb(new Error('fixture missing')))
  fetchStub.mockClear()
  vi.stubGlobal('fetch', fetchStub)
  login('a@example.com')
  service = startUsageService({ shouldPoll: () => false })
})

afterEach(() => {
  service.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetPlatformForTests()
})

describe('the usage cache across a login', () => {
  it('fetch answers and pushes the new login inside the debounce window', async () => {
    expect((await usageFetch()).email).toBe('a@example.com')
    login('b@example.com')
    expect((await usageFetch()).email).toBe('b@example.com')
    expect(pushed().at(-1)?.email).toBe('b@example.com')
  })

  it('follows an organization switch under the same email', async () => {
    await usageFetch()
    login('a@example.com', 'org-2')
    expect((await usageFetch()).organization?.uuid).toBe('org-2')
  })

  it('follows a logout', async () => {
    await usageFetch()
    delete files[CREDS]
    files[IDENTITY] = '{}'
    expect(await usageFetch()).toMatchObject({ status: 'unavailable', email: null })
  })

  it('follows a first login after a signed-out read', async () => {
    files = {}
    expect((await usageFetch()).email).toBeNull()
    login('b@example.com')
    expect((await usageFetch()).email).toBe('b@example.com')
  })

  it('still spends one request while the login is the same or cannot be read', async () => {
    await usageFetch()
    // The CLI rewrites this file all the time; only its identity counts.
    files[IDENTITY] = identity('a@example.com', 'org-1', { numStartups: 9 })
    await usageFetch()
    files[IDENTITY] = '{"oauthAcc'
    await usageFetch()
    delete files[IDENTITY]
    expect((await usageFetch()).email).toBe('a@example.com')
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })

  it('checks a managed account against its own identity file', async () => {
    const dir = '/fixture-data/claude-accounts/work'
    files[`${dir}/.credentials.json`] = files[CREDS]
    files[`${dir}/.claude.json`] = identity('a@example.com')
    await usageFetch('work')
    login('b@example.com')
    expect((await usageFetch('work')).email).toBe('a@example.com')
    expect(fetchStub).toHaveBeenCalledTimes(1)
    files[`${dir}/.claude.json`] = identity('c@example.com')
    expect((await usageFetch('work')).email).toBe('c@example.com')
  })

  it('a window focus picks the new login up without waiting out the debounce', async () => {
    await usageFetch()
    service.refreshIfStale()
    await new Promise((r) => setTimeout(r, 20))
    expect(fetchStub).toHaveBeenCalledTimes(1)
    login('b@example.com')
    service.refreshIfStale()
    await vi.waitFor(() => expect(pushed().at(-1)?.email).toBe('b@example.com'))
  })
})
