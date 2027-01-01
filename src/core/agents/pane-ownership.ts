/**
 * The runtime pane-ownership ledger: nodeId → the project that actually SPAWNED that node's pane,
 * this process run. It exists because the persisted store cannot be trusted to answer "who owns
 * this pane?" — `.nodeterm/project.json` is git-shared and hand-editable, so a hostile/cloned
 * project can LIST any node id, including one a different project is really running. A messaging
 * grant is per project, and panes are keyed by the BARE node id globally (tmux `nt-<nodeId>`), so
 * ownership derived from the file is a confused-deputy hole: PR #237's re-review drove it end to
 * end (a granted project A delivered into ungranted project B's live pane just by listing B's id).
 *
 * THE ONE FACT THAT IS NOT FORGEABLE BY A CLONED FILE is which project's `create()` actually
 * brought the tmux session into being. That is what this records, and only that:
 *
 *  - Recorded ONLY on a GENUINE FRESH SPAWN (`PtyManager.spawnNew` with `fresh === true` — no live
 *    session existed to reattach to). An attach/co-attach to a session someone else spawned never
 *    records, so a second project that merely OPENS a node id another project is running cannot
 *    claim it. `fresh` is the manager's own signal, not anything off the wire or the file.
 *  - The owner value is the machine-local project id the renderer passed at the create call
 *    (`PtyCreateOptions.ownerProjectId`) — the entry id (`IndexEntryV3.id`), never the file's
 *    git-copied `id`. A cloned repo gets a fresh entry id, so it cannot inherit another copy's
 *    ownership either.
 *
 * ── COLD STATE / RESTART (issue #1152) ──────────────────────────────────────────────────────────
 * The runtime map starts empty every run, and after an app restart the session a node lives in
 * usually survived, so the renderer's re-open ATTACHES (`fresh === false`). An attach still never
 * mints ownership. What it may do is RESTORE the owner a genuine fresh spawn recorded earlier:
 *
 *  - A fresh spawn also writes a machine-local RECORD (`<userData>/pane-owners/<sha256(nodeId)>.json`,
 *    0600, atomic): node id, project id, a BINDING (below) and an HMAC over all three. The key is
 *    derived for this purpose only from the installation's node-auth secret (`paneOwnerKey`), so a
 *    per-node token a pane legitimately holds is not a signature over anything here, and a record
 *    copied from another installation does not verify.
 *  - A warm attach restores the map only when the record verifies AND names this node, the project
 *    making the create call, and the binding the caller measured NOW. Missing, tampered, foreign,
 *    other-project or other-binding records restore nothing: the pane stays UNPROVEN and every gate
 *    refuses it, exactly as before this existed.
 *
 * THE BINDING says which session the record vouches for, and it differs by backend because the
 * backends differ in what they can cheaply tell us:
 *
 *  - LOCAL TMUX: `tmux|<server pid>|<session id>|<session created>` (`TMUX_GENERATION_FORMAT`,
 *    read with one asynchronous `display-message` AFTER the spawn or attach, never on the spawn
 *    path). A session killed and re-created under the same name has a new session id; a new tmux
 *    server has a new pid. So a record left by a dead session never vouches for a different
 *    session that later got its name. The session, not its pane: the active pane changes whenever
 *    an agent splits the window or the pane is respawned, and the owner of a session is whoever
 *    created the session.
 *  - SSH PROJECT: `ssh|<user>@<host>:<port>`, and the SESSION HOST: a constant. NO generation.
 *    The record lives on THIS machine (keyed by node id) even though an SSH pane is remote: it
 *    answers "did this installation's project create that session", which only this installation
 *    can know, and a second machine opening the same remote project keeps its own records.
 *    What the weaker binding admits is stated at `sshOwnerBinding`.
 *  - A plain shell (no persistence) and the Zellij backend get NO record: a plain shell dies with
 *    the app, so every open of it is a fresh spawn that records in memory, and Zellij stays
 *    unproven across a restart as it always was. Their fresh spawn still REMOVES any older record
 *    for the node, so a record from another backend cannot outlive the session it described.
 *
 * We never infer ownership from project.json or from a tmux session-environment variable: both
 * are writable by the party this ledger does not trust (the file) or by any pane's own shell.
 *
 * WHAT THE RECORD DOES NOT DEFEND AGAINST, stated once: a process running as the same OS user.
 * It can read the 0600 secret on a keyring-less host, and far more simply it can type into any
 * pane through the tmux socket without asking this ledger anything. The ledger exists so the
 * git-shared project file cannot grant messaging on its own; that is the property that now
 * survives a restart.
 *
 * ── SCOPE ───────────────────────────────────────────────────────────────────────────────────────
 * This is scoped to tmux-pane messaging ownership but is intentionally feature-neutral: S8 PR 4's
 * BrowserControlLedger and messaging PR 7's deliver-on-idle queue want the same "who really spawned
 * this node" answer and can consume `paneOwnerProject` directly. It lives in `src/core` (no
 * electron, no main import) so it ships on both shells; the opt-in Server Edition control runtime
 * now records and reads it through the same PtyManager and messaging service as desktop.
 */

