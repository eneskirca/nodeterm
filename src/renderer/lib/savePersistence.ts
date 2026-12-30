import { stripIpcPrefix } from './hostedTeam'

/** Pure rules for the renderer's whole-workspace autosave: when the debounce may be armed, how
 *  long it waits, and what the user is told when a save does not land.
 *
 *  Shaped after `pendingLaunch`'s launch-delivery states for the same reason they exist there: a
 *  persistence path whose only failure report is a swallowed promise is one the user cannot act
 *  on, and cannot even know about.
 *
 *  The bug this closes (field report, Server Edition, 2026-09-02): the canvas stopped being
 *  written to disk for two and a half hours while eight session cards were opened and several
 *  closed, and nothing anywhere said so. `void api.workspace.save(...)` threw its rejection away,
 *  and — worse — the debounce that would have retried was armed by an effect whose only deps are
 *  `dirty`, the conflict bar, a stable callback and a tick. A save that rejects leaves `dirty`
 *  TRUE, so every later edit's `setDirty(true)` is a no-op, no dep changes, the effect never
 *  re-runs, and the 800 ms timer is never scheduled again. One refused save ended persistence for
 *  the life of the tab. Nothing retried it and nothing reported it.
 */

/** The ordinary debounce: how long canvas edits settle before the whole workspace is written. */
export const SAVE_DEBOUNCE_MS = 800

/**
 * Backoff between retries of a REFUSED save, indexed by the number of attempts already made.
 * `null` = the schedule is exhausted; nothing will retry on its own.
 *
 * Bounded on purpose. A workspace save is a whole-canvas, last-writer-wins write, so a retry loop
 * with no end is not a safety net — it is an unattended writer hammering a destination we already
 * know refuses it. Roughly 46 s across five attempts covers a server restart or a browser tab
 * that lost its socket and reconnected; past that the honest move is to say so and hand the user
 * a button.
 */
const SAVE_RETRY_SCHEDULE_MS = [500, 1500, 4000, 10_000, 30_000] as const

/** Total attempts a refused save gets before it is reported as failed. */
export const SAVE_RETRY_ATTEMPTS = SAVE_RETRY_SCHEDULE_MS.length

export function saveRetryDelay(attemptsMade: number): number | null {
  return SAVE_RETRY_SCHEDULE_MS[attemptsMade - 1] ?? null
}

/**
 * What the save loop has to say about a canvas that is NOT on disk. `undefined` is the ordinary
 * state — either everything is saved, or a save is simply pending behind the debounce.
 */
export type SaveDelivery =
  /** The last save was refused; another attempt is scheduled. */
  | { kind: 'retrying'; attempts: number; at: number }
  /** The retry schedule is exhausted. Nothing will try again without the user. */
  | { kind: 'failed'; attempts: number; at: number }

/** Fold one refusal into the delivery state. Crossing the end of the schedule is what turns a
 *  retry into a failure — the two are one counter, so the banner and the timer cannot disagree
 *  about whether anything is still coming. */
export function nextSaveDelivery(prev: SaveDelivery | undefined, at: number): SaveDelivery {
  const attempts = (prev?.attempts ?? 0) + 1
  return { kind: saveRetryDelay(attempts) === null ? 'failed' : 'retrying', attempts, at }
}

/**
 * How long the autosave effect should wait before firing, or `null` for "do not arm".
 *
 * `null` has exactly two meanings and both are deliberate: there is nothing to save, or the user
 * has to decide something first. It is never "a save failed", because that is the state that used
 * to stop the timer forever by accident — a refused save arms the NEXT attempt at its backoff
 * delay, and only an exhausted schedule stops the loop.
 *
 * `conflictOpen` keeps its original meaning: the conflict bar only ever appears while dirty, so
 * without this gate the timer would fire and silently "keep mine", overwriting the external disk
 * version before the user could choose.
 */
export function autosaveDelay(
  dirty: boolean,
  conflictOpen: boolean,
  delivery: SaveDelivery | undefined
): number | null {
  if (!dirty || conflictOpen) return null
  if (!delivery) return SAVE_DEBOUNCE_MS
  return saveRetryDelay(delivery.attempts)
}

