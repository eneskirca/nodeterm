/**
 * Which idle agent sessions may be HIBERNATED — the pure decision half of "Eco" mode
 * (`settings.agentHibernationEnabled`). Hibernating means the agent CLI is asked to `/exit` and
 * the conversation is resumed (`--resume`) the next time the user looks at the node: the tmux
 * session, its pane and its scrollback are untouched; what is reclaimed is the CLI process's RAM.
 * The wiring that acts on this plan lives elsewhere — this module only decides.
 *
 * WHY EACH EXCLUSION EXISTS (each one is a way to lose the user's work or their attention):
 *
 *  - **Only `done`, never `waiting`** (nor `blocked`, nor an unknown state). `waiting`/`blocked`
 *    mean the CLI is holding a question or a permission request open for the user. Exiting there
 *    would SILENTLY SWALLOW A NEEDS-YOU QUESTION — the badge is exactly the thing the user is
 *    being asked to come back for, and the exit line typed into a permission prompt would ANSWER
 *    it rather than quit. `working` is refused for the obvious reason (a turn in flight), and an
 *    unknown state is not evidence of idleness.
 *  - **Never a `recurring` node** (`/loop`, `/schedule`, `/cron`, any kind). `/exit` kills the CLI
 *    PROCESS, and a loop's `ScheduleWakeup` / an in-session cron wakeup dies with it — the job
 *    would simply never fire again. Between iterations such a node looks EXACTLY like the target
 *    profile (`done`, offscreen, long idle), so this guard is the only thing standing between Eco
 *    mode and a silently cancelled recurring job.
 *  - **Never a node with live subagents.** Claude launches subagents async: the completion of an
 *    async-launched subagent is queued into the PARENT's transcript, and a dead parent CLI never
 *    reads it. Hibernating the parent orphans every subagent still running under it.
 *  - **Never a node with a live BACKGROUND TASK.** A Claude `Bash` launched with
 *    `run_in_background` runs inside the CLI process, so `/exit` kills it silently — no output, no
 *    error, no record. And no hook fires while it runs, so a node whose only activity is a long
 *    background job looks EXACTLY like the target profile (`done`, offscreen, idle for hours): the
 *    stamp the launch left behind (`agentStatus.backgroundTaskAt`, cleared at the next turn start)
 *    is the only signal there is. Claude's `Stop` also stamps it while its `background_tasks`
 *    inventory lists running work — which is what covers a background SUBAGENT that is only paused
 *    (its native SubagentStop marked its card done; core/claude-subagent-lifecycle.ts).
 *  - **Unknown idle is NOT idle.** A candidate with no `lastEventAt` (no hook event has ever been
 *    seen for it in this run) is never eligible — the same rule as pendingLaunch's "an unknown
 *    dependency state is not satisfied". Guessing here costs the user a live session.
 *  - **A restored clock is not an idle proof.** `agentStatus.lastSeen` (the last hook event before
 *    an app restart) is persisted so the sidebar can order and age rows; it deliberately never
 *    reaches `lastEventAt` or this plan, so Eco stays inert for a session with no hook event in
 *    the current run. Two reasons, either sufficient: (1) the hook server was down with the app,
 *    so a turn that started or ended in between left no trace and the restored `done` may describe
 *    a pane that has been working for an hour; (2) even a PROVEN-idle prompt after boot is not
 *    enough, because the two other guards this plan needs — `backgroundTaskAt` (a background shell
 *    inside the CLI) and the subagent cards (async children still running) — are transient and
 *    cannot be rebuilt after a restart, and `/exit` kills both silently. A session becomes a
 *    candidate again with its next live `done`, from which the idle window is counted.
 *  - **Never a pane the agent does not OWN.** Eco's contract is "quit the CLI in this pane and
 *    resume it in this pane", and `#{pane_current_command}` cannot tell whether that is what the
 *    pane holds: an npm-installed CLI reports as `node`, and a CLI reached over an interactive
 *    `ssh` reports as `ssh` while running on another machine entirely. The exit therefore asks the
 *    kernel who owns the pane's foreground group (`decideHibernateExit`), and a node it refused is
 *    kept out of subsequent plans by this flag. Issue #823: without the ownership question, a node
 *    whose ssh had since died was exited — `/exit` typed into the local login shell — recorded as
 *    SLEEPING, and its wake typed `claude --resume <remote id>` into that same local shell.
 *  - **Never a RELAY session, and an SSH session only over a live connection.** A relay or
 *    remote-server tab's CLI runs on the paired machine, which owns its lifecycle. An SSH-project
 *    terminal is eligible only while its ControlMaster is `connected` AND its hook tunnel is
 *    verified (`sshReadyForEco`): without the master the exit cannot reach the pane, and without
 *    the tunnel `done` and `lastEventAt` are memories of hooks that may have stopped arriving, so a
 *    session that has been working since would look idle. For the same reason the idle evidence
 *    itself must postdate the connection's last return to ready (`remoteReadySince`, reset on
 *    every reconnect and every lost→verified tunnel transition): a `done` recorded before a blind
 *    window says nothing about what the pane did during it. Both are excluded at PLAN time, not
 *    only when the exit is attempted: the plan is a deterministic sort-and-slice, so two remote
 *    nodes that will refuse at the head of the oldest-idle order would occupy both batch slots on
 *    every pass and nothing else would ever hibernate.
 *  - **Never an SSH session somebody else is attached to** (`remoteSessionWatchedElsewhere`,
 *    asked at the exit). A phone attached to the host's tmux over its own SSH connection is a
 *    viewer `isNodeWatched` cannot see; the remote ownership read carries the session's client
 *    count, and anything beyond this desktop's own painter, or a count that cannot be read,
 *    refuses the exit.
 *  - **Never a node whose last exit was refused, for a while** (`coolingDown`). Some refusals are
 *    not remembered anywhere else (`unreadable`, `exit-timeout`, a throw) and can repeat on every
 *    attempt — over SSH a pane-owner read can fail each time. Without a cooldown such nodes would
 *    sit at the head of the order and take both batch slots on every pass.
 *  - **`restartEligibility` is the shared gate.** Hibernation is exit + resume, so a node this
 *    module picks must be one the restart machinery could actually bring back: a CLI we cannot
 *    quit or resume, or a session with no provider session id, has nothing to resume INTO.
 *
 * The batch cap keeps a sweep from stopping a canvas full of agents at once (each exit + resume
 * is real work in a real pane): the oldest-idle nodes go first, at most `HIBERNATE_BATCH_MAX` per
 * pass, so a long-idle backlog drains over several sweeps instead of in one storm.
 */