import { createHash, createHmac, timingSafeEqual } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { platform } from '../platform'
import { removeAtomic, writeFileAtomic } from '../fs-atomic'
import { isSafeNodeId } from './node-auth-token'

/** nodeId → owning projectId (machine-local entry id), proved this run or restored from a record. */
const owners = new Map<string, string>()

/** Derives the record key from the node-auth secret. A different string than every other use of
 *  that secret (`nt-node-auth-v1|`, `nt-node-auth-kid-v1`), so no value handed to a pane is a
 *  valid signature here. */
const OWNER_KEY_CONTEXT = 'nt-pane-owner-key-v1'
/** Domain prefix of the signed message itself; the binding is the LAST field, so a `|` inside it
 *  (a tmux generation has several) cannot shift a field boundary: ids are `isSafeNodeId`. */
const OWNER_PROOF_PREFIX = 'nt-pane-owner-v2|'
const RECORD_VERSION = 2
const RECORD_DIR = 'pane-owners'
/** A record is a few hundred bytes; anything far larger is not one of ours. */
const RECORD_MAX_BYTES = 4096

interface StoredPaneOwner {
  version: typeof RECORD_VERSION
  nodeId: string
  projectId: string
  binding: string
  mac: string
}

/**
 * The tmux format a LOCAL session's generation is read with: server pid, session id (`$N`, never
 * reused within one server), creation time. All three predate tmux 3.2. An exact target that is
 * gone makes `display-message` exit 0 with the session fields EMPTY (measured on 3.4: `4242||`),
 * which `parseTmuxGeneration` refuses.
 */
export const TMUX_GENERATION_FORMAT = '#{pid}|#{session_id}|#{session_created}'

/** The generation off one `display-message -p` line, or undefined for anything else. */
export function parseTmuxGeneration(stdout: string): string | undefined {
  const line = stdout.replace(/\r?\n$/, '')
  return /^\d+\|\$\d+\|\d+$/.test(line) ? line : undefined
}

/** The binding of a LOCAL tmux session: this exact generation and no other. */
export function localTmuxOwnerBinding(generation: string): string {
  return `tmux|${generation}`
}

/**
 * The binding of an SSH project's pane: the endpoint, and NO generation (reading one costs a
 * remote round trip per attach; it is a follow-up).
 *
 * WHAT THAT ADMITS. The record keeps vouching after its session died, so it restores the owner
 * onto a LATER session of the same name on the same endpoint that this installation did not
 * create. Every fresh spawn this installation makes rewrites the record, so the later session can
 * only come from somewhere that does not share this record store: another machine (or a second
 * installation) logged in to the same remote account, or a person at that account's shell. Each
 * of those already holds the remote tmux socket and can read and type into every pane on it
 * without this ledger. And the owner restored is never a different project: it is the one that
 * created the previous session of that name, asking again from the same machine.
 */
export function sshOwnerBinding(conn: { host: string; user?: string; port?: number }): string {
  return `ssh|${conn.user ?? ''}@${conn.host}:${conn.port ?? 22}`
}

/**
 * The binding of a session-host pane (Windows, or a machine without tmux): no generation, the
 * host keeps none. The same admission as `sshOwnerBinding`, and narrower in practice: the name
 * can only be reused by another process of the same OS user that speaks the host's protocol.
 */
export const SESSION_HOST_OWNER_BINDING = 'session-host'

