// A second connection for exec children when a project's ControlMaster is at the host's limit.
//
// WHY (measured 2026-12-26). A terminal holds one session channel on the project's master for its
// whole life, and sshd allows `MaxSessions` of them per connection (10 stock; the host in question
// was raised to 64 and the project had 86 terminals). Once the master is full, EVERY exec child —
// a pane probe, a save's mirror, a transcript poll — is told `Session open refused by peer`, finds
// it cannot become the master either (`ControlSocket … already exists, disabling multiplexing`)
// and performs a full TCP+KEX+auth login of its own. On that host: ~285 logins a minute, 5,289
// `no more sessions` lines in 20 minutes, and ~1 s per command instead of a few milliseconds.
//
// Nothing here opens a connection. OpenSSH already does the right thing when a child is pointed at
// a SECOND control path with `ControlMaster=auto` (which `childArgs` always sets): the first child
// becomes that path's persistent master and every later one muxes over it. Against a real sshd
// with the primary full (OpenSSH 9.6, loopback):
//   on the primary:  3 execs -> 3 logins, ~210 ms each
//   on the overflow: the first exec logs in once (205 ms); the next 10 take 64 ms TOTAL, 0 logins
//   overflow master killed -9: the next child unlinks the stale socket and becomes the master
//   overflow full too: the excess children log in by themselves, exactly as on a full primary
// So this module only decides WHICH control path an exec child names, and it can only ever replace
// "one login per command" with "one login per connection". Three rules keep every failure of the
// overflow path at what a full primary already does today:
//   1. It is entered only on PROOF that a child can log in by itself: a refused child that still
//      came back with a status of its own. A host that needs a password or a passphrase prompt
//      (which only the master can answer) never proves that, so it never moves.
//   2. It is never used when the overflow socket path would not fit `sun_path` — ssh treats that as
//      fatal for the child, not as a reason to connect directly.
//   3. An overflow child that got no answer, or that ssh itself failed (255), sends the children
//      back to the primary for a while.
//
// What moves: plain exec children (`childArgs`). What never moves: the master, mux control commands
// (`-O …`, they address a specific master), the liveness round trip (`ControlMaster=no`, it asks
// about a specific master) and terminals (`-t`).
import { controlPathOf, isMuxControlCommand } from './ssh-child-gate'

/** How long exec children stay on the overflow path after the primary refused a session, before
 *  ONE child asks the primary again. A full primary then costs one login a minute, not one a command. */
export const OVERFLOW_HOLD_MS = 60_000

/** How long an overflow connection that did not answer is left alone. Longer than the ~60 s its
 *  own keepalives (`ServerAliveInterval=15` x 4, set by `childArgs`) need to notice a dead link
 *  and exit, so the next child finds no socket and builds a fresh one. */
export const OVERFLOW_BACKOFF_MS = 120_000

/** The mux client's own sentence for "this connection carries all the sessions the host allows". */
const PRIMARY_FULL = /Session open refused by peer/

/** `sun_path` on macOS (Linux allows 108). The smaller one is used everywhere: the rule must not
 *  depend on the platform the tests ran on. */
const SUN_PATH_BYTES = 104
/** While binding, ssh listens on `<ControlPath>.<16 random characters>` and then links it into place. */
const SSH_BIND_SUFFIX_BYTES = 17

/**
 * The overflow control path for a primary one: a sibling socket, two characters longer, so it
 * stays as short and space-free as `controlPathFor` made the primary.
 */
export function overflowControlPath(controlPath: string): string {
  return controlPath.endsWith('.sock') ? `${controlPath.slice(0, -'.sock'.length)}.x.sock` : `${controlPath}.x`
}

/**
 * Can ssh bind and connect to the overflow socket for this primary? A control path that does not
 * fit `sun_path` is FATAL to a mux client ("ControlPath too long") — it does not fall back to a
 * direct connection — so a path that is too long must never be handed to a child.
 */
export function overflowPathFits(controlPath: string): boolean {
  return Buffer.byteLength(overflowControlPath(controlPath)) + SSH_BIND_SUFFIX_BYTES < SUN_PATH_BYTES
}

/** Is this a plain exec child — the only kind of ssh that may run over another connection? */
export function isOverflowCandidate(args: readonly string[]): boolean {
  if (isMuxControlCommand(args) || controlPathOf(args) === undefined) return false
  // `ControlMaster=auto` is what lets the first child build the overflow master. Anything else
  // (the liveness round trip's `no`) is asking about one specific master.
  if (!args.includes('ControlMaster=auto') && !args.includes('-oControlMaster=auto')) return false
  // The master itself, a terminal, anything that forwards or goes to the background.
  return !args.some((a) => a === '-M' || a === '-N' || a === '-f' || a === '-t' || a === '-tt' ||
    a === '-L' || a === '-R' || a === '-D' || a === '-W')
}

function withControlPath(args: readonly string[], from: string, to: string): string[] {
  return args.map((a) =>
    a === `ControlPath=${from}` ? `ControlPath=${to}` : a === `-oControlPath=${from}` ? `-oControlPath=${to}` : a)
}

