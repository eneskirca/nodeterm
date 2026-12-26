// A per-ControlMaster ceiling on how many ssh EXEC children may be in flight at once.
//
// WHY (measured against a real sshd, 2026-09-14). Every non-pty ssh command an SSH project runs is
// an exec child multiplexed over that project's one ControlMaster, and a stock sshd allows
// `MaxSessions 10` channels on one connection. A connect fans out ~23 hook-install round trips plus
// four fire-and-forget chains, a Source Control refresh is 13 concurrent `git` children, and every
// live remote terminal is already holding one of those channels for its whole life. When the burst
// overruns the limit each excess child is told `Session open refused by peer`, falls back to
// becoming a master, cannot bind the socket the live master owns (`ControlSocket … already exists,
// disabling multiplexing`) and performs a FULL TCP+KEX+auth login.
//
// A flood of simultaneous logins then trips the host's `MaxStartups`, and sshd resets the losers —
// `kex_exchange_identification: read: Connection reset by peer`. That is the expensive outcome: a
// reset is not a slow command, it is a FAILED one, and in the app it becomes a dropped terminal and
// the reconnect backoff (1s, 2s, 4s, 8s, 15s).
//
// Lab: one switch to a 10-terminal project with a 20-probe burst, MaxSessions 10, 20 ms RTT.
//   ungated (4 runs): 4, 6, 6, 8 connections RESET; once a pane never painted at all (9/10)
//   gated at 6 (3 runs): 0, 0, 0 resets; every pane painted
// Wall time is a wash (0.62–1.71 s gated, 0.68–1.14 s ungated) — the gate paces logins rather than
// preventing them once the terminals alone fill the host's limit. What it removes is the resets.
//
// Two things it deliberately does NOT gate:
//  - **Mux CONTROL commands** (`ssh -O check/exit/forward/cancel`). They talk to the master's
//    control socket instead of opening a session channel, so they cost the host nothing and cannot
//    be refused for a channel limit — and queueing the 45 s watchdog's `-O check` behind six 5 MB
//    transcript reads would make the health probe report on a connection it never looked at.
//  - **The terminals themselves.** A pty is spawned through node-pty, not through this runner, so
//    a terminal never waits on a queue for a screen the user is looking at.
//
// And one thing it gates DIFFERENTLY: background work (`SshChildPriority`). Polls nobody is waiting
// on stand in their own line, behind interactive children and inside a smaller share of the budget.
//
// The ceiling is per CONTROL PATH because that is what a `MaxSessions` limit is scoped to: one
// connection. Two SSH projects on the same host have two masters and two independent budgets.

/** Concurrent exec children allowed per ControlMaster. Deliberately below a stock `MaxSessions 10`
 *  while leaving room for the terminals, which hold their channels for life and are never queued. */
export const SSH_CHILD_CONCURRENCY = 6

/**
 * The `ControlPath` this argv addresses, or `undefined` when it names none.
 *
 * Every builder in `control-master.ts` emits it as the two tokens `-o` `ControlPath=<p>`; the
 * single-token `-oControlPath=<p>` spelling is accepted too, because ssh does and a future caller
 * may. Children with no control path share one bucket: they are not multiplexed, so they cannot
 * exhaust a master's channels, but they are still ssh logins and a burst of them is still a burst.
 */
export function controlPathOf(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-o' && i + 1 < args.length) {
      const v = args[i + 1]
      if (v.startsWith('ControlPath=')) return v.slice('ControlPath='.length)
    } else if (a.startsWith('-oControlPath=')) {
      return a.slice('-oControlPath='.length)
    }
  }
  return undefined
}

/**
 * Is this a mux CONTROL command (`-O check|exit|forward|cancel`) rather than a session channel?
 *
 * Matched on the flag alone: `-O` takes a command argument and ssh has no other use for it, so the
 * flag's presence is the whole test. These are never queued (see the header).
 */
export function isMuxControlCommand(args: readonly string[]): boolean {
  return args.includes('-O')
}

/**
 * Which line a child waits in when its master's budget is full.
 *
 * `background` is for work nobody is waiting on — the remote context tail's transcript polls. WHY
 * (measured 2026-12-26, an 86-terminal SSH project whose master sat at the host's `MaxSessions`, so
 * every exec was a full ~1 s login): the polls alone asked for more execs than six slots serve, the
 * queue stood ~40 deep, and with one strict FIFO the pane probe and the save in front of a new
 * node's launch line each waited ~9 s behind polls of idle transcripts. A person saw a terminal
 * open and its agent start half a minute later.
 */
export type SshChildPriority = 'interactive' | 'background'

/** Slots of a master's budget that background children may never occupy, so interactive work
 *  finds a slot at once instead of waiting for a poll to finish its login. */