function paneOwnerKey(secret: Buffer): Buffer {
  return createHmac('sha256', secret).update(OWNER_KEY_CONTEXT).digest()
}

function ownerProof(secret: Buffer, nodeId: string, projectId: string, binding: string): string {
  return createHmac('sha256', paneOwnerKey(secret))
    .update(`${OWNER_PROOF_PREFIX}${nodeId}|${projectId}|${binding}`)
    .digest('base64url')
}

function ownerDir(): string {
  return path.join(platform().userDataDir, RECORD_DIR)
}

/** Hashed, so a node id never becomes a path segment (it is attacker-shaped, and two ids that
 *  differ only in case would share a file on a case-insensitive filesystem). */
function ownerFile(nodeId: string): string {
  return path.join(ownerDir(), `${createHash('sha256').update(nodeId).digest('hex')}.json`)
}

function proofMatches(secret: Buffer, stored: StoredPaneOwner): boolean {
  const expected = Buffer.from(
    ownerProof(secret, stored.nodeId, stored.projectId, stored.binding)
  )
  const actual = Buffer.from(stored.mac)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/**
 * Per-node order for everything that touches a record. A fresh spawn's write is DEFERRED (the
 * local generation is read after the session's first output), so without this a delete that
 * lands in between would be followed by the write it was meant to remove, and a second spawn's
 * record could be overwritten by the first one's late write.
 */
const chains = new Map<string, Promise<unknown>>()
/** The latest claim on a node's record: a deferred write goes ahead only if it is still this. */
const claims = new Map<string, symbol>()

function inOrder<T>(nodeId: string, op: () => Promise<T>): Promise<T> {
  const next = (chains.get(nodeId) ?? Promise.resolve()).then(op, op)
  chains.set(nodeId, next)
  const done = (): void => {
    if (chains.get(nodeId) === next) chains.delete(nodeId)
  }
  next.then(done, done)
  return next
}

/**
 * THE FRESH-GATE, pure and pinned: may this create() record pane ownership? True ONLY for a
 * genuine fresh spawn (`fresh === true`) of a persistent node (`persistKey`) whose owner is known
 * (`ownerProjectId`). This is the load-bearing security property — recording on an ATTACH
 * (`fresh === false`) would let a project claim a pane it merely re-opened after a restart, which
 * is exactly the confused deputy this ledger closes. Extracted so the gate has its own unit test
 * (`pane-ownership.test.ts`) rather than living only inside `spawnNew`.
 */
export function shouldRecordOwnership(
  fresh: boolean,
  persistKey: string | undefined,
  ownerProjectId: string | undefined
): boolean {
  return fresh === true && !!persistKey && !!ownerProjectId
}

/**
 * Record the owner of a node whose pane was just GENUINELY spawned. Call site: `spawnNew`, guarded
 * by `fresh === true` and a present `persistKey` + `ownerProjectId`. A fresh spawn for an id that
 * somehow already has an entry OVERWRITES it — the live pane is the one that just came into being.
 * A missing owner is a no-op (old callers / tests that pass no `ownerProjectId` simply leave the
 * pane unproven, which fails closed downstream — the correct direction).
 */
export function recordFreshSpawnOwner(nodeId: string, ownerProjectId: string | undefined): void {
  if (!nodeId || !ownerProjectId) return
  owners.set(nodeId, ownerProjectId)
}

/**
 * A genuine fresh spawn takes over this node's record: whatever an older session left no longer
 * describes the pane. Returns the claim `persistPaneOwner` must present, so a write that was
 * deferred behind a session's first output cannot land after a newer spawn or a delete.
 */
export function claimPaneOwnerRecord(nodeId: string): symbol {
  const claim = Symbol(nodeId)
  claims.set(nodeId, claim)
  return claim
}

/**
 * Persist the ownership a genuine fresh spawn established. Best-effort: a failed write keeps this
 * run working (the in-memory owner is already recorded) and leaves the next warm attach unproven.
 * `binding` undefined means the backend could not be bound (the generation read failed): then the
 * older record is REMOVED instead, because it describes a session that this spawn replaced.
 */
export function persistPaneOwner(
  nodeId: string,
  ownerProjectId: string | undefined,
  binding: string | undefined,
  secret: Buffer | null,
  claim?: symbol
): Promise<boolean> {
  if (!isSafeNodeId(nodeId)) return Promise.resolve(false)
  return inOrder(nodeId, async () => {
    if (claim && claims.get(nodeId) !== claim) return false
    if (!secret || !ownerProjectId || !isSafeNodeId(ownerProjectId) || !binding) {
      await removeAtomic(ownerFile(nodeId))
      return false
    }
    const body: StoredPaneOwner = {
      version: RECORD_VERSION,
      nodeId,
      projectId: ownerProjectId,
      binding,
      mac: ownerProof(secret, nodeId, ownerProjectId, binding)
    }
    try {
      await fs.mkdir(ownerDir(), { recursive: true, mode: 0o700 })
      await writeFileAtomic(ownerFile(nodeId), `${JSON.stringify(body)}\n`, { mode: 0o600 })
      return true
    } catch {
      // A record we could not replace must not keep vouching for the session this spawn replaced.
      await removeAtomic(ownerFile(nodeId))
      return false
    }
  })
}

/**
 * Restore a warm pane's owner, only from this installation's signed record. Node, project and
 * binding must ALL match what the caller holds now; none of them is enough by itself. Never
 * overwrites an owner this run already proved (a fresh spawn outranks a record).
 */
export function restorePaneOwner(
  nodeId: string,
  ownerProjectId: string | undefined,
  binding: string | undefined,
  secret: Buffer | null
): Promise<boolean> {
  if (
    !secret ||
    !isSafeNodeId(nodeId) ||
    !ownerProjectId ||
    !isSafeNodeId(ownerProjectId) ||
    !binding
  )
    return Promise.resolve(false)
  return inOrder(nodeId, async () => {
    try {
      const handle = await fs.open(ownerFile(nodeId), 'r')
      let raw: string
      try {
        // One descriptor for the size check and the read: a path looked at twice can be swapped.
        if ((await handle.stat()).size > RECORD_MAX_BYTES) return false
        raw = await handle.readFile('utf8')
      } finally {
        await handle.close()
      }
      const stored = JSON.parse(raw) as StoredPaneOwner
      if (
        stored?.version !== RECORD_VERSION ||
        stored.nodeId !== nodeId ||
        stored.projectId !== ownerProjectId ||
        stored.binding !== binding ||
        typeof stored.mac !== 'string' ||
        !proofMatches(secret, stored)
      )
        return false
      if (owners.has(nodeId)) return owners.get(nodeId) === ownerProjectId
      owners.set(nodeId, ownerProjectId)
      return true
    } catch {
      return false
    }
  })
}

/** The project that provably spawned this node's pane, or `undefined` when unproven (never spawned
 *  here and no valid restart record). Undefined MUST fail closed at every gate: an unprovable owner
 *  is not an absent restriction. */
export function paneOwnerProject(nodeId: string): string | undefined {
  return owners.get(nodeId)
}

/** Drop a node's ownership — its session is ending (delete or recycle). A later genuine respawn
 *  re-records; until then the id is unproven again, which fails closed. */
export function forgetPaneOwner(nodeId: string): void {
  owners.delete(nodeId)
}

/**
 * Remove the restart record: the pane is being deleted or recycled, or its node left every canvas
 * (`node-token-service.ts`, `sweepDepartedNodes`). Also voids a write still deferred for it.
 * Never touches the in-memory owner: a node that left a canvas may still be a live pane this run.
 */
export function forgetPersistedPaneOwner(nodeId: string): Promise<void> {
  if (!isSafeNodeId(nodeId)) return Promise.resolve()
  claims.delete(nodeId)
  return inOrder(nodeId, async () => {
    // A record that cannot be removed still fails closed wherever its binding has moved on.
    await removeAtomic(ownerFile(nodeId))
  })
}

/** Resolves once every queued record write, read and removal has finished. For tests, and for a
 *  caller that must read the directory after a burst. */
export async function paneOwnershipSettled(): Promise<void> {
  while (chains.size > 0) await Promise.allSettled([...chains.values()])
}

/** Test seam only: wipe the ledger between cases. Never called in production. */
export function resetPaneOwnershipForTests(): void {
  owners.clear()
  claims.clear()
}
