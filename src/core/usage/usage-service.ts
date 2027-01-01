// Claude Code subscription usage: credential resolution, the OAuth fetch, the per-account cache,
// and the RPC surface. Lives in core so BOTH shells serve it — the Server Edition previously had
// no usage at all (the browser bridge answered `null`), because every line of this was welded to
// Electron's ipcMain + BrowserWindow.
//
// Display-only: we read credentials, never write or refresh them. Rotating a refresh token here
// would log out whatever CLI session owns it. The one thing a user's explicit refresh may do is ask
// the CLI to renew an expired MANAGED/LINKED login itself (claude-login-renewal.ts).
import { promises as fs } from 'fs'
import os from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { IPC } from '../../shared/ipc'
import type {
  ClaudeUsage,
  ProviderUsage,
  RemoteAccountUsage,
  RemoteUsageQuery
} from '../../shared/types'
import {
  credentialStoreOf,
  loginExpired,
  RENEWAL_LEAD_MS,
  renewableConfigDir,
  renewClaudeLogin,
  type RenewalOutcome
} from './claude-login-renewal'
import { emptyUsage, holdLastGood, holdLastGoodProvider, usageFromPayload } from './claude-usage-map'
import {
  fetchRemoteUsage,
  type RemoteUsageRunner,
  type RemoteUsageTarget
} from './remote-claude-usage'
import { fetchCodexUsage } from './codex-usage'
import { fetchCursorUsage } from './cursor-usage'
import { fetchRemoteCodexUsage } from './remote-codex-usage'
import { fetchAntigravityUsage } from './antigravity-usage'
import { fetchGeminiUsage } from './gemini-usage'
import { fetchGrokUsage } from './grok-usage'
import { fetchKimiUsage } from './kimi-usage'
import { fetchMinimaxUsage } from './minimax-usage'
import { fetchOpencodeUsage } from './opencode-usage'
import {
  COOKIE_PROVIDERS,
  isCookieProvider,
  readProviderCookie,
  writeProviderCookie,
  hasProviderCookie
} from './provider-cookie'
import { usageCredsPaths } from '../claude-accounts-core'
import { claudeConfigDirFor } from '../claude-config-dir'
import { platform } from '../platform'

const execFileP = promisify(execFile)

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const OAUTH_BETA = 'oauth-2025-04-20'
const FETCH_TIMEOUT_MS = 8000
const POLL_MS = 15 * 60 * 1000
/** Also the cache TTL for `usage.fetch` — a repeat call inside this window is served from cache. */
const REFETCH_DEBOUNCE_MS = 5 * 60 * 1000

interface OAuthCreds {
  accessToken: string | null
  /** Unix ms, from the same blob as the token. Null = not stated, so nothing is concluded from it. */
  expiresAt: number | null
  email: string | null
  organization?: ClaudeUsage['organization']
}

/** Provider rows whose failed read keeps the last good numbers (`holdLastGoodProvider`). */
const HOLDS_LAST_GOOD = new Set(['codex', 'antigravity'])

/**
 * Providers other than Claude. Claude keeps its own channels because it alone is account-aware
 * (managed config dirs, a per-account popover row); everything else answers one snapshot.
 * Adding a provider is one entry here plus its fetcher — no changes to the service or the UI.
 */
const OTHER_PROVIDERS: { id: string; fetch: () => Promise<ProviderUsage> }[] = [
  // Codex is NOT here — it is account-scoped (one system row + one row per managed account,
  // built dynamically in runProviders so each row is keyed by its own accountId and can never
  // collapse into another). See the Codex block in runProviders and S6 §4.3 (no mixing).
  // Asks the installed `agy` for its own `/usage` answer; never reads its token (see the module).
  { id: 'antigravity', fetch: () => fetchAntigravityUsage() },
  { id: 'cursor', fetch: () => fetchCursorUsage() },
  { id: 'gemini', fetch: fetchGeminiUsage },
  { id: 'grok', fetch: fetchGrokUsage },
  { id: 'kimi', fetch: fetchKimiUsage },
  // These two publish no on-disk CLI credential; their cookies come from our own 0600 store.
  { id: 'minimax', fetch: async () => fetchMinimaxUsage(await readProviderCookie('minimax')) },
  { id: 'opencode', fetch: async () => fetchOpencodeUsage(await readProviderCookie('opencode')) }
]

