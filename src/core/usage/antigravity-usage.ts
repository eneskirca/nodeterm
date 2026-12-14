// Antigravity CLI (`agy`) subscription usage.
//
// Antigravity replaced the Gemini CLI for personal Google accounts, and it keeps its own sign-in:
// the token lives in the OS keyring (macOS Keychain, Windows Credential Manager, Secret Service),
// falling back to a private file — never in `~/.gemini/oauth_creds.json`, which is what the Gemini
// reader looks at. So a user on Antigravity alone had no usage row at all.
//
// We do not read that token. `agy` answers its own `/usage` slash command in print mode as
// structured JSON, without starting a turn, spending quota or saving a conversation (agy's
// CHANGELOG, "Added non-interactive answers for the read-only slash commands in print mode").
// Asking the CLI keeps every credential decision with it: it reads its own keyring entry (no
// Keychain prompt for us), it refreshes an expired token itself, and it knows which account mode
// (personal, enterprise, API key) applies. The cost is one process start per read — measured
// 1.4–1.8 s wall, ~0.3 s CPU on an M-series Mac with agy 1.5.20. Nothing polls it: the usage
// service asks the non-Claude providers on demand (on mount, when the popover opens or closes),
// under its 5-minute debounce, and a forced refresh (⟳) bypasses that debounce.
//
// MEASURED shape (agy 1.5.20, personal account, 2026-11-29; fixture in antigravity-usage.test.ts):
//
//   {"status":"SUCCESS", "command":{"name":"usage","data":{"groups":[
//     {"name":"Gemini Models","buckets":[
//       {"id":"gemini-weekly","window":"weekly","remaining_fraction":0.64,"reset_time":"2026-12-04T18:03:41Z"},
//       {"id":"gemini-5h","window":"5h","remaining_fraction":0.33,"reset_time":"2026-11-29T21:07:41Z"}]},
//     {"name":"Claude and GPT models","buckets":[ … "reset_time":"1970-01-01T00:00:00Z" … ]}]}}}
//
// Three rules:
//   * `--log-file <null device>`: every agy run writes a new `cli-<timestamp>.log` and agy keeps
//     only the newest ~30, so reading usage would push the user's own session logs out. Measured:
//     with the override the log directory and its `cli.log` link are untouched. On Windows the
//     null device must be spelled `NUL`, NOT Node's `os.devNull` (`\\.\nul`): agy tries to
//     `mkdir` the parent of `\\.\nul`, fails, and dumps its whole start-up log (~15 KB) on stderr
//     (measured, Windows 11, agy 1.5.30) — where NO_ACCOUNT_RE would then read a failed read as
//     "signed out". `NUL` gave the same JSON with an empty stderr (`agyLogSink`).
//   * The model-group names are text from Google's response, so they are reduced to one short
//     plain line before they become a label.
//   * A bucket nobody has touched reports a reset time of the Unix epoch; that is "no reset
//     scheduled", never a reset in 1970.
//   * Third-party model buckets (`3p-*`, the "Claude and GPT models" group) are dropped: only
//     Antigravity's own Gemini quota is shown.
import { execFile } from 'child_process'
import os from 'os'
import type { ProviderUsage, UsageLimit } from '../../shared/types'
import { findAgy } from '../agents/hooks/antigravity'
import { directExecutableInvocation } from '../exec-path'

/** Wall-clock bound for one `agy` run. agy's own `--print-timeout` sits inside it. */
const RUN_TIMEOUT_MS = 20_000
const PRINT_TIMEOUT = '15s'
/** The JSON answer is ~2 KB; anything near this is not the answer we asked for. */
const MAX_OUTPUT_BYTES = 256 * 1024
const LABEL_MAX = 40

const WINDOW_MINUTES: Record<string, number> = { '5h': 300, weekly: 10_080, daily: 1_440 }

export const AGY_USAGE_ARGS = (logFile: string): string[] => [
  '-p',
  '/usage',
  '--output-format',
  'json',
  '--print-timeout',
  PRINT_TIMEOUT,
  '--log-file',
  logFile
]

function snapshot(limits: UsageLimit[], status: ProviderUsage['status']): ProviderUsage {
  return { provider: 'antigravity', limits, account: null, updatedAt: Date.now(), status }
}

/**
 * A model group's name as a label: "Gemini Models" → "Gemini", "Claude and GPT models" →
 * "Claude and GPT". One line, no control or format characters, capped. Empty → null.
 */
export function groupLabel(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const clean = name
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+models?$/i, '')
    .trim()
  if (!clean) return null
  return clean.length > LABEL_MAX ? `${clean.slice(0, LABEL_MAX - 1)}…` : clean
}

function windowWord(window: string): string {
  if (window === '5h') return '5h'
  if (window === 'weekly') return 'Weekly'
  if (window === 'daily') return 'Daily'
  return window
}

/** A reset time, or null for the epoch placeholder and anything unparsable. */
function resetAt(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const t = Date.parse(raw)
  return Number.isFinite(t) && t > 0 ? t : null
}

/**
 * The `/usage` JSON → limits. Returns null when the payload is not a successful `/usage` answer
 * at all (so the caller can tell "no quota to report" from "this is not what we asked for").
 * agy reports what is LEFT (`remaining_fraction`); every other provider reports what is used.
 */