import type { SshProjectStatus } from '@shared/types'
import { restartEligibility } from './agent-restart'

/** How many sessions one hibernation pass may take. */
export const HIBERNATE_BATCH_MAX = 2

/** How often the canvas re-asks. Coarse on purpose: the shortest window the setting offers is
 *  measured in minutes, so a faster sweep would only pay for a plan that cannot have changed. */
export const HIBERNATE_SWEEP_MS = 60_000

/** How long a node whose exit was refused stays out of the plan (`coolingDown`): ten sweeps. */
export const HIBERNATE_REFUSAL_COOLDOWN_MS = 10 * HIBERNATE_SWEEP_MS

export interface HibernationCandidate {
  id: string
  agentId?: string
  state?: string
  sessionId?: string
  /** The node has a live terminal/PTY wired up (an unwired node has nothing to exit). */
  wired: boolean
  /** The node is out of view. */
  offscreen: boolean
  /** Already hibernated — nothing left to reclaim. */
  hibernated: boolean
  /**
   * The session runs on ANOTHER MACHINE (an SSH project's terminal, or a relay/remote-server tab).
   * Eligible only when it is not `relay` and `remoteReady` holds — see `remoteHibernationAllowed`.
   *
   * Decided HERE and not only at the moment of the exit, because this plan is a deterministic
   * sort-and-slice: two remote nodes sitting at the head of the oldest-idle order would fill both
   * batch slots on every pass, refuse at fire time, and nothing behind them would ever be
   * hibernated — a feature that silently does nothing, which is the hardest kind of failure to
   * notice. The fire-time check asks the same question again (a connection can drop, a project can
   * BECOME an SSH project).
   */
  remote: boolean
  /**
   * The session's core is a relay or remote-server tab's peer. Never eligible: the paired machine
   * owns that CLI's lifecycle, and the exit and its much later resume would race the relay link.
   */
  relay: boolean
  /**
   * For an SSH-project terminal: its ControlMaster is `connected` and its hook tunnel is verified
   * (`sshReadyForEco`). Meaningless for a local node.
   */
  remoteReady: boolean
  /**
   * For an SSH-project terminal: when its connection last BECAME ready (master `connected`, or the
   * hook tunnel verified again after a loss). `lastEventAt` older than this is idle evidence from
   * before a window in which hooks may not have arrived, so it does not count. Absent = unknown.
   */
  remoteReadySince?: number
  /** The last exit attempt for this node was refused recently (`HIBERNATE_REFUSAL_COOLDOWN_MS`). */
  coolingDown: boolean
  /** Any `/loop`, `/schedule` or `/cron` indicator on this node (from `agentStatus.loop`). */
  recurring: boolean
  /** Any non-done subagent card whose parent is this node (from `state/agentNodes.ts`). */
  liveSubagents: boolean
  /** A background shell task is running inside this node's CLI (from `agentStatus.backgroundTaskAt`
   *  — set on the launch hook, cleared at the next turn start). Required, like `remote`: typecheck
   *  is what forces every call site to answer, and an omitted field would read as "no task". */
  liveBackgroundTask: boolean
  /** When this node's last hook event landed. Absent = never seen ⇒ never eligible. */
  lastEventAt?: number
  /**
   * Already `paused` (agentStatus.paused). Excluded for the same reason `hibernated` is: nothing
   * left to reclaim — but ALSO because a deep "pause & end session" node has `hibernated` UNSET
   * (its tmux session was recycled, not merely exited), so `!c.hibernated` alone would still admit
   * it. Without this field, an offscreen deep-paused node whose SessionEnd hook POST was dropped
   * (a server hiccup, a downed tunnel) could sit at `state: 'done'` with a stale `lastEventAt`,
   * pass every other filter, and have Eco's sweep KILL_LINE + `/exit` typed into its already-bare
   * shell — the exact class of mistake `alreadyExited` (the manual pause closure's own skip) exists
   * to prevent, reachable here through the automatic sweep instead.
   */
  paused: boolean
  /**
   * The last exit attempt proved there is no agent in this node's pane, so nothing was quit
   * (`agentStatus.paneUnverified`; the verdict itself is `decideHibernateExit`).
   *
   * Excluded HERE, at plan time, for exactly the reason `remote` is — and this one is worse. A node
   * in this state is `done`, offscreen and idle, and NOTHING about it will change on its own: it
   * sorts to the head of the oldest-idle order and stays there. Left in the plan it would take a
   * batch slot on every sweep for the rest of the run, refuse at fire time, and starve every
   * eligible node behind it. Two such nodes would switch Eco off entirely, silently.
   *
   * Transient, and withdrawn by any live hook event — a CLI that fires a hook is a CLI in the pane.
   */
  paneUnverified: boolean
}