/**
 * Whether main's quit / restart-to-update flush request (`workspace.onFlushRequest`) should write
 * now. Same conflict rule as `autosaveDelay`: with the conflict bar up the user owes a decision,
 * and a flush on the way out must not silently "keep mine" over the external version.
 */
export function shouldFlushOnQuit(dirty: boolean, conflictOpen: boolean): boolean {
  return dirty && !conflictOpen
}

/**
 * The sentence the save-failure strip shows, or `null` while there is nothing to report.
 *
 * Says what was observed and never a cause that was not measured: from the renderer a refused
 * save, a dropped socket and a server that threw all look identical, so the text names the
 * CONSEQUENCE (the canvas is not on disk) and what still holds (the terminals are untouched —
 * a card is not its tmux session). That distinction is the difference between "I lost my work"
 * and "I lost the map of my work", and only the second one is true here.
 */
export function saveFailureMessage(delivery: SaveDelivery | undefined): string | null {
  if (!delivery) return null
  const tries = `${delivery.attempts} attempt${delivery.attempts === 1 ? '' : 's'}`
  if (delivery.kind === 'retrying')
    return (
      `Canvas changes are not being saved — ${tries} refused so far. Retrying. ` +
      'Your terminals keep running either way.'
    )
  return (
    `Canvas changes are NOT being saved — ${tries} refused and nothing will retry on its own. ` +
    'Cards opened since then will be gone on reload; your terminals keep running either way.'
  )
}

/**
 * Whether a whole-workspace save may be SENT at all: only once this renderer has hydrated its
 * projects from the boot load. Before that the store is empty, and every save is the whole
 * workspace — so a debounce or a `writeDisk()` that fired while a reloaded tab's load was still in
 * flight (or after it failed) sent `projects: []`, which the core used to read as "delete every
 * project" (issue #1468 follow-up: several Server Edition tabs emptied the index five times in two
 * days). The core now refuses to drop a project its client never loaded; this keeps the renderer
 * from asking in the first place. Nothing is lost by waiting: an edit cannot predate the canvas.
 */
export function canSendWorkspaceSave(hydrated: boolean): boolean {
  return hydrated
}

/** Retry delay for a boot `workspace.load()` that rejected, by attempts already made: 1 s doubling
 *  to a 10 s cap, without end. Unlike a save a load writes nothing, and a tab with no projects is
 *  useless, so it keeps asking until it gets an answer. */
export function workspaceLoadRetryDelay(attemptsMade: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attemptsMade - 1), 10_000)
}

export const WORKSPACE_LOAD_RETRY_TEXT = 'Could not load your projects — retrying…'

/** How much of the core's reason the notice shows: a path and an errno fit, a stack does not. */
const LOAD_FAILURE_REASON_MAX = 300

/**
 * The sticky notice for a boot `workspace.load()` that rejected: the retry line, what it means for
 * this window, and the reason the core gave. The reason is the point. The usual cause is one that
 * never heals by itself (an index this user may not read, a path that is a directory), and
 * "retrying…" alone reads the same on the first second and the third day, with nothing to act on.
 * It names the file, which is the owner's own: only the app's own window and a signed-in browser
 * tab run this load. Meanwhile the window holds an empty store and every save is refused
 * (`canSendWorkspaceSave`), so whatever is built in it is replaced when the load answers.
 */
export function workspaceLoadRetryNotice(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const reason = stripIpcPrefix(raw).replace(/\s+/g, ' ').trim()
  const shown = reason.length > LOAD_FAILURE_REASON_MAX ? `${reason.slice(0, LOAD_FAILURE_REASON_MAX)}…` : reason
  const text = `${WORKSPACE_LOAD_RETRY_TEXT} Nothing you do in this window is saved until they load.`
  return shown ? `${text} (${shown})` : text
}

/** Whether a notice's text is the load-failure notice, whatever reason it carries. */
export function isWorkspaceLoadRetryNotice(text: string | undefined): boolean {
  return text?.startsWith(WORKSPACE_LOAD_RETRY_TEXT) === true
}
