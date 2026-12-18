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
//   - A session that has sent any hook is done with: it is past its dialog.
//   - The pane text never leaves this module: the event carries no message, and the notice quotes
//     nothing from the pane (the station-notice rule).
//   - Bounded: one read per session per sweep, at most `DIALOG_WATCH_MAX_READS` per sweep, and a
//     session is watched for `DIALOG_WATCH_WINDOW_MS` after it started, then left alone. A launch
//     delivered later than that (a node held on `--after` for hours) is not watched.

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
  /** The pane, classified by the agent's own screen reader (`PtyManager.readChatScreen`). */
  readScreen(nodeId: string, agentId: string): Promise<ClaudeScreen>
  /** The shell's hook-event path: mirror, broadcast, station notices, delivery queue. */
  emit(ev: NormalizedAgentEvent): void
  /** The station-notice monitor's input. */
  reportAtDialog(nodeId: string, atDialog: boolean): void
}

interface Watched {
  /** When the at-dialog event was published, while it stands. */
  reportedAt?: number
  /** Reads since the report that showed no input box (a CLI that refused, or one still starting). */
  noPrompt?: number
  reading?: boolean
}

export class DialogWatch {
  private readonly watched = new Map<string, Watched>()
  private timer: ReturnType<typeof setInterval> | null = null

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

  /** One pass. Resolves when every read it started has settled (tests await it). */
  async sweep(): Promise<void> {
    const now = this.deps.now()
    const live = new Set<string>()
    const reads: Promise<void>[] = []
    for (const s of this.deps.sessions()) {
      live.add(s.nodeId)
      const w = this.watched.get(s.nodeId) ?? {}
      this.watched.set(s.nodeId, w)
      const last = this.deps.lastEventAt(s.nodeId)
      // Heard from: any state commit after the session started that is not our own report.
      const heard = last !== undefined && last >= s.since && (w.reportedAt === undefined || last > w.reportedAt)
      if (heard) {
        if (w.reportedAt !== undefined) this.withdraw(s.nodeId, w)
        continue
      }
      if (w.reading || reads.length >= DIALOG_WATCH_MAX_READS) continue
      if (now - s.since < DIALOG_WATCH_AFTER_MS || now - s.since > DIALOG_WATCH_WINDOW_MS) continue
      if (!readsScreenDialogs(capabilityAgentId(s.agentId as AgentId))) continue
      reads.push(this.read(s, w))
    }
    for (const id of [...this.watched.keys()]) if (!live.has(id)) this.watched.delete(id)
    await Promise.all(reads)
  }

  private async read(s: DialogWatchSession, w: Watched): Promise<void> {
    w.reading = true
    try {
      const screen = await this.deps.readScreen(s.nodeId, s.agentId).catch((): ClaudeScreen => ({ kind: 'unknown' }))
      if (screen.kind === 'dialog') {
        w.noPrompt = 0
        if (w.reportedAt !== undefined) return
        this.deps.emit({ nodeId: s.nodeId, agentId: s.agentId, kind: 'state', state: 'waiting', atDialog: true })
        // Stamped AFTER the emit: the mirror's commit of our own event must not read as a hook.
        w.reportedAt = this.deps.now()
        this.deps.reportAtDialog(s.nodeId, true)
      } else if (screen.kind === 'prompt' && w.reportedAt !== undefined) {
        // Answered in the pane and past it: the CLI's own SessionStart follows and moves the node on.
        this.withdraw(s.nodeId, w)
      } else if (screen.kind === 'no-prompt' && w.reportedAt !== undefined) {
        // No input box on two reads in a row: the dialog was refused (`No, exit`) and the CLI left.
        // Nothing will ever say so, so the NEEDS YOU this watch raised is ended as the exit it is.
        // One read is not enough: a CLI that was just trusted draws no box for a moment either.
        w.noPrompt = (w.noPrompt ?? 0) + 1
        if (w.noPrompt >= 2) {
          this.withdraw(s.nodeId, w)
          this.deps.emit({ nodeId: s.nodeId, agentId: s.agentId, kind: 'session', sessionPhase: 'end' })
        }
      }
    } finally {
      w.reading = false
    }
  }

  private withdraw(nodeId: string, w: Watched): void {
    w.reportedAt = undefined
    w.noPrompt = 0
    this.deps.reportAtDialog(nodeId, false)
  }
}