export const SSH_CHILD_INTERACTIVE_RESERVE = 2

/** How long interactive arrivals may overtake a queued background child. Past it the child holds
 *  its place in arrival order, so a long interactive burst delays a poll but cannot starve it. */
export const SSH_CHILD_BACKGROUND_MAX_WAIT_MS = 5000

interface Waiter {
  grant: () => void
  since: number
}

interface Bucket {
  /** Children in flight, both classes. */
  active: number
  /** How many of those are background. */
  activeBackground: number
  interactive: Waiter[]
  background: Waiter[]
}

/**
 * Per-control-path concurrency limiter for ssh exec children.
 *
 * Two lines per bucket, each FIFO. Interactive children are served first; a background child that
 * has waited `SSH_CHILD_BACKGROUND_MAX_WAIT_MS` is served in arrival order instead, so neither line
 * can be starved by later arrivals. Background children hold at most `limit - reserve` slots. A
 * slot is always released, including when the work throws — the runner this wraps resolves rather
 * than rejects, but a limiter that can leak a permit is a limiter that eventually wedges a whole
 * project.
 */
export class SshChildGate {
  private buckets = new Map<string, Bucket>()
  private backgroundLimit: number
  private maxWaitMs: number
  private now: () => number

  constructor(
    private limit: number = SSH_CHILD_CONCURRENCY,
    opts: { reserve?: number; backgroundMaxWaitMs?: number; now?: () => number } = {}
  ) {
    // Never zero: a budget too small to reserve anything must still run its polls.
    this.backgroundLimit = Math.max(1, limit - (opts.reserve ?? SSH_CHILD_INTERACTIVE_RESERVE))
    this.maxWaitMs = opts.backgroundMaxWaitMs ?? SSH_CHILD_BACKGROUND_MAX_WAIT_MS
    this.now = opts.now ?? Date.now
  }

  /** Run `fn` under this argv's budget. Mux control commands bypass the queue entirely. */
  async run<T>(args: readonly string[], fn: () => Promise<T>, priority: SshChildPriority = 'interactive'): Promise<T> {
    if (isMuxControlCommand(args)) return fn()
    const key = controlPathOf(args) ?? ''
    await this.acquire(key, priority)
    try {
      return await fn()
    } finally {
      this.release(key, priority)
    }
  }

  /** In-flight children for a control path — for tests and diagnostics. */
  inFlight(controlPath: string): number {
    return this.buckets.get(controlPath)?.active ?? 0
  }

  /** Children queued behind the limit for a control path, both classes. */
  queued(controlPath: string): number {
    const b = this.buckets.get(controlPath)
    return b ? b.interactive.length + b.background.length : 0
  }

  private acquire(key: string, priority: SshChildPriority): Promise<void> {
    let b = this.buckets.get(key)
    if (!b) {
      b = { active: 0, activeBackground: 0, interactive: [], background: [] }
      this.buckets.set(key, b)
    }
    const bucket = b
    return new Promise<void>((resolve) => {
      const line = priority === 'background' ? bucket.background : bucket.interactive
      line.push({ grant: resolve, since: this.now() })
      this.drain(key, bucket)
    })
  }

  private release(key: string, priority: SshChildPriority): void {
    const b = this.buckets.get(key)
    if (!b) return
    b.active--
    if (priority === 'background') b.activeBackground--
    // Decrement and refill in ONE synchronous step — a burst cannot slip past the limit in a gap
    // between one child finishing and the next starting.
    this.drain(key, b)
  }

  /** Hand every free slot to the waiter entitled to it. */
  private drain(key: string, b: Bucket): void {
    while (b.active < this.limit) {
      const interactive = b.interactive[0]
      const background = b.activeBackground < this.backgroundLimit ? b.background[0] : undefined
      const backgroundFirst =
        background !== undefined &&
        (interactive === undefined ||
          (this.now() - background.since >= this.maxWaitMs && background.since <= interactive.since))
      const next = backgroundFirst ? b.background.shift() : b.interactive.shift()
      if (!next) break
      b.active++
      if (backgroundFirst) b.activeBackground++
      next.grant()
    }
    if (b.active === 0 && b.interactive.length === 0 && b.background.length === 0) this.buckets.delete(key)
  }
}

/** One concurrency budget per ControlMaster, shared by every ssh exec child that goes through a
 *  gate in this process: main's runner (`initSshProject`) and the kill a respawn owes
 *  (`PtyManager.settleOwedKillBeforeSpawn`). In core, and one instance, because a limit held in two
 *  places is two limits; module-level so a manager rebuilt in a test does not hand a host two. */
export const sshChildGate = new SshChildGate()
