// S6 PR 8 — the discovered identity of the SYSTEM Codex account (`~/.codex`), per machine.
// Based on @Corvin's #112 (`src/renderer/state/systemCodexAccount.ts`).
//
// The system account is implicit (no CodexAccount record) and nothing pushes its email, so it is
// read when a surface that shows it opens, and for this machine also on returning to the window.
// There is no timer. Every machine has its own slot: a host's email never stands in for this one's.
//
// What an answer means: `{ email }` names the login; `{ email: null }` is an answer too (signed
// out, or a login without an email), so the old email goes; `null` or a rejection is a read that
// failed, which says nothing about the login, so a known email stays.

import { create } from 'zustand'

interface SystemCodexAccountState {
  /** This machine's system Codex login email, or null (unknown / not logged in). */
  email: string | null
  /** Per-host system login email; null = "answered, no email". Absent = never answered. */
  remoteEmails: Record<string, string | null>
  /** Re-read this machine's login. Cheap to repeat: see LOCAL_MIN_MS. */
  refresh(): void
  /** Re-read a connected host's login through `projectId`'s connection. See REMOTE_MIN_MS. */
  refreshRemote(host: string, projectId: string): void
}

/** A local read is a file read, so this only has to absorb a menu that is rebuilt on render. */
const LOCAL_MIN_MS = 2_000
/** A remote read is an ssh exec on someone else's machine. Failed reads count as well. */
const REMOTE_MIN_MS = 30_000

/** Local reads use the key '' (a host key is `user@host`, never empty). */
const inFlight = new Set<string>()
const startedAt = new Map<string, number>()

function read(
  host: string,
  minMs: number,
  ctx: { projectId: string } | undefined,
  apply: (email: string | null) => void
): void {
  const last = startedAt.get(host)
  if (inFlight.has(host) || (last !== undefined && Date.now() - last < minMs)) return
  inFlight.add(host)
  startedAt.set(host, Date.now())
  const api = window.nodeTerminal.codexAccounts
  void (ctx ? api.systemIdentity(ctx) : api.systemIdentity())
    .then((identity) => {
      if (identity) apply(identity.email || null)
    })
    .catch(() => {})
    .finally(() => inFlight.delete(host))
}

let followsFocus = false

export const useSystemCodexAccount = create<SystemCodexAccountState>((set, get) => ({
  email: null,
  remoteEmails: {},
  refresh() {
    if (!followsFocus) {
      // Only once some surface has asked: a window nobody showed this label in reads nothing.
      followsFocus = true
      window.addEventListener('focus', () => get().refresh())
    }
    read('', LOCAL_MIN_MS, undefined, (email) => {
      if (get().email !== email) set({ email })
    })
  },
  refreshRemote(host, projectId) {
    read(host, REMOTE_MIN_MS, { projectId }, (email) => {
      if (get().remoteEmails[host] === email) return
      set((s) => ({ remoteEmails: { ...s.remoteEmails, [host]: email } }))
    })
  }
}))

/** For a picker that names the system login of the machine it launches on. */
export function refreshSystemCodexFor(
  hostKey: string | undefined,
  connectedProjectIdForHost: (host?: string) => string | undefined
): void {
  if (!hostKey) return useSystemCodexAccount.getState().refresh()
  const projectId = connectedProjectIdForHost(hostKey)
  if (projectId) useSystemCodexAccount.getState().refreshRemote(hostKey, projectId)
}
