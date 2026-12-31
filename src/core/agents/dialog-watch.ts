// THE DIALOG WATCH — a node whose CLI stands at its own dialog before its first turn.
//
// WHY. Claude Code asks whether a folder is trusted before it does anything else, and it runs no
// hooks in a folder it does not trust. So a node opened in such a folder (a git worktree is the
// common case: Claude stops its search for a trusted parent at the git root, and a worktree is its
// own root) posts nothing at all. The status mirror never hears from it, `list` said AGENT STATUS
// UNCONFIRMED, and no station notice could fire — every trigger reads hook facts. Measured in the
// field: half an hour at the dialog, with `No, exit` selected, and nobody told.
//
// WHAT IT DOES. Every `DIALOG_WATCH_SWEEP_MS` it looks at the agent sessions this process started
// that have sent no hook since, are older than `DIALOG_WATCH_AFTER_MS`, and whose CLI has a measured
// screen reader (`readsScreenDialogs`: claude only — any other layout would read as a dialog
// forever). It reads the pane. A recognized dialog is published through the shell's hook-event path
// as `waiting` + `atDialog` (UNVERIFIED: a screen read is not a hook POST), so the node shows NEEDS
// YOU on the canvas, the board, the notch and the phone, `list` names it, and the opener gets a
// station notice (`at-dialog`).
//
// RULES (each a refusal):
//   - Only a recognized DIALOG raises anything. A shell (a launch still queued), an input box, an
//     empty or unreadable capture: nothing.
//   - A session that has sent any hook is done with: it is past its dialog. So is one the status
//     mirror already knows an agent session for (`sessionKnown`): after an app restart every restored
//     session is "started" again by this process and may sit at a dialog that DID fire its hook in
//     the earlier run (a question picker), which is neither news nor "before its first turn".
//   - A session read at its input box is done with too (`settled`): the CLI is up, and a startup
//     dialog cannot come after that. Without this every idle session with no fresh hook was read
//     again on every sweep for the whole window.
//   - The pane text never leaves this module: the event carries no message, and the notice quotes
//     nothing from the pane (the station-notice rule).
//   - Bounded: one read per session per sweep, at most `DIALOG_WATCH_MAX_READS` per sweep, and a
//     session is watched for `DIALOG_WATCH_WINDOW_MS` after it started, then left alone. A launch
//     delivered later than that (a node held on `--after` for hours) is not watched.
//   - Fair and gentle: the sessions read LEAST RECENTLY go first, so more waiting sessions than one
//     sweep reads cannot keep a new node from ever being looked at; reads run ONE AT A TIME and a
//     sweep still running is not started again. A read of an SSH project's node is an ssh exec over
//     that project's one connection, which the host caps (`MaxSessions`); a dozen at once, every
//     15 s, is the burst core/remote-ssh/ssh-child-gate.ts exists to prevent.
//   - A pane that cannot be read `DIALOG_WATCH_MAX_UNREADABLE` times in a row is left alone.

import { capabilityAgentId, readsScreenDialogs, type AgentId } from '../../shared/agents/config'
import type { NormalizedAgentEvent } from '../../shared/agents/normalize'
import type { ClaudeScreen } from '../../shared/agents/claude-screen'

/** A CLI gets this long to post its first hook before its pane is read. */
export const DIALOG_WATCH_AFTER_MS = 30_000
/** How often the watch looks. With the threshold above, the opener hears within about a minute. */
export const DIALOG_WATCH_SWEEP_MS = 15_000
/** A session is watched this long after it started, then never again. */
export const DIALOG_WATCH_WINDOW_MS = 30 * 60_000
/** Pane reads per sweep, at most. */
export const DIALOG_WATCH_MAX_READS = 12
/** Reads in a row that returned nothing readable before a session is left alone. */
export const DIALOG_WATCH_MAX_UNREADABLE = 8

export interface DialogWatchSession {
  nodeId: string
  agentId: string
  /** When this process started (or first attached to) the session. */
  since: number
}

export interface DialogWatchDeps {
  now(): number
  /** The agent sessions this process created (`PtyManager.agentSessions`). */
  sessions(): readonly DialogWatchSession[]
  /** The time of the node's last state commit in the status mirror, or undefined. */
  lastEventAt(nodeId: string): number | undefined
  /** Does the status mirror know an agent session for this node (this run, or restored from the
   *  last)? Such a CLI has posted hooks before, so it is past any first-run dialog. */
  sessionKnown?(nodeId: string): boolean
  /** The pane, classified by the agent's own screen reader (`PtyManager.readChatScreen`). */
  readScreen(nodeId: string, agentId: string): Promise<ClaudeScreen>
  /** The shell's hook-event path: mirror, broadcast, station notices, delivery queue. */
  emit(ev: NormalizedAgentEvent): void
  /** The station-notice monitor's input. */
  reportAtDialog(nodeId: string, atDialog: boolean): void
}

interface Watched {
  /** The session this entry describes (`DialogWatchSession.since`): a node restarted in place is a
   *  new session and starts over. */
  since: number
  /** When the at-dialog event was published, while it stands. */
  reportedAt?: number
  /** Reads since the report that showed no input box (a CLI that refused, or one still starting). */
  noPrompt?: number
  /** Reads in a row that returned nothing readable. */
  unreadable?: number
  /** When this session's pane was last read (the fair order). */
  lastReadAt?: number
  /** Nothing more to learn: seen at its input box, answered, or unreadable too often. */
  settled?: boolean
}

