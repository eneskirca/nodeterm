import path from 'path'
import { promises as fs } from 'fs'
import { platform } from './platform'
import { writeFileAtomic } from './fs-atomic'
import type { RemoteEndDeferReason } from './remote-end'

/**
 * Remote sessions this machine still owes a `kill-session`.
 *
 * A node delete is a canvas edit, and the canvas edit must succeed: the user asked for the node to
 * be gone, and refusing while the host is unreachable strands it on the canvas with no better
 * offer than "try again later" — which is the same leak plus friction, and which they will answer
 * by deleting it again the moment the refusal is out of the way. So the delete goes through and
 * the KILL is written down instead, to be paid the next time that host is reachable.
 *
 * That is the repo rule about `ok:false` applied to a side effect rather than to a read: an
 * undelivered kill is not a delivered one, and the difference is recorded rather than swallowed by
 * the `catch {}` that used to stand here. Between the record and the drain the session is visible
 * where it has always been visible — the session-memory panel lists every `nt-` session on the
 * host — and it is now also listed here, by name, with the reason it was not killed.
 *
 * Keyed by `hostKey` (`user@host`), not by project: several projects share one host's `$HOME` and
 * one tmux server, so a host reached again through ANY of them can settle every session owed on
 * it. `projectId` rides along as provenance only.
 *
 * Two writers, one store: a node delete (`PtyManager.endRemoteSession`, whose late write is safe
 * because every spawn of the name waits for the delete to finish) and the by-name kill
 * (`SshProjectManager.killSessions`, through `requestRemoteKill` — project delete, "close and end
 * its sessions", the session-memory panel). The second one means a debt can name a session whose NODE STILL EXISTS,
 * which is why a spawn settles its own name before it starts (`claimPendingRemoteKill`).
 *
 * Desktop only in practice — the Server Edition wires no owner resolver, so it records nothing —
 * but the store itself is shell-neutral and lives in core for that reason.
 */
export interface PendingRemoteKill {
  /** `user@host` — what the drain matches on. */
  hostKey: string
  /** The tmux session NAME (`nt-<nodeId>`), already sanitized by `sessionName`. */
  session: string
  reason: RemoteEndDeferReason | 'delivery-failed'
  /**
   * ms epoch at which the request was made, by this machine's clock. Load-bearing: a debt is paid
   * with its AGE, and the host ends only a session that was started, and last attached to, longer
   * ago than that (`OwedKill`). There is no age cap and none is needed: an old request can only
   * end a session that is older still.
   */
  at: number
  /** Which project the node belonged to. Provenance; never the match key. */
  projectId?: string
}

/**
 * Bounded because this file is forever and a canvas churns through node ids: an unreachable host
 * that a user keeps deleting nodes on would otherwise grow it without limit. Oldest entries are
 * dropped first — a kill owed for months is the one least likely to still be worth sending, and
 * the session-memory panel remains the honest view of what is actually running on a host.
 */
export const PENDING_REMOTE_KILL_MAX = 500

const FILE = 'pending-remote-kills.json'

function filePath(): string {
  return path.join(platform().userDataDir, FILE)
}

/**
 * All writes go through one chain. Two deletes landing in the same tick otherwise read the file
 * before either wrote it and the second one's rewrite loses the first one's entry — the exact
 * shape of lost write this store exists to prevent, and the exact shape a canvas produces (a
 * multi-select Delete ends N nodes at once).
 */
let chain: Promise<unknown> = Promise.resolve()

/**
 * Settled debts the file still lists, because rewriting it failed (a full disk). Every read skips
 * them: without this a respawn that settled its name would leave the entry behind, and a later
 * connect would end the NEW session with it. Memory only, so it holds for this run of the app; the
 * next write that succeeds drops them from the file for good.
 */
const settledButOnFile = new Set<string>()

function serialize<T>(op: () => Promise<T>): Promise<T> {
  const run = chain.then(op, op)
  chain = run.catch(() => undefined)
  return run
}