interface PathState {
  /** Exec children run over the overflow path until this time. 0 = the primary is not known full. */
  fullUntil: number
  /** The overflow path is not used before this time (it did not answer). */
  blockedUntil: number
  /** One child is out asking the primary whether it has room again. */
  probing: boolean
  /** A child has run over the overflow path, so a master may exist there. */
  used: boolean
  /** The first move was reported (for the one log line). */
  announced: boolean
}

export interface OverflowOutcome {
  /** The child's exit status as the runner reports it. 255 is ssh's own failure. */
  code: number
  stderr: string
  /** The child had no exit status of its own (killed at the runner's timeout). */
  timedOut: boolean
}

/**
 * Should a child that ran over the overflow path be reported as REFUSED by the host
 * (`sshSessionRefused`)? Yes when ssh itself failed. That is what the same child is reported as
 * on the full primary it was moved off: there the mux client prints the refusal first, so any 255
 * after it reads as "turned away, and its own login did not get through". Callers treat that
 * answer differently from "no answer" (a refused kill keeps its debt), so moving a child must not
 * change which one they get.
 */
export function overflowChildRefused(code: number): boolean {
  return code === 255
}

/**
 * Decides, per primary control path, whether an exec child runs over the primary or the overflow.
 * Pure: it holds timestamps and rewrites argv; the shell runs the commands.
 */
export class SshOverflow {
  private paths = new Map<string, PathState>()

  constructor(private now: () => number = Date.now) {}

  /** The argv to run for this child, and whether that is the overflow path. Never edits `args`. */
  route(args: string[]): { args: string[]; overflow: boolean } {
    if (!isOverflowCandidate(args)) return { args, overflow: false }
    const primary = controlPathOf(args) as string
    const st = this.paths.get(primary)
    if (!st || st.fullUntil === 0) return { args, overflow: false }
    const now = this.now()
    if (now < st.blockedUntil) return { args, overflow: false }
    if (now >= st.fullUntil && !st.probing) {
      // The hold ran out: ONE child asks the primary. The rest stay where they are until it
      // answers, so a still-full primary costs a single login, not one per child in flight.
      st.probing = true
      return { args, overflow: false }
    }
    st.used = true
    return { args: withControlPath(args, primary, overflowControlPath(primary)), overflow: true }
  }

  /**
   * Learn from a finished child. `args` is the ORIGINAL argv (the one given to `route`), `overflow`
   * what `route` answered for it. `entered` is true exactly once per primary: the first time its
   * children are moved.
   */
  settle(args: readonly string[], overflow: boolean, outcome: OverflowOutcome): { entered: boolean } {
    if (!isOverflowCandidate(args)) return { entered: false }
    const primary = controlPathOf(args) as string
    const now = this.now()
    if (overflow) {
      // A refusal here is the OVERFLOW being full: that child logged in by itself, came back with
      // its own status, and says nothing about the primary. No answer at all, or ssh itself
      // failing, is different: stop sending children this way and let the primary serve them the
      // way it did before this existed.
      const st = this.paths.get(primary)
      if (st && (outcome.timedOut || outcome.code === 255)) st.blockedUntil = now + OVERFLOW_BACKOFF_MS
      return { entered: false }
    }
    const full = PRIMARY_FULL.test(outcome.stderr)
    let st = this.paths.get(primary)
    if (!st) {
      // Entered only on proof that a child can log in without the master: this one was refused
      // and STILL came back with a status of its own. On a host where only the master can
      // authenticate (a password, a passphrase prompt) a refused child ends in ssh's 255, and
      // pointing the next ones at a second connection would only move the same failure there.
      const loggedInByItself = !outcome.timedOut && outcome.code !== 255
      if (!full || !loggedInByItself || !overflowPathFits(primary)) return { entered: false }
      st = { fullUntil: 0, blockedUntil: 0, probing: false, used: false, announced: false }
      this.paths.set(primary, st)
    }
    const wasProbe = st.probing
    st.probing = false
    if (full) {
      st.fullUntil = now + OVERFLOW_HOLD_MS
      const entered = !st.announced
      st.announced = true
      return { entered }
    }
    // The probe got a session on the primary: it has room again. A probe that never answered
    // proved nothing — the hold stays expired, so the next child asks again.
    if (wasProbe && !outcome.timedOut) st.fullUntil = 0
    return { entered: false }
  }

  /**
   * For an `-O exit` aimed at a primary master: the same exit aimed at the overflow master its
   * children used, or null when there is none. The path is forgotten — whatever master comes next
   * starts clean. This is how the overflow connection dies with its project (disconnect, quit, a
   * replaced master) without every exit site having to know it exists.
   */
  exitFor(args: readonly string[]): string[] | null {
    const at = args.indexOf('-O')
    if (at === -1 || args[at + 1] !== 'exit') return null
    const primary = controlPathOf(args)
    if (primary === undefined) return null
    const st = this.paths.get(primary)
    if (!st) return null
    this.paths.delete(primary)
    return st.used ? withControlPath(args, primary, overflowControlPath(primary)) : null
  }
}

/** The one overflow router in this process, beside the one exec gate (`sshChildGate`). */
export const sshOverflow = new SshOverflow()