/** The smallest `expiresAt` taken for Unix milliseconds: 2001-09-09. Any seconds timestamp of this
 *  century is three orders of magnitude below it. */
const MIN_EXPIRY_MS = 1e12

/** Parse a credentials JSON blob; tokens may sit at top level or under `claudeAiOauth`. */
export function parseCreds(raw: string): OAuthCreds {
  try {
    const j = JSON.parse(raw) as Record<string, any>
    const o = (j.claudeAiOauth ?? j) as Record<string, any>
    const accessToken = typeof o.accessToken === 'string' ? o.accessToken : null
    const email =
      (typeof o.email === 'string' && o.email) ||
      (typeof o.emailAddress === 'string' && o.emailAddress) ||
      null
    // Claude Code writes Unix MILLISECONDS. A number too small to be one (seconds, a lifetime) is
    // not an expiry this code can judge: read as "not stated", so the token is sent as it always
    // was instead of a healthy login being called expired for good.
    const expiresAt =
      typeof o.expiresAt === 'number' && Number.isFinite(o.expiresAt) && o.expiresAt >= MIN_EXPIRY_MS
        ? o.expiresAt
        : null
    return { accessToken, expiresAt, email }
  } catch {
    return { accessToken: null, expiresAt: null, email: null }
  }
}

/**
 * macOS Keychain → {config}/.credentials.json; identity metadata from {config}/.claude.json.
 * With an `accountId` the config dir is the managed account's isolated dir (scoped Keychain
 * service first); without, it's exactly the system default (`~/.claude`, unscoped services).
 *
 * The Keychain leg is darwin-only by construction — on the Server Edition's Linux host the
 * `security` binary does not exist, so the file leg is the whole story there.
 */
async function resolveCreds(accountId?: string): Promise<OAuthCreds> {
  const configDir = accountId ? claudeConfigDirFor(accountId) : undefined
  const { services, credsFile, identityFile } = usageCredsPaths(os.homedir(), configDir)

  let creds: OAuthCreds = { accessToken: null, expiresAt: null, email: null }

  if (process.platform === 'darwin') {
    // An unscoped Keychain entry belongs to the system account. Using it here would
    // label the system token's limits with the managed account's organization.
    for (const service of configDir ? services.slice(0, 1) : services) {
      try {
        const { stdout } = await execFileP('security', [
          'find-generic-password',
          '-s',
          service,
          '-w'
        ])
        const parsed = parseCreds(stdout.trim())
        if (parsed.accessToken) {
          creds = parsed
          break
        }
      } catch {
        // not in keychain under this service — try the next / the file
      }
    }
  }

  if (!creds.accessToken) {
    try {
      const raw = await fs.readFile(credsFile, 'utf-8')
      creds = parseCreds(raw)
    } catch {
      // no file — leave creds empty
    }
  }

  if (creds.accessToken) {
    try {
      const raw = await fs.readFile(identityFile, 'utf-8')
      const j = JSON.parse(raw) as Record<string, any>
      const acct = j.oauthAccount as Record<string, any> | undefined
      const email =
        (acct && typeof acct.emailAddress === 'string' && acct.emailAddress) ||
        (acct && typeof acct.email === 'string' && acct.email) ||
        null
      // Identity may lag a login. A known email mismatch must not label this token
      // with another user's organization; missing metadata still leaves usage intact.
      if (!creds.email || !email || creds.email === email) {
        const text = (value: unknown): string | undefined =>
          typeof value === 'string' ? value.trim() || undefined : undefined
        const name = text(acct?.organizationName)
        creds = {
          ...creds,
          email: creds.email || email,
          ...(name
            ? { organization: {
                name,
                uuid: text(acct?.organizationUuid),
                type: text(acct?.organizationType),
                rateLimitTier: text(acct?.organizationRateLimitTier)
              } }
            : {})
        }
      }
    } catch {
      // best-effort only
    }
  }

  return creds
}

/**
 * Which login an account's config dir currently names, read from its identity file alone (a local
 * file: no Keychain, no network). `claude /login` rewrites it, so comparing two reads tells
 * whether a cached snapshot still belongs to the login on disk. Includes the organization, because
 * a login can switch that under the same email. Null = could not be read, which proves nothing.
 */