export class DialogWatch {
  private readonly watched = new Map<string, Watched>()
  private timer: ReturnType<typeof setInterval> | null = null
  private sweeping = false

  constructor(private readonly deps: DialogWatchDeps) {}

  start(intervalMs: number = DIALOG_WATCH_SWEEP_MS): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.sweep(), intervalMs)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** One pass. Resolves when every read it started has settled (tests await it). A pass that finds
   *  the previous one still reading does nothing. */
  async sweep(): Promise<void> {
    if (this.sweeping) return
    this.sweeping = true
    try {
      const now = this.deps.now()
      const live = new Set<string>()
      const due: { s: DialogWatchSession; w: Watched }[] = []
      for (const s of this.deps.sessions()) {
        live.add(s.nodeId)
        let w = this.watched.get(s.nodeId)
        if (!w || w.since !== s.since) {
          w = { since: s.since }
          this.watched.set(s.nodeId, w)
        }
        const last = this.deps.lastEventAt(s.nodeId)
        // Heard from: any state commit after the session started that is not our own report.
        const heard = last !== undefined && last >= s.since && (w.reportedAt === undefined || last > w.reportedAt)
        if (heard) {
          if (w.reportedAt !== undefined) this.withdraw(s.nodeId, w)
          w.settled = true
          continue
        }
        if (w.settled) continue
        // Known to the mirror with nothing of ours standing: a restored session, not a first run.
        if (w.reportedAt === undefined && this.deps.sessionKnown?.(s.nodeId) === true) {
          w.settled = true
          continue
        }
        if (now - s.since < DIALOG_WATCH_AFTER_MS || now - s.since > DIALOG_WATCH_WINDOW_MS) continue
        if (!readsScreenDialogs(capabilityAgentId(s.agentId as AgentId))) continue
        due.push({ s, w })
      }
      for (const id of [...this.watched.keys()]) if (!live.has(id)) this.watched.delete(id)
      // Least recently read first (never read = first); the sort is stable, so ties keep their order.
      due.sort((a, b) => (a.w.lastReadAt ?? 0) - (b.w.lastReadAt ?? 0))
      for (const { s, w } of due.slice(0, DIALOG_WATCH_MAX_READS)) await this.read(s, w)
    } finally {
      this.sweeping = false
    }
  }

  private async read(s: DialogWatchSession, w: Watched): Promise<void> {
    w.lastReadAt = this.deps.now()
    const screen = await this.deps.readScreen(s.nodeId, s.agentId).catch((): ClaudeScreen => ({ kind: 'unknown' }))
    // The session ended, or was replaced, while its pane was being read: this entry is not it.
    if (this.watched.get(s.nodeId) !== w) return
    w.unreadable = screen.kind === 'unknown' ? (w.unreadable ?? 0) + 1 : 0
    if (screen.kind === 'dialog') {
      w.noPrompt = 0
      if (w.reportedAt !== undefined) return
      this.deps.emit({ nodeId: s.nodeId, agentId: s.agentId, kind: 'state', state: 'waiting', atDialog: true })
      // Stamped AFTER the emit: the mirror's commit of our own event must not read as a hook.
      w.reportedAt = this.deps.now()
      this.deps.reportAtDialog(s.nodeId, true)
    } else if (screen.kind === 'prompt') {
      // The CLI is at its input box: past any startup dialog, so there is nothing left to watch.
      if (w.reportedAt !== undefined) {
        // Answered in the pane, and no hook has said so yet. Normally the CLI's own SessionStart
        // arrives first and the sweep withdraws on it; when it does not (hooks that never reach
        // this process), nothing else would ever end the NEEDS YOU this watch raised. End it as
        // what the screen shows, a started session: unverified, like the report it takes back.
        this.withdraw(s.nodeId, w)
        this.deps.emit({ nodeId: s.nodeId, agentId: s.agentId, kind: 'session', sessionPhase: 'start' })
      }
      w.settled = true
    } else if (screen.kind === 'no-prompt' && w.reportedAt !== undefined) {
      // No input box on two reads in a row: the dialog was refused (`No, exit`) and the CLI left.
      // Nothing will ever say so, so the NEEDS YOU this watch raised is ended as the exit it is.
      // One read is not enough: a CLI that was just trusted draws no box for a moment either.
      w.noPrompt = (w.noPrompt ?? 0) + 1
      if (w.noPrompt >= 2) {
        this.withdraw(s.nodeId, w)
        this.deps.emit({ nodeId: s.nodeId, agentId: s.agentId, kind: 'session', sessionPhase: 'end' })
        w.settled = true
      }
    } else if (screen.kind === 'unknown' && w.reportedAt === undefined && (w.unreadable ?? 0) >= DIALOG_WATCH_MAX_UNREADABLE) {
      w.settled = true
    }
  }

  private withdraw(nodeId: string, w: Watched): void {
    w.reportedAt = undefined
    w.noPrompt = 0
    this.deps.reportAtDialog(nodeId, false)
  }
}