export interface HibernationConfig {
  enabled: boolean
  idleMinutes: number
}

/**
 * "Pause session" (see agentStatus.paused) is a persisted flag with exactly one job: stop a node
 * from coming back on its own. These two pure predicates are the whole of that job — extracted so
 * the promise stays pinned by a unit test instead of only by reading the inline condition at each
 * of the several call sites that must honor it (a cold restart, a mount-time reveal, a visibility
 * edge, and a kanban card modal open all ask one of these two questions before acting).
 */

/**
 * Should a `fresh` cold restore (reboot, first open, a reaped server — see TerminalNode's cold-
 * restore comment) auto-relaunch the agent CLI? The one thing `paused` exists to prevent is
 * exactly this: an ordinary cold restore always resumes, and `paused` is the deliberate exception
 * that survives it. Every OTHER fact that gates the relaunch (is this `fresh`, is there an agent,
 * can it be resumed) is unrelated to pausing and stays inline at the call site.
 */
export function shouldColdResume(paused: boolean | undefined): boolean {
  return !paused
}

/**
 * Should an AUTOMATIC wake trigger fire — the mount-time reveal, the offscreen→visible
 * IntersectionObserver edge, or opening a kanban card modal? Only for a node that is ordinarily
 * hibernated (Eco) and NOT paused: a paused node (whichever depth paused it — a warm hibernated
 * pane, or a freshly recycled shell after "pause & end session") must wait for an EXPLICIT Resume
 * on every reveal, not just the first one, or "only Resume brings it back" would be false the
 * moment the user looks at the node. The explicit paths (the SLEEPING/PAUSED chip's own click, the
 * node-menu Resume action) are NOT gated on this — they call the wake trigger directly.
 */
export function shouldAutoWake(
  hibernated: boolean | undefined,
  paused: boolean | undefined
): boolean {
  return !!hibernated && !paused
}