async function loginKey(accountId?: string): Promise<string | null> {
  try {
    const configDir = accountId ? claudeConfigDirFor(accountId) : undefined
    const { identityFile } = usageCredsPaths(os.homedir(), configDir)
    const acct = JSON.parse(await fs.readFile(identityFile, 'utf-8')).oauthAccount
    return JSON.stringify([acct?.emailAddress ?? acct?.email ?? null, acct?.organizationUuid ?? null])
  } catch {
    return null
  }
}

/** The OAuth access token alone (keychain → {config}/.credentials.json), or null. */
export async function resolveClaudeAccessToken(accountId?: string): Promise<string | null> {
  return (await resolveCreds(accountId)).accessToken
}

/** The token (by its `expiresAt`) a renewal did not move, and what the user can do about it. */
interface FailedRenewal {
  expiresAt: number
  why: 'sign-in' | 'outdated-cli' | 'no-cli'
}

const WHY_NOT_RENEWED: Record<RenewalOutcome, FailedRenewal['why']> = {
  attempted: 'sign-in',
  'unsupported-cli': 'outdated-cli',
  'no-cli': 'no-cli'
}

export async function fetchUsage(
  accountId?: string,
  failedRenewal?: FailedRenewal
): Promise<ClaudeUsage> {
  const now = Date.now()
  const { accessToken, expiresAt, email, organization } = await resolveCreds(accountId)
  const identify = (usage: ClaudeUsage): ClaudeUsage =>
    organization ? { ...usage, organization } : usage
  const expired = (why: ClaudeUsage['loginExpired']): ClaudeUsage =>
    identify({ ...emptyUsage(email, now, 'error'), loginExpired: why })
  if (!accessToken) {
    // A renewal the server refused can leave the dir signed out: still "sign in again", not "no data".
    if (failedRenewal) return expired(failedRenewal.why)
    return identify(emptyUsage(email, now, 'unavailable'))
  }
  // Never sent: the endpoint answers an expired token with a 429 and a ~30 min retry-after, which
  // reads as a rate limit and could outlast the renewal. The clock is read HERE, not reused from
  // `now`: a slow credential read can outlast the token.
  if (loginExpired(expiresAt, Date.now())) {
    if (!(await renewableConfigDir(accountId))) return expired('system')
    return expired(
      failedRenewal && failedRenewal.expiresAt === expiresAt ? failedRenewal.why : 'renewable'
    )
  }
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
    const res = await fetch(USAGE_URL, {
      signal: ctrl.signal,
      cache: 'no-cache',
      headers: { authorization: `Bearer ${accessToken}`, 'anthropic-beta': OAUTH_BETA }
    }).finally(() => clearTimeout(t))
    if (!res.ok) {
      // 401/403 → token is an API key or expired: no subscription windows to show.
      const status = res.status === 401 || res.status === 403 ? 'unavailable' : 'error'
      const failed = emptyUsage(email, now, status)
      // 429 is named, not folded into "could not read": the endpoint answered, and its budget is
      // shared with every Claude CLI using the same login — not a network or credentials fault.
      return identify(res.status === 429 ? { ...failed, rateLimited: true } : failed)
    }
    const data = (await res.json()) as Record<string, any>
    return identify(usageFromPayload(data, email, now))
  } catch {
    return identify(emptyUsage(email, now, 'error'))
  }
}

