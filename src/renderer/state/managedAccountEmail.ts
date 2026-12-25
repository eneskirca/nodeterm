import type { ClaudeUsage, RemoteAccountUsage } from '@shared/types'
import { useSettings } from './settings'

// The saved email of a MANAGED account follows the login its home really holds. It used to be
// written once, at the first login, so an account logged in again as someone else kept the first
// name even across restarts. Display only: nothing here decides which account a node runs under.
//
// One rule for Claude and Codex accounts, because it trusts nothing in the record: it only compares
// `id` and `host`. Finishing a PENDING login stays with each provider's own wait/reconcile
// (`codexAccountReconcile.ts`), so this never touches a pending account.

interface SavedAccount {
  id: string
  label: string
  email?: string | null
  pending?: boolean
  host?: string
}

/** An identity just read for one account. `host` = the machine that answered (absent = this one). */
interface LiveIdentity {
  id: string
  host?: string
  email: string | null | undefined
}

/** What the Add flows name an account until its login is captured. */
const GENERATED_LABELS = ['New account', 'New Codex account']

/**
 * `accounts` with the live email saved, or the SAME array when there is nothing to change (no email
 * read, no such settled account on that machine, or already saved), so a caller can skip the write.
 * The label follows only while it is generated or is the old email; anything else was chosen.
 */
export function followLiveEmail<T extends SavedAccount>(accounts: T[], live: LiveIdentity): T[] {
  const email = live.email?.trim()
  if (!email) return accounts
  let changed = false
  const next = accounts.map((a) => {
    if (a.id !== live.id || (a.host || '') !== (live.host || '')) return a
    if (a.pending || a.email === email) return a
    changed = true
    const follows = a.label === a.email || GENERATED_LABELS.includes(a.label)
    return { ...a, email, label: follows ? email : a.label }
  })
  return changed ? next : accounts
}

/** Merge onto the list as it is NOW: a late answer must not undo a removal or an edit. */
function save(kind: 'claudeAccounts' | 'codexAccounts', live: LiveIdentity): void {
  const { settings, update } = useSettings.getState()
  if (kind === 'claudeAccounts') {
    const next = followLiveEmail(settings.claudeAccounts, live)
    if (next !== settings.claudeAccounts) update({ claudeAccounts: next })
  } else {
    const next = followLiveEmail(settings.codexAccounts, live)
    if (next !== settings.codexAccounts) update({ codexAccounts: next })
  }
}

/** A usage read of a managed Claude account on this machine: it carries the login it read. */
export function noteClaudeAccountUsage(id: string, usage: ClaudeUsage | null | undefined): void {
  save('claudeAccounts', { id, email: usage?.email })
}

/** The same for an SSH host's rows. (A Codex usage row carries the SAVED email, never a live one.) */
export function noteRemoteClaudeAccountUsage(rows: RemoteAccountUsage[]): void {
  for (const row of rows) {
    if (row.accountId === null || row.provider === 'codex') continue
    save('claudeAccounts', { id: row.accountId, host: row.hostKey, email: row.usage.email })
  }
}

function readCodex(id: string, host?: string, projectId?: string): void {
  const api = window.nodeTerminal.codexAccounts
  void (projectId ? api.identity(id, { projectId }) : api.identity(id))
    .then((identity) => save('codexAccounts', { id, host, email: identity?.email }))
    .catch(() => {})
}

/** Settings → Accounts was opened: ask who this machine's accounts are logged in as now. Claude
 *  answers from the usage cache while its login on disk is unchanged; Codex from its auth file. */
export function refreshLocalManagedEmails(): void {
  const { claudeAccounts, codexAccounts } = useSettings.getState().settings
  for (const { id, host, pending } of claudeAccounts) {
    if (host || pending) continue
    void window.nodeTerminal.usage
      .fetch(id)
      .then((usage) => noteClaudeAccountUsage(id, usage))
      .catch(() => {})
  }
  for (const { id, host, pending } of codexAccounts) if (!host && !pending) readCodex(id)
}

/** Each read is two ssh execs on the host. */
const REMOTE_MIN_MS = 30_000
const remoteReadAt = new Map<string, number>()

/** The Codex accounts of CONNECTED hosts, each asked on its own host. (Their Claude accounts are
 *  followed by the usage indicator's read of the host, which already happens.) */
export function refreshRemoteCodexEmails(
  connectedProjectIdForHost: (host?: string) => string | undefined
): void {
  for (const { id, host, pending } of useSettings.getState().settings.codexAccounts) {
    const projectId = host && !pending ? connectedProjectIdForHost(host) : undefined
    if (!projectId || Date.now() - (remoteReadAt.get(id) ?? -Infinity) < REMOTE_MIN_MS) continue
    remoteReadAt.set(id, Date.now())
    readCodex(id, host, projectId)
  }
}