/** What the renderer knows about one SSH connection scope (`useSshConn`). */
export interface SshEcoFacts {
  /** The ControlMaster's last status event. Absent = never reported. */
  status?: SshProjectStatus
  /** Set when the connect verified the reverse hook tunnel end to end. */
  hookEndpointPath?: string
  /** The watchdog's liveness probe reported the tunnel lost since. */
  hookTunnelLost?: boolean
}

/**
 * May Eco exit a CLI over this SSH connection? Only with the master `connected` (the exit and the
 * ownership read run over it) and a tunnel that was verified and not reported lost since: the
 * idle evidence the plan reads is hook-fed, and over a dead tunnel it stops describing the pane.
 * Unknown on any of the three reads as "no".
 */
export function sshReadyForEco(f: SshEcoFacts): boolean {
  return f.status === 'connected' && !!f.hookEndpointPath && !f.hookTunnelLost
}

/**
 * May a wake type the resume line into an SSH pane? Refused only on a status that says the master
 * is gone (`disconnected`, `reconnecting`, `error`): the node stays hibernated, its chip stays
 * clickable, and nothing is written. An unreported or `connecting` status proceeds to the pane
 * check (`decideWakeResume`), which refuses on its own when the pane cannot be read. The hook
 * tunnel is not required: a resumed CLI works without hooks, and holding a conversation hostage to
 * the tunnel would turn a lost status badge into a lost session.
 */
export function sshReadyToWake(status: SshProjectStatus | undefined): boolean {
  return status !== 'disconnected' && status !== 'reconnecting' && status !== 'error'
}

/**
 * The remote half of the plan's filter, shared with the exit closure's fire-time re-ask so both
 * answer one question: local always passes, relay never does, SSH only when `remoteReady` AND
 * the idle evidence was recorded after the connection last became ready.
 */
export function remoteHibernationAllowed(
  c: Pick<HibernationCandidate, 'remote' | 'relay' | 'remoteReady' | 'remoteReadySince' | 'lastEventAt'>
): boolean {
  if (c.relay) return false
  if (!c.remote) return true
  return (
    c.remoteReady &&
    c.remoteReadySince !== undefined &&
    c.lastEventAt !== undefined &&
    c.lastEventAt >= c.remoteReadySince
  )
}

/**
 * Does the remote session show a client this desktop does not own? `sessionClients` is tmux's
 * `#{session_attached}`, which counts every client; `ownClients` is this desktop's share of it
 * (the node's painter — shadows attach to the local socket only). A count that could not be read
 * answers true: a viewer we cannot rule out is treated as present.
 */
export function remoteSessionWatchedElsewhere(
  sessionClients: number | undefined,
  ownClients: number
): boolean {
  return sessionClients === undefined || sessionClients - ownClients > 0
}

/** The node ids to hibernate now: oldest-idle first, at most `HIBERNATE_BATCH_MAX`. */
export function planHibernation(
  candidates: HibernationCandidate[],
  nowMs: number,
  cfg: HibernationConfig
): string[] {
  if (!cfg.enabled) return []
  // The window is re-validated HERE, not trusted from the type: settings.json is hand-editable and
  // merged without clamping, so `idleMinutes` can arrive as null, NaN, 0 or negative — and the UI
  // clamp only guards keystrokes. Each of those would make the window zero or negative, i.e. EVERY
  // done+offscreen node eligible on the first sweep: Eco exiting live CLIs the instant a turn ends.
  // So an unreadable window reads as "off" — the same call `offscreenDisposeMs` makes one file over.
  if (!(cfg.idleMinutes > 0)) return []
  const idleMs = cfg.idleMinutes * 60_000
  return candidates
    .filter(
      (c) =>
        !c.hibernated &&
        !c.paused &&
        remoteHibernationAllowed(c) &&
        !c.coolingDown &&
        !c.paneUnverified &&
        c.wired &&
        c.offscreen &&
        c.state === 'done' &&
        !c.recurring &&
        !c.liveSubagents &&
        !c.liveBackgroundTask &&
        restartEligibility(c.agentId, c.state, c.sessionId).ok &&
        // `?? Infinity`: no event ever seen ⇒ the difference is -Infinity ⇒ never eligible.
        nowMs - (c.lastEventAt ?? Infinity) >= idleMs
    )
    .sort((a, b) => (a.lastEventAt ?? 0) - (b.lastEventAt ?? 0))
    .slice(0, HIBERNATE_BATCH_MAX)
    .map((c) => c.id)
}