export interface UsageServiceOptions {
  /**
   * Whether a background poll should actually fire. The shell owns this because "is anyone
   * looking?" is shell-specific: Electron asks the window whether it is focused, the server asks
   * whether any browser is connected. Core must not learn about either. Default: always poll.
   *
   * Why gate at all: the usage endpoint has a tight request budget and this data is purely
   * informational, so a stale snapshot beats polling an idle app into 429s.
   */
  shouldPoll?: () => boolean
  /**
   * Override the poll gate when the phone-facing MIRROR needs fresh data even though the shell's
   * own `shouldPoll` says no. On desktop `shouldPoll` is "is the window focused" — for the PILL —
   * but the phone reads the agent-status mirror's `usage` block with no window focused at all, so a
   * focus-only gate froze that block into fossil bars whenever the Mac was in the background (the
   * same "nobody connected ≠ nobody looking" bug the Server Edition already runs UNGATED to avoid).
   * When this returns true the background poll fires regardless of `shouldPoll`, at the same 15-min
   * cadence (4 req/hour/account — well inside the endpoint budget). Default: never (desktop wires it
   * to "a phone is paired / has a push grant"; the Server Edition leaves it unset and polls anyway).
   */
  mirrorMayBeRead?: () => boolean
  /**
   * Local managed accounts to poll ALONGSIDE the system account on the background cadence (spec:
   * mobile-usage-inbox). Returns their account ids (settings' non-`host`, non-`pending` claude
   * accounts). The shell owns this because settings live in the shell. Absent ⇒ system only.
   */
  localAccounts?: () => string[]
  /**
   * Local managed Codex accounts (settings' non-`host`, non-`pending` codex accounts), each with
   * the isolated home its `auth.json` lives in. Every one is fetched SEPARATELY and rendered by
   * account — there is no reduce/merge step, so one account's usage can never be attributed to
   * another (S6 §4.3, Property 9). The shell owns this because settings live in the shell. Must
   * never throw — a throwing provider fails closed to system-only, never a fabricated account.
   * Absent ⇒ the system Codex account only (the merged S4 flat-identity behavior is untouched).
   */
  codexAccounts?: () => Array<{ id: string; home: string; label: string; email?: string | null }>
  /**
   * Fired after any account's cache is (re)populated — the mirror wires this to a flush so the
   * phone-facing `usage` block refreshes when a poll lands. Best-effort; must never throw.
   */
  onCacheUpdate?: () => void
  /**
   * Claude accounts living on the hosts of connected SSH projects. Injected the same way Context
   * Link takes its remote deps: core owns the command + the parsing, the shell owns the
   * ControlMaster. Absent ⇒ `usage:remote` answers `[]` — which is exactly right for the Server
   * Edition (no SSH projects there) and needs no capability check in the UI.
   */
  remote?: RemoteUsageDeps
  /** Have the CLI renew the login in a config dir. Default: `renewClaudeLogin`; tests inject. */
  renewLogin?: (configDir: string) => Promise<RenewalOutcome>
}

export interface RemoteUsageDeps {
  /** The rows to offer right now (see `remoteUsageTargets`). Re-read per request — projects
   *  connect and disconnect under us. Must never throw. */
  targets: () => RemoteUsageTarget[]
  /** Run a POSIX sh command on that target's host; null when it could not run. */
  run: RemoteUsageRunner
}

export interface UsageService {
  /** Cached if fresh, else a fresh fetch. */
  fetch(accountId?: string): Promise<ClaudeUsage>
  /** Always a fresh fetch, bypassing the debounce. */
  refresh(accountId?: string): Promise<ClaudeUsage>
  /** Refresh the system account if the debounce has elapsed or another login took its place —
   *  for shell focus/attach events. */
  refreshIfStale(): void
  /** Every cached usage row (system account first). Feeds the agent-status mirror's `usage` block. */
  snapshot(): { accountId: string | null; usage: ClaudeUsage }[]
  /** Stop the poll timer. */
  dispose(): void
}

/**
 * Start the usage service and register its RPC handlers. Safe to call once per shell boot.
 */
