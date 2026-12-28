import type { ClaudeUsage } from '@shared/types'
import { SYSTEM_COLORS } from './palette'
// Pure formatting helpers for the usage indicator.

/** "just now" / "5m ago" / "2h ago". */
export function formatTimeAgo(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return 'just now'
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  return `${hours}h ago`
}

const LOGIN_EXPIRED_TEXT: Record<NonNullable<ClaudeUsage['loginExpired']>, string> = {
  renewable: 'Login expired — press refresh to renew it.',
  'sign-in': 'Login expired and could not be renewed — sign in to this account again.',
  'outdated-cli': 'Login expired — renewing it needs Claude Code 2.1 or newer.',
  'no-cli': 'Login expired — renewing it needs Claude Code, which could not be started here.',
  system: 'Login expired — it renews the next time Claude Code runs.'
}

/**
 * The line for a Claude read that failed with no numbers to show. A 429 is named: the usage
 * endpoint's budget is shared with every Claude CLI using the same login, and a generic
 * "could not read" sent people debugging an SSH link and credentials that were both fine.
 * `where` qualifies only the generic wording — a 429 says nothing about the host's link.
 */
export function usageFailureText(
  u: Pick<ClaudeUsage, 'rateLimited' | 'loginExpired'> | null | undefined,
  where = ''
): string {
  if (u?.loginExpired) return LOGIN_EXPIRED_TEXT[u.loginExpired]
  if (u?.rateLimited) return 'Rate limited by the usage endpoint (HTTP 429) — try again in a few minutes.'
  return where ? `Could not read usage ${where}.` : 'Could not read usage.'
}

/**
 * The note under bars the service KEPT because the latest read failed (`holdLastGood`: status
 * 'error' with limits). Null for anything else. Says how old the numbers are, since the pill
 * above shows them without a stamp.
 */
export function heldUsageText(u: {
  status: string
  limits: readonly unknown[]
  updatedAt: number
  rateLimited?: boolean
  loginExpired?: ClaudeUsage['loginExpired']
}): string | null {
  if (u.status !== 'error' || u.limits.length === 0) return null
  const ago = formatTimeAgo(u.updatedAt)
  const from = `numbers from ${ago === 'just now' ? 'a moment ago' : ago}.`
  if (u.loginExpired) return `${LOGIN_EXPIRED_TEXT[u.loginExpired]} Showing ${from}`
  const why = u.rateLimited ? 'was rate limited (HTTP 429)' : 'failed'
  return `Latest read ${why} — showing ${from}`
}

/** "Resets now" / "Resets in 1h 2m" / "Resets in 2d 4h". */
export function formatResetCountdown(resetsAt: number | null): string {
  if (resetsAt == null) return ''
  const ms = resetsAt - Date.now()
  if (ms <= 0) return 'Resets now'
  const totalMins = Math.floor(ms / 60_000)
  if (totalMins < 60) return `Resets in ${totalMins}m`
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return remHours > 0 ? `Resets in ${days}d ${remHours}h` : `Resets in ${days}d`
  }
  return mins > 0 ? `Resets in ${hours}h ${mins}m` : `Resets in ${hours}h`
}

/**
 * Short display label for a Claude model id: "claude-opus-4-8" → "Opus 4.8",
 * "claude-haiku-4-5-20251001" → "Haiku 4.5" (date segments dropped), "claude-3-5-sonnet-…"
 * → "Sonnet 3.5". An id with no known family is returned as-is; null stays null.
 */
export function formatModelLabel(model: string | null): string | null {
  if (!model) return null
  const fam = /(opus|sonnet|haiku|fable|mythos)/i.exec(model)
  if (!fam) return model
  const family = fam[1][0].toUpperCase() + fam[1].slice(1).toLowerCase()
  const version = model
    .split(/[^a-zA-Z0-9]+/)
    .filter((p) => /^\d{1,3}$/.test(p))
    .join('.')
  return version ? `${family} ${version}` : family
}

// Literals, not tokens: the notch HUD draws these too and does not load styles.css.
const { red: RED, yellow: YELLOW, green: GREEN } = SYSTEM_COLORS.dark

/**
 * Fill color for a CONTEXT-WINDOW meter: green while low, yellow from 60% used, red past 85%.
 * Keyed to USED percent — the inverse scale of `barColor`/`severityColor`, which are keyed to
 * REMAINING provider quota. The two measure different things and must not share thresholds.
 * One definition for every context surface (ContextMeter, session rows, the notch HUD) — each
 * used to carry its own copy of these numbers (issue #78).
 */
export function contextFillColor(usedPercent: number): string {
  if (usedPercent > 85) return RED
  if (usedPercent >= 60) return YELLOW
  return GREEN
}

/** Bar color by remaining quota: green > 40%, yellow 20–40%, red < 20%. */
export function barColor(leftPercent: number): string {
  if (leftPercent > 40) return GREEN
  if (leftPercent >= 20) return YELLOW
  return RED
}

/**
 * Bar color for a usage limit. A provider that ships its own `severity` verdict knows the
 * account's plan and how close the window really is to biting — prefer it, and fall back to
 * our own percentage thresholds when it is null (most providers report none) or a value we
 * don't recognize.
 */
export function severityColor(severity: string | null, leftPercent: number): string {
  switch (severity) {
    case 'normal':
      return GREEN
    case 'warning':
      return YELLOW
    case 'critical':
    case 'exceeded':
      return RED
    default:
      return barColor(leftPercent)
  }
}

/**
 * The percentage a limit renders as, honouring the used/remaining/tokens display setting.
 * 'tokens' has no meaning for a percent-only surface (provider quota limits carry no raw token
 * count), so it folds to the 'used' wording there — never silently treated as 'remaining'.
 */
export function percentText(usedPercent: number, mode: 'used' | 'remaining' | 'tokens'): string {
  return mode === 'remaining'
    ? `${Math.round(100 - usedPercent)}% left`
    : `${Math.round(usedPercent)}% used`
}

/** Compact form for the pill: the bare number, no suffix (the segment label follows it). */
export function percentNumber(usedPercent: number, mode: 'used' | 'remaining' | 'tokens'): number {
  return Math.round(mode === 'remaining' ? 100 - usedPercent : usedPercent)
}

/**
 * Bar fill, honouring the used/remaining/tokens display setting — the fill tracks the same
 * quantity as the adjacent number, so "92% used" shows a nearly-full bar instead of a
 * barely-visible sliver. 'tokens' fills the same as 'used' (it just relabels the number).
 * Color is a separate call (`severityColor`/`barColor`) keyed to the true remaining percentage,
 * never to this value, so severity red/yellow/green doesn't flip meaning with the mode.
 */
export function barFillPercent(usedPercent: number, mode: 'used' | 'remaining' | 'tokens'): number {
  return mode === 'remaining' ? 100 - usedPercent : usedPercent
}

/** Humanize a token count: 48000 → "48k", 1_000_000 → "1M", 850 → "850". */
export function formatTokensShort(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1)).toString()}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

/**
 * Context-window pill text: token fraction in 'tokens' mode ("48k/200k"), else the percent
 * number with no suffix (caller appends "%"). Only context-window surfaces (ContextMeter,
 * SessionRow) have usedTokens/windowTokens to show; nothing else should call this.
 */
export function contextPillText(usedTokens: number, windowTokens: number, usedPercent: number, mode: 'used' | 'remaining' | 'tokens'): string {
  return mode === 'tokens'
    ? `${formatTokensShort(usedTokens)}/${formatTokensShort(windowTokens)}`
    : `${percentNumber(usedPercent, mode)}%`
}