function isPending(value: unknown): value is PendingRemoteKill {
  const e = value as Partial<PendingRemoteKill> | null
  return (
    !!e &&
    typeof e.hostKey === 'string' &&
    !!e.hostKey &&
    typeof e.session === 'string' &&
    !!e.session &&
    typeof e.at === 'number'
  )
}

/** Tolerant read: a hand-mangled or half-written file yields NO debts rather than throwing into a
 *  delete. Losing a record here costs a leaked session; throwing costs the delete itself. */
async function read(): Promise<PendingRemoteKill[]> {
  try {
    const raw = await fs.readFile(filePath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter(isPending).filter((e) => !settledButOnFile.has(payKey(e.hostKey, e.session)))
      : []
  } catch {
    return []
  }
}

async function write(entries: PendingRemoteKill[]): Promise<void> {
  const capped = entries.slice(-PENDING_REMOTE_KILL_MAX)
  await writeFileAtomic(filePath(), JSON.stringify(capped))
}

/** Every outstanding debt, oldest first. */
export function readPendingRemoteKills(): Promise<PendingRemoteKill[]> {
  return serialize(read)
}

/** What is owed on one host. */
export async function pendingRemoteKillsFor(hostKey: string): Promise<PendingRemoteKill[]> {
  return (await readPendingRemoteKills()).filter((e) => e.hostKey === hostKey)
}

/**
 * Record one undelivered kill. Idempotent per `(hostKey, session)` — re-deleting the same node, or
 * a drain attempt that failed again, refreshes the existing entry instead of stacking duplicates
 * that would each cost their own ssh round trip at drain time.
 *
 * Never throws: this runs inside a teardown whose other half has already committed, and a failed
 * bookkeeping write must not turn a delete the user watched succeed into a rejected promise.
 */
export function recordPendingRemoteKill(entry: Omit<PendingRemoteKill, 'at'>): Promise<void> {
  return serialize(async () => {
    try {
      const entries = (await read()).filter(
        (e) => !(e.hostKey === entry.hostKey && e.session === entry.session)
      )
      entries.push({ ...entry, at: Date.now() })
      // A new request for the name: an older entry stuck on file speaks for it again.
      settledButOnFile.delete(payKey(entry.hostKey, entry.session))
      await write(entries)
    } catch (error) {
      console.warn(
        `[pty] could not record the undelivered remote kill for ${entry.session}`,
        error instanceof Error ? error.message : String(error)
      )
    }
  })
}

/** Forget debts that have been settled (or that we have decided will never be). Holds even when the
 *  file cannot be rewritten (`settledButOnFile`), so it never rejects over a failed write. */
export function settlePendingRemoteKills(hostKey: string, sessions: string[]): Promise<void> {
  const done = new Set(sessions)
  return serialize(async () => {
    const entries = await read()
    const left = entries.filter((e) => !(e.hostKey === hostKey && done.has(e.session)))
    if (left.length === entries.length) return
    try {
      await write(left)
    } catch (error) {
      for (const session of done) settledButOnFile.add(payKey(hostKey, session))
      console.warn(
        `[pty] could not rewrite the list of undelivered remote kills for ${hostKey}; ${entries.length - left.length} settled one(s) are skipped until it can be`,
        error instanceof Error ? error.message : String(error)
      )
    }
  })
}

/**
 * What one attempt to deliver a kill came back with.
 *
 * - `true`: the session is PROVEN gone (killed, or tmux's "can't find session").
 * - `false`: no answer. It may still be alive, and the kill may still LAND.
 * - `'refused'`: the host turned the attempt away before it ran (`sshSessionRefused`). Not an
 *   answer about the session, but a certain one about the kill: it did not happen and never will by
 *   itself. The request stands, and nothing may start under the name as if it had been honoured.
 * - `'spared'`: the host looked and left the session running, because it was started, or somebody
 *   attached to it, AFTER the request (`remoteTmuxKillOwedArgs`). An answer, and a final one: the
 *   request was about a session nobody was in, and that is no longer what is there, so it is void.
 *   Only a kill that pays a debt can come back with it.
 */
export type KillAnswer = boolean | 'refused' | 'spared'

/**
 * What a sender is told about the request it is paying. Present for a debt (the drain, a respawn's
 * claim), absent for a kill sent the moment it was asked for: that one IS the request, and what it
 * finds on the host is what the user asked to end.
 */
export interface OwedKill {
  /** ms epoch at which the request was recorded on this machine. See `requestAgeSeconds`. */
  since: number
}
type SendKill = (session: string, owed?: OwedKill) => Promise<KillAnswer>

/**
 * How long ago a request was recorded, in whole seconds by this machine's clock, or `null` when it
 * cannot be said: the record is dated in the future (the clock was set back since, or the file was
 * edited). A sender takes it at the last moment before the kill leaves, because an age taken early
 * is too small by the time spent waiting, and too small is the unsafe side: it makes a session
 * started after the request look older than it.
 */
export function requestAgeSeconds(since: number, now: number = Date.now()): number | null {
  const age = Math.floor((now - since) / 1000)
  return Number.isFinite(age) && age >= 0 ? age : null
}

/**
 * Payments on the wire, by host + session. In memory on purpose: it orders work inside ONE process
 * (a drain or a fresh end request against a spawn of the same name), and a payment does not survive
 * the process that started it. Holds the LAST one per name: a request made while another payment
 * runs is chained behind it (`requestRemoteKill`).
 */
const paying = new Map<string, Promise<KillAnswer>>()
const payKey = (hostKey: string, session: string): string => `${hostKey}\n${session}`

/**
 * Names paid a moment ago, so a spawn that follows a payment it did not make still learns the
 * session is gone. The spawn decides warm-or-cold from a session list cached for about a second
 * (`remote-session-index.ts`); a list read just before the drain's kill landed still shows the
 * name, and a node told "warm" types no resume line into what is in fact a brand-new shell. The
 * window only has to outlast that cache, and an entry is consumed by the first spawn that asks.
 */
export const RECENTLY_PAID_MS = 5_000
const recentlyPaid = new Map<string, number>()

function takeRecentlyPaid(key: string): boolean {
  const now = Date.now()
  for (const [k, at] of recentlyPaid) if (now - at > RECENTLY_PAID_MS) recentlyPaid.delete(k)
  return recentlyPaid.delete(key)
}

/**
 * Pay ONE debt, if it is still owed, and say whether the session is now PROVEN gone.
 *
 * Shared by the drain and by a spawn of that name (`claimPendingRemoteKill`), so the two can never
 * both be on the wire for one session: whoever arrives second joins the payment already running.
 * "Still owed" is re-read here rather than trusted from a list taken earlier — the name may have
 * been claimed by a respawn, or paid by another project's drain of the same host, in between.
 * Never rejects.
 */
function payOne(hostKey: string, session: string, kill: SendKill): Promise<KillAnswer> {
  const key = payKey(hostKey, session)
  const current = paying.get(key)
  if (current) return current
  return occupy(key, async () => {
    const entry = (await pendingRemoteKillsFor(hostKey)).find((e) => e.session === session)
    if (!entry) return false
    // A debt is paid with its age, so the host ends only a session that is older than the request
    // (`remoteTmuxKillOwedArgs`). One that cannot be dated can never be paid safely: sent without
    // an age it would end whatever runs under the name today. It is dropped, and said.
    if (requestAgeSeconds(entry.at) === null) {
      await settlePendingRemoteKills(hostKey, [session])
      console.warn(
        `[pty] the end request owed for ${session} on ${hostKey} was dropped: it is dated in the future, so it cannot be compared with the session's start`
      )
      return 'spared'
    }
    return killAndSettle(hostKey, session, (name) => kill(name, { since: entry.at }))
  })
}

/**
 * Send one kill; on an answer, forget the debt. On silence or a refusal, touch nothing.
 *
 * Two answers settle it: proof that the session is gone, and `'spared'`, the host's word that the
 * session there was started or entered after the request. The second leaves a session running, so it is not
 * carried to the next spawn as "paid" and it is logged: nothing else will say why a session the
 * user asked to end is still there.
 */
async function killAndSettle(
  hostKey: string,
  session: string,
  kill: SendKill
): Promise<KillAnswer> {
  const answer = await kill(session)
  if (answer === 'spared') {
    // A session IS there: a "paid a moment ago" mark for the name no longer describes the host.
    recentlyPaid.delete(payKey(hostKey, session))
    await settlePendingRemoteKills(hostKey, [session])
    console.warn(
      `[pty] the end request owed for ${session} on ${hostKey} was dropped: the session there was started or entered after the request, so it was left running`
    )
    return answer
  }
  if (answer !== true) return answer
  recentlyPaid.set(payKey(hostKey, session), Date.now())
  await settlePendingRemoteKills(hostKey, [session])
  return true
}

/** Hold `key` in `paying` for as long as `work` runs. Synchronous up to the reservation, so a spawn
 *  asking in the same tick already sees it. Never rejects: a throw is "still owed". */
function occupy(key: string, work: () => Promise<KillAnswer>): Promise<KillAnswer> {
  const run = work().catch(() => false)
  paying.set(key, run)
  void run.then(() => {
    if (paying.get(key) === run) paying.delete(key)
  })
  return run
}

/**
 * End `session` on `hostKey` now, owing it unless the host proves it gone. Resolves the
 * `KillAnswer`: only `true` means it is. For a caller that has a connection to send over.
 *
 * The debt is written BEFORE the kill goes out and never after it (issue #1420). Written after a
 * failed kill, it arrives up to a command timeout later, and a node respawned in between has
 * already settled its name: the late entry then ends that node's new session at some later connect.
 * Written first, a silent host simply leaves it where it is, a respawn that dropped it meanwhile
 * is not overruled, and quitting mid-kill loses nothing.
 *
 * The name is reserved in `paying` from the first instant, so a respawn waits for this kill instead
 * of starting under it. A payment already running is waited for, not joined: this request may be
 * broader (the panel's covers both sockets) or newer than the one on the wire.
 *
 * `debt: null` is for a kill that must not be owed (a recycle: the node stays, and may be joined
 * live, where nothing settles a debt). It is still reserved, so the ordering holds.
 */
export function requestRemoteKill(
  hostKey: string,
  session: string,
  debt: Pick<PendingRemoteKill, 'reason' | 'projectId'> | null,
  kill: SendKill
): Promise<KillAnswer> {
  const key = payKey(hostKey, session)
  const before = paying.get(key)
  return occupy(key, async () => {
    await before
    if (debt) await recordPendingRemoteKill({ hostKey, session, ...debt })
    return killAndSettle(hostKey, session, kill)
  })
}

/**
 * Pay off what a host owes, now that it is reachable again.
 *
 * `kill` returns whether the session is PROVEN gone — delivered, or answered by tmux's own "can't
 * find session". No answer and a refusal leave the entry exactly where it was, because a failed read (or a
 * master that dropped again mid-drain) is never evidence of absence: dropping the debt there would
 * reintroduce the silent leak one layer up.
 *
 * `kill` is handed the request's date (`OwedKill`) and must send the kill that carries its age. A
 * session started or entered after the request is left running and the entry is dropped
 * (`'spared'`): what the three outcomes do to the record is, in one place, gone or absent =
 * settled, newer = void, the host could not tell = kept.
 *
 * Best-effort by contract, and never throws: it runs off the back of a `connected` event, which
 * must never fail because a cleanup could not.
 */
export async function drainPendingRemoteKills(
  hostKey: string,
  kill: SendKill
): Promise<{ settled: string[]; owed: number }> {
  let owed: PendingRemoteKill[] = []
  try {
    owed = await pendingRemoteKillsFor(hostKey)
  } catch {
    return { settled: [], owed: 0 }
  }
  const settled: string[] = []
  // One at a time: every kill is an ssh exec on the host's one multiplexed connection, and a
  // reconnect is exactly when that connection is busiest.
  for (const entry of owed) {
    if ((await payOne(hostKey, entry.session, kill)) === true) settled.push(entry.session)
  }
  return { settled, owed: owed.length }
}

/** Is a kill owed (or being paid right now) for this name on this host? */
export async function remoteKillOwed(hostKey: string, session: string): Promise<boolean> {
  if (paying.has(payKey(hostKey, session))) return true
  try {
    return (await pendingRemoteKillsFor(hostKey)).some((e) => e.session === session)
  } catch {
    return false
  }
}

/**
 * This machine is about to START `session` on `hostKey` again. Whatever it owed that name is dealt
 * with HERE, before the spawn, and is gone afterwards — unless the answer is `refused`, and then the
 * spawn must not happen.
 *
 * Why (issue #1420): a debt says "kill this name whenever you next can", and that sentence is true
 * only while nothing runs under the name. It stops being true the moment a node respawns it — and
 * a debt can belong to a node that still exists: "close project and end its sessions" keeps the
 * nodes, an undo brings a deleted node back. Paid any later, the kill lands on the session that
 * node is working in now, long after the request that queued it and with nothing on screen
 * connecting the two. So the spawn is the last moment the request can be honoured:
 *
 * - `paid`: the old session is proven gone — by `kill`, by a drain payment this call joined, or by
 *   one that finished a moment ago. The caller is about to create a fresh one, and its cached view
 *   of the host is stale.
 * - `voided`: the host gave no answer. The request is DROPPED rather than kept: a debt that
 *   outlives the respawn is the one outcome this function exists to rule out. Logged, because the
 *   old session may still be running and nothing else will say so.
 * - `refused`: the host is there but turned the kill away (see `KillAnswer`). The entry is KEPT and
 *   the caller must NOT start the session: it would attach to the very one the user asked to end,
 *   and a kept entry under a running node is the kill that lands on live work later. Refusing the
 *   start keeps the request and the rule. The caller says so on screen; the next try, or that
 *   host's next connect, pays it.
 * - `spared`: the host answered that the session under the name was started, or attached to, AFTER
 *   the request, and left it running. The entry is dropped: the request was about a session nobody
 *   has been in since. The caller starts, and attaches to that session like any other that is
 *   already there. Under a project file shared through the host it is the same node, opened from
 *   another computer.
 * - `none`: nothing was owed. The only case that costs no ssh round trip, and the ordinary one.
 *
 * A kill already on the wire (a drain's, or a `requestRemoteKill`) is waited for to its end, however
 * long ITS timeout is: starting while it may still land would put the new session under it.
 *
 * Never throws; a failed bookkeeping read must not fail a spawn.
 */
export async function claimPendingRemoteKill(
  hostKey: string,
  session: string,
  kill: SendKill
): Promise<'none' | 'paid' | 'voided' | 'refused' | 'spared'> {
  try {
    const key = payKey(hostKey, session)
    // Nothing owed now — but a drain may have paid this name a moment ago (see `recentlyPaid`).
    if (!(await remoteKillOwed(hostKey, session))) return takeRecentlyPaid(key) ? 'paid' : 'none'
    let gone = await payOne(hostKey, session, kill)
    // A request that queued up behind that payment is on the wire now; it must land first too.
    for (let next = paying.get(key); next; next = paying.get(key)) gone = await next
    // Only while it is really on file: a refused recycle (`debt: null`) has nothing to keep, and
    // holding its node back would wait for a payment nobody owes.
    if (gone === 'refused' && (await remoteKillOwed(hostKey, session))) return 'refused'
    // Unconditional: `payOne` forgets the entry only on proof, and the spawn must not leave one.
    await settlePendingRemoteKills(hostKey, [session])
    takeRecentlyPaid(key)
    if (gone === true) return 'paid'
    // Already logged where the answer arrived (`killAndSettle`).
    if (gone === 'spared') return 'spared'
    console.warn(
      `[pty] the end request owed for ${session} on ${hostKey} was dropped: the host did not answer and the node is starting again, so it may attach to the old session`
    )
    return 'voided'
  } catch {
    return 'none'
  }
}