export function startUsageService(opts: UsageServiceOptions = {}): UsageService {
  const shouldPoll = opts.shouldPoll ?? ((): boolean => true)
  const mirrorMayBeRead = opts.mirrorMayBeRead ?? ((): boolean => false)

  // Per-account caches keyed by `accountId ?? ''`. The empty key is the system account, the only
  // one that's proactively polled + pushed; managed-account rows fetch on demand from the popover.
  const last = new Map<string, ClaudeUsage>()
  const lastFetchAt = new Map<string, number>()
  const inFlight = new Map<string, Promise<ClaudeUsage>>()
  /** `loginKey` as it stood when the cached snapshot's read began. */
  const loginAt = new Map<string, string | null>()

  /** Whether the cache may answer for this account: read recently, and for the login still on
   *  disk. Age alone kept answering the previous login after a `claude /login` (issue #1539). An
   *  unreadable identity file is not evidence of a new login, so it leaves the cache standing. */
  const cacheIsCurrent = async (accountId?: string): Promise<boolean> => {
    const key = accountId ?? ''
    if (!last.has(key) || Date.now() - (lastFetchAt.get(key) ?? 0) >= REFETCH_DEBOUNCE_MS) return false
    const login = await loginKey(accountId)
    return login === null || login === loginAt.get(key)
  }

  const push = (key: string, fresh: ClaudeUsage): ClaudeUsage => {
    const now = Date.now()
    // A failed read keeps the last good numbers (see holdLastGood) instead of blanking the row.
    const u = holdLastGood(last.get(key), fresh, now)
    last.set(key, u)
    // The READ's time, not `u.updatedAt`: a held snapshot is older than the read that produced
    // it, and debouncing on its age would re-read on every call — hammering the very endpoint
    // that just answered 429.
    lastFetchAt.set(key, now)
    // Only the system account feeds the push channel — the collapsed chip tracks it.
    // Best-effort: a fetch launched before shutdown (or a test's platform reset) can land after
    // the shell is gone, and this runs inside an un-awaited promise chain — throwing here is an
    // unhandled rejection, not a signal. The cache above is still updated either way.
    if (key === '') {
      try {
        platform().broadcast(IPC.usageUpdate, u)
      } catch {
        // shell gone — nobody left to notify
      }
    }
    // Notify the mirror (fail-open) so its phone-facing `usage` block re-assembles from the cache.
    try {
      opts.onCacheUpdate?.()
    } catch {
      // a mirror flush must never break the usage cache update
    }
    return u
  }

  const failedRenewals = new Map<string, FailedRenewal>()
  const renewLogin = opts.renewLogin ?? renewClaudeLogin

  const run = async (accountId?: string): Promise<ClaudeUsage> => {
    const key = accountId ?? ''
    const pending = inFlight.get(key)
    if (pending) return pending
    // push() is inside the shared promise so a coalesced caller gets the HELD snapshot too.
    // The login is noted BEFORE the credentials are read: one that lands in between then looks
    // changed on the next check and is read again, instead of being taken for already seen.
    const p = loginKey(accountId)
      .then((login) => loginAt.set(key, login))
      .then(() => fetchUsage(accountId, failedRenewals.get(key)))
      .then((u) => {
        if (u.status === 'ok') failedRenewals.delete(key)
        return push(key, u)
      })
    inFlight.set(key, p)
    try {
      return await p
    } finally {
      inFlight.delete(key)
    }
  }

  /** The expiry of a login that needs renewing, or null. */
  const expiryToRenew = async (accountId: string): Promise<number | null> => {
    const { accessToken, expiresAt } = await resolveCreds(accountId)
    return accessToken && loginExpired(expiresAt, Date.now(), RENEWAL_LEAD_MS) ? expiresAt : null
  }

  const renewNow = async (accountId: string, configDir: string): Promise<void> => {
    // Asked again: a row sharing this credentials file may have renewed it while this one waited.
    const expiresAt = await expiryToRenew(accountId)
    if (expiresAt === null) return
    // The re-read below is the verdict; the outcome only says why it did not work.
    const outcome = await renewLogin(configDir).catch((): RenewalOutcome => 'attempted')
    const after = await resolveCreds(accountId)
    if (after.accessToken && !loginExpired(after.expiresAt, Date.now())) failedRenewals.delete(accountId)
    else {
      failedRenewals.set(accountId, {
        expiresAt: after.expiresAt ?? expiresAt,
        why: WHY_NOT_RENEWED[outcome]
      })
    }
  }

  /** Renew an expired managed/linked login. True when that was tried, whether or not it worked.
   *  One at a time per credentials file. Queued, not shared: on macOS two paths to one dir have a
   *  Keychain entry each, so the second may still need its own renewal. */
  const renewing = new Map<string, Promise<void>>()
  const renewIfExpired = async (accountId: string): Promise<boolean> => {
    if ((await expiryToRenew(accountId)) === null) return false
    const configDir = await renewableConfigDir(accountId)
    if (!configDir) return false
    const store = await credentialStoreOf(configDir)
    const turn = (renewing.get(store) ?? Promise.resolve())
      .catch(() => {})
      .then(() => renewNow(accountId, configDir))
    renewing.set(store, turn)
    try {
      await turn
    } finally {
      if (renewing.get(store) === turn) renewing.delete(store)
    }
    return true
  }

  // The user's ⟳, and the only path that may renew a login: background reads go through run().
  const refreshInFlight = new Map<string, Promise<ClaudeUsage>>()
  const refreshByUser = (accountId?: string): Promise<ClaudeUsage> => {
    if (!accountId) return run()
    const pending = refreshInFlight.get(accountId)
    if (pending) return pending
    const p = (async () => {
      if (await renewIfExpired(accountId)) {
        // A read that began before the renewal carries the old token; don't coalesce onto it.
        while (inFlight.has(accountId)) await inFlight.get(accountId)?.catch(() => {})
      }
      return run(accountId)
    })().finally(() => refreshInFlight.delete(accountId))
    refreshInFlight.set(accountId, p)
    return p
  }

  platform().handle(IPC.usageFetch, async (accountId?: string) => {
    return (await cacheIsCurrent(accountId)) ? last.get(accountId ?? '') : run(accountId)
  })
  platform().handle(IPC.usageRefresh, (accountId?: string) => refreshByUser(accountId))

  // Non-Claude providers. Fetched on demand (when the popover opens) rather than polled: each
  // one costs its own network round-trip — and, on the app-server fallback, a subprocess — so
  // polling them all on the Claude cadence would multiply that cost for data nobody is looking
  // at. Cached under the same debounce.
  let providersAt = 0
  let providersCache: ProviderUsage[] = []
  let providersInFlight: Promise<ProviderUsage[]> | null = null
  // The account set the current cache was built from. When it changes (an account added, removed,
  // or relabelled) the cache is busted so a snapshot from a DIFFERENT account set is never served —
  // switching accounts can't show stale numbers (S6 §4.3, cache fingerprint).
  let codexAccountsFingerprint = ''
  // The last row with numbers for each provider that keeps them, per account
  // (`provider\0accountId`) — what a failed read of that row holds.
  const lastGood = new Map<string, ProviderUsage>()

  // A throwing provider must never break the sweep — fail closed to the empty set (system-only),
  // never a fabricated account (S6 §4.3).
  const readCodexAccounts = (): ReturnType<NonNullable<UsageServiceOptions['codexAccounts']>> => {
    try {
      return opts.codexAccounts?.() ?? []
    } catch {
      return []
    }
  }

  // `id\0home\0label\0email` per account, NUL-joined — every field that changes what a row reports
  // participates, so a relabel or a home move busts the cache too, not just add/remove.
  const fingerprintCodexAccounts = (
    accounts: ReturnType<NonNullable<UsageServiceOptions['codexAccounts']>>
  ): string =>
    accounts.map((a) => `${a.id}\0${a.home}\0${a.label}\0${a.email ?? ''}`).join('\x01')

  const runProviders = async (): Promise<ProviderUsage[]> => {
    if (providersInFlight) return providersInFlight
    // Codex is account-scoped: one system fetcher (no identity ⇒ accountId undefined, the un-owned
    // row stays un-owned) plus one fetcher per managed account against ITS OWN home + identity.
    // No reduce/dedupe merge step — each row is keyed by its own accountId and can never collapse
    // into another (Property 9). The account id is carried on the descriptor so even a THROWN fetch
    // stays attributed to its own account (fail closed), never masquerading as the system row.
    const codexAccounts = readCodexAccounts()
    codexAccountsFingerprint = fingerprintCodexAccounts(codexAccounts)
    type ProviderFetcher = {
      id: string
      accountId?: string
      fetch: () => Promise<ProviderUsage>
    }
    const codexProviders: ProviderFetcher[] = [
      { id: 'codex', fetch: () => fetchCodexUsage() },
      ...codexAccounts.map((account) => ({
        id: 'codex',
        accountId: account.id,
        fetch: () => fetchCodexUsage(account.home, account)
      }))
    ]
    const allProviders: ProviderFetcher[] = [...codexProviders, ...OTHER_PROVIDERS]
    // One slow provider must not withhold the others — settle each independently.
    providersInFlight = Promise.all(
      allProviders.map((p) =>
        p.fetch().catch(
          (): ProviderUsage => ({
            provider: p.id,
            limits: [],
            account: null,
            // Keep the failing row attributed to its own account (undefined for the un-owned
            // rows) so an error fails closed to THIS account, never another's or a fabricated one.
            accountId: p.accountId,
            updatedAt: Date.now(),
            status: 'error'
          })
        )
      )
    )
    try {
      const fresh = await providersInFlight
      // A failed read keeps that row's last good numbers instead of blanking it: Codex (a 429
      // above all, issue #1168) and Antigravity (an `agy` start that times out). Keyed per
      // provider + account, so a held row is only ever its own account's.
      const now = Date.now()
      providersCache = fresh.map((row) => {
        if (!HOLDS_LAST_GOOD.has(row.provider)) return row
        const key = `${row.provider}\0${row.accountId ?? ''}`
        const held = holdLastGoodProvider(lastGood.get(key), row, now)
        if (held.limits.length > 0) lastGood.set(key, held)
        else lastGood.delete(key)
        return held
      })
      providersAt = now
      return providersCache
    } finally {
      providersInFlight = null
    }
  }

  // The cookie is write-only from the UI's perspective: it can be set and cleared, and the UI
  // can ask WHETHER one is stored, but there is no channel that hands the value back. A
  // credential that never crosses the boundary cannot be leaked by whatever reads it.
  platform().handle(IPC.usageSetProviderCookie, async (provider: string, cookie: string) => {
    // The provider id arrives from the renderer and is used to build a file path — validate it
    // against the known set rather than trusting it into `path.join`.
    if (!isCookieProvider(provider)) return false
    await writeProviderCookie(provider, typeof cookie === 'string' ? cookie : '')
    // Drop the cache so the next read reflects the new cookie instead of the old snapshot.
    providersAt = 0
    return hasProviderCookie(provider)
  })
  platform().handle(IPC.usageCookieProviders, async () => {
    const stored: Record<string, boolean> = {}
    for (const p of COOKIE_PROVIDERS) stored[p] = await hasProviderCookie(p)
    return stored
  })

  platform().handle(IPC.usageProviders, (force?: boolean) => {
    // Bust the debounce when the Codex account set has changed since the cache was built, so a
    // snapshot from a different account set (stale numbers after an add/remove/switch) is never
    // served (S6 §4.3). runProviders re-stamps the fingerprint from the fresh set.
    if (fingerprintCodexAccounts(readCodexAccounts()) !== codexAccountsFingerprint) providersAt = 0
    if (!force && providersAt && Date.now() - providersAt < REFETCH_DEBOUNCE_MS) {
      return providersCache
    }
    return runProviders()
  })

  // Remote (SSH host) Claude accounts. Cached per target under the same debounce and, like the
  // providers above, fetched ON DEMAND rather than polled: each row costs an ssh exec plus an
  // HTTPS request made on someone else's machine, and the pill is informational. The renderer
  // asks on mount, when the popover opens, and whenever the set of connected projects changes.
  const remoteCache = new Map<string, { at: number; usage: ClaudeUsage | ProviderUsage }>()
  const remoteInFlight = new Map<string, Promise<ClaudeUsage | ProviderUsage>>()
  const remoteKey = (t: RemoteUsageTarget): string => JSON.stringify([
    t.provider ?? 'claude', t.hostKey, t.accountId, t.projectId, t.remoteHome, t.connectionKey, t.key
  ])

  const runRemote = async (
    deps: RemoteUsageDeps,
    target: RemoteUsageTarget
  ): Promise<ClaudeUsage | ProviderUsage> => {
    const key = remoteKey(target)
    const pending = remoteInFlight.get(key)
    if (pending) return pending
    const p = target.provider === 'codex'
      ? fetchRemoteCodexUsage(target, deps.run, Date.now())
      : fetchRemoteUsage(target, deps.run, Date.now()).then((fresh) => {
          // Same rule as the local cache: a failed read keeps this host's last good numbers.
          // Folded in here, inside the shared promise, so a coalesced reader sees them too.
          const prev = remoteCache.get(key)?.usage
          return prev && !('provider' in prev) ? holdLastGood(prev, fresh, Date.now()) : fresh
        })
    remoteInFlight.set(key, p)
    try {
      const u = await p
      // A replaced connection/account cannot repopulate the cache with a late old reply.
      if (remoteInFlight.get(key) === p && deps.targets().some(t => remoteKey(t) === key)) {
        remoteCache.set(key, { at: Date.now(), usage: u })
      }
      return u
    } finally {
      if (remoteInFlight.get(key) === p) remoteInFlight.delete(key)
    }
  }

  platform().handle(IPC.usageRemote, async (query?: RemoteUsageQuery): Promise<RemoteAccountUsage[]> => {
    const deps = opts.remote
    if (!deps) return []
    let all: RemoteUsageTarget[] = []
    try {
      all = deps.targets()
    } catch {
      return [] // a throwing provider must never break the popover
    }
    // Rows for hosts that have since disconnected would otherwise sit in the cache forever,
    // reporting numbers from a connection that no longer exists. Evicted against the FULL target
    // list rather than the caller's filtered one: switching between two SSH projects would
    // otherwise throw away each host's cache on the way to the other.
    const live = new Set(all.map(remoteKey))
    for (const key of [...remoteCache.keys()]) if (!live.has(key)) remoteCache.delete(key)
    for (const key of [...remoteInFlight.keys()]) if (!live.has(key)) remoteInFlight.delete(key)
    // The scoped indicator asks for ONE host — the machine the active project runs on — so the
    // other connections cost nothing while you are not looking at them.
    const targets = query?.hostKey ? all.filter((t) => t.hostKey === query.hostKey) : all
    const force = query?.force
    // One slow / unreachable host must not withhold the others.
    const rows = await Promise.all(
      targets.map(async (t): Promise<RemoteAccountUsage> => {
        const cached = remoteCache.get(remoteKey(t))
        const fresh = cached && Date.now() - cached.at < REFETCH_DEBOUNCE_MS
        const usage =
          !force && fresh
            ? cached.usage
            : await runRemote(deps, t).catch((): ClaudeUsage | ProviderUsage => t.provider === 'codex'
              ? { provider: 'codex', accountId: t.accountId ?? undefined, account: t.accountId ? t.label : null,
                  status: 'error', limits: [], updatedAt: Date.now() }
              : emptyUsage(null, Date.now(), 'error'))
        const identity = { hostKey: t.hostKey, accountId: t.accountId, label: t.label }
        return 'provider' in usage
          ? { ...identity, provider: 'codex', usage }
          : { ...identity, usage }
      })
    )
    return rows
  })

  // Poll the system account AND every local managed account (spec: mobile-usage-inbox), so the
  // agent-status mirror can advertise per-account usage to the phone — not just the collapsed chip's
  // system row. Each account is one request per cadence; the request-budget gate (`shouldPoll`)
  // still fronts the whole sweep.
  const pollAll = (): void => {
    // Fire when the shell wants it (focused pill) OR when a phone may be reading the mirror — the
    // latter keeps the phone's `usage` block fresh on a backgrounded desktop instead of fossilizing.
    if (!shouldPoll() && !mirrorMayBeRead()) return
    // Fire-and-forget: a poll that lands after shutdown (or a test's platform reset) throws
    // from platform()-dependent fetch paths — in an un-awaited chain that is an unhandled
    // rejection, not a signal (same hardening as push()'s broadcast).
    void run().catch(() => {})
    let ids: string[] = []
    try {
      ids = opts.localAccounts?.() ?? []
    } catch {
      ids = [] // a throwing provider must never break the poll
    }
    for (const id of ids) if (id) void run(id).catch(() => {})
  }

  // The warm-up fetch goes through the same gate as the poll: it IS a poll, just the first one.
  // On desktop a focused window warms the cache before the pill mounts; on the server, boot
  // happens with no browser attached, so this correctly does nothing until someone connects
  // (and UsageIndicator fetches on mount regardless, so nothing is lost either way).
  pollAll()
  const interval = setInterval(pollAll, POLL_MS)
  // Node keeps the process alive for pending timers; the server shell should exit on its own terms.
  interval.unref?.()

  return {
    fetch: (accountId?: string) => run(accountId),
    refresh: (accountId?: string) => run(accountId),
    refreshIfStale: () => {
      void cacheIsCurrent()
        .then((current) => (current ? undefined : run()))
        .catch(() => {})
    },
    snapshot: () =>
      // System account (key '') first, then managed accounts in insertion order.
      [...last.entries()]
        .sort((a, b) => (a[0] === '' ? -1 : b[0] === '' ? 1 : 0))
        .map(([key, usage]) => ({ accountId: key === '' ? null : key, usage })),
    dispose: () => clearInterval(interval)
  }
}
