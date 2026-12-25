import { create } from 'zustand'
import type { ClaudeUsage, RemoteAccountUsage } from '@shared/types'

/**
 * Detected identity of the SYSTEM Claude account (the machine's default `~/.claude` login).
 * Managed accounts carry their captured email in settings, but the system account is implicit
 * (no ClaudeAccount record), so its email comes from the system usage snapshots main reads and
 * pushes. This store is the renderer's ONE source for it: anything that shows the system email
 * reads it here, so two places on a screen can never name two logins. Pickers/settings show it next
 * to "System account" so it stays distinguishable once managed accounts exist.
 */
interface SystemAccountState {
  email: string | null
  /** The system (`~/.claude`) login email of each SSH host (`user@host`) we have read usage
   *  from. Fed by the usage indicator's on-demand remote read — never probed for a label alone,
   *  since every remote read is an ssh exec plus an HTTPS request on the host. Absent = unknown. */
  remoteEmails: Record<string, string>
  /** Follow main's snapshots, and ask for one while no email is known. Cheap to repeat. */
  ensure(): void
  /** Ask main even when an email is known. It answers from its cache unless that is old or
   *  another login took its place, so this is for "the user is looking now", not for a timer. */
  refresh(): void
  /** Fold in a snapshot of this machine's system account. */
  noteLocal(usage: ClaudeUsage | null | undefined): void
  noteRemote(hostKey: string, email: string | null | undefined): void
}

let subscribed = false
let asking = false

export const useSystemAccount = create<SystemAccountState>((set, get) => ({
  email: null,
  remoteEmails: {},
  noteRemote(hostKey, email) {
    // A failed read carries no email; that is not evidence the host is signed out, so a known
    // email is kept rather than blanked.
    if (!email || get().remoteEmails[hostKey] === email) return
    set((s) => ({ remoteEmails: { ...s.remoteEmails, [hostKey]: email } }))
  },
  noteLocal(usage) {
    if (!usage) return
    // A snapshot without an email means one of two things. `unavailable`: no usable login was
    // found, so the old email must go — a logout looks exactly like this. (So does a Keychain that
    // refused one read; the label is then generic until the next one, which beats naming an
    // account that is gone.) Anything else: there IS a login, only its name could not be read,
    // which says nothing about the one we know.
    if (!usage.email && usage.status !== 'unavailable') return
    const email = usage.email || null
    if (get().email !== email) set({ email })
  },
  ensure() {
    if (!subscribed) {
      subscribed = true
      window.nodeTerminal.usage.onUpdate((u) => get().noteLocal(u))
    }
    if (!get().email) get().refresh()
  },
  refresh() {
    if (asking) return
    asking = true
    void window.nodeTerminal.usage
      .fetch()
      .then((u) => get().noteLocal(u))
      .catch(() => {})
      .finally(() => {
        asking = false
      })
  }
}))

/**
 * Record the host system-account emails carried by a remote usage read. Only a host's SYSTEM
 * Claude row counts (`accountId === null`, not codex): a managed account's email names that
 * account, not the `~/.claude` login the "System account" row launches under.
 */
export function noteRemoteSystemEmails(rows: RemoteAccountUsage[]): void {
  for (const row of rows) {
    if (row.accountId !== null || row.provider === 'codex') continue
    useSystemAccount.getState().noteRemote(row.hostKey, row.usage.email)
  }
}