export function parseAgyUsage(data: unknown): UsageLimit[] | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, any>
  if (d.status !== 'SUCCESS') return null
  const groups = d.command?.data?.groups
  if (!Array.isArray(groups)) return null

  const rows: { group: string | null; window: string; remaining: number; reset: unknown }[] = []
  for (const g of groups) {
    if (!g || typeof g !== 'object' || !Array.isArray(g.buckets)) continue
    const group = groupLabel(g.name)
    for (const b of g.buckets as unknown[]) {
      if (!b || typeof b !== 'object') continue
      const bucket = b as Record<string, any>
      if (isThirdPartyBucket(bucket.id)) continue
      const remaining = bucket.remaining_fraction
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue
      const window = typeof bucket.window === 'string' ? bucket.window : ''
      rows.push({ group, window, remaining, reset: bucket.reset_time })
    }
  }

  // One model group left (the normal case: Gemini) names its limits by window alone; several
  // keep the group in the label so two "5h" bars cannot be confused.
  const named = new Set(rows.map((r) => r.group)).size > 1
  return rows.map(({ group, window, remaining, reset }) => {
    const word = windowWord(window)
    return {
      kind: window === '5h' ? 'session' : window === 'weekly' ? 'weekly_scoped' : `agy_${window || 'limit'}`,
      group: window === '5h' ? 'session' : window === 'weekly' ? 'weekly' : null,
      usedPercent: Math.min(100, Math.max(0, Math.round((1 - remaining) * 100))),
      severity: null,
      resetsAt: resetAt(reset),
      // Only the measured windows get a duration; a new one is shown by its own word.
      windowMinutes: WINDOW_MINUTES[window] ?? null,
      scopeLabel: named && group ? (word ? `${group} · ${word}` : group) : word || group,
      isActive: false
    }
  })
}

/**
 * Antigravity also sells quota for OTHER vendors' models (the "Claude and GPT models" group,
 * bucket ids `3p-weekly` / `3p-5h`). Those are not Antigravity's own limits and the Claude and
 * Codex rows already cover those vendors, so they are left out. Keyed on agy's own `3p-` id
 * prefix, never on the group's display name.
 */
export function isThirdPartyBucket(id: unknown): boolean {
  return typeof id === 'string' && /^3p[-_]/i.test(id)
}

export interface AgyRunResult {
  /** null when the process could not be started or was killed (timeout). */
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  /** The process never started (ENOENT, EACCES): treated like agy not being installed. */
  spawnFailed?: boolean
}

export type AgyRunner = (executable: string, args: string[]) => Promise<AgyRunResult>

/** The child gets the app's environment minus anything that would tie it to one of our panes. */
export function agyUsageEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith('NODETERM_')) continue
    out[k] = v
  }
  return out
}

const defaultRunner: AgyRunner = (executable, args) =>
  new Promise((resolve) => {
    execFile(
      executable,
      args,
      {
        // Print mode reads project settings from its cwd; a usage read belongs to no project.
        cwd: os.tmpdir(),
        env: agyUsageEnv(),
        timeout: RUN_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null
        resolve({
          code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut: !!e?.killed,
          spawnFailed: !!e && (e.code === 'ENOENT' || e.code === 'EACCES' || e.code === 'EPERM')
        })
      }
    )
  })

/** Wording agy uses when there is no account quota to read: signed out, or an API key. */
const NO_ACCOUNT_RE = /not logged in|sign in|log in|login|GEMINI_API_KEY|api key/i

/**
 * Where agy's log goes: the platform's null device, spelled the way agy (a Go binary) accepts it.
 * On Windows that is `NUL`; `os.devNull` (`\\.\nul`) makes agy fail to create a log directory
 * and print its whole start-up log on stderr instead (see the module comment).
 */
export function agyLogSink(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'NUL' : os.devNull
}

export interface AntigravityUsageDeps {
  findAgy?: () => string | null
  run?: AgyRunner
  logFile?: string
  platform?: NodeJS.Platform
}

/**
 * Antigravity usage. Never rejects.
 *   'unavailable' — agy is not installed, not signed in, or signed in with an API key (agy has no
 *                    account quota to show then, and exits 2); the row is hidden.
 *   'error'       — agy ran and could not answer (timeout, a failed quota read, output we do not
 *                    recognise); the service then keeps the last good numbers.
 */
export async function fetchAntigravityUsage(deps: AntigravityUsageDeps = {}): Promise<ProviderUsage> {
  try {
    const agy = (deps.findAgy ?? findAgy)()
    if (!agy) return snapshot([], 'unavailable')
    const logFile = deps.logFile ?? agyLogSink(deps.platform ?? process.platform)
    const inv = directExecutableInvocation(agy, AGY_USAGE_ARGS(logFile), {
      platform: deps.platform
    })
    if (!inv) return snapshot([], 'unavailable')

    const res = await (deps.run ?? defaultRunner)(inv.executable, inv.args)
    if (res.timedOut) return snapshot([], 'error')
    if (res.spawnFailed) return snapshot([], 'unavailable')

    let parsed: unknown = null
    try {
      parsed = JSON.parse(res.stdout.trim())
    } catch {
      parsed = null
    }
    const limits = parsed ? parseAgyUsage(parsed) : null
    if (res.code === 0 && limits) return snapshot(limits, limits.length > 0 ? 'ok' : 'unavailable')

    if (res.code === 2) return snapshot([], 'unavailable')
    const said = `${res.stderr}\n${parsed && typeof (parsed as any).response === 'string' ? (parsed as any).response : res.stdout}`
    if (NO_ACCOUNT_RE.test(said)) return snapshot([], 'unavailable')
    return snapshot([], 'error')
  } catch {
    return snapshot([], 'error')
  }
}
