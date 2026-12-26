// Reads remote files over the project's existing ControlMaster (`ssh <childArgs> 'tail …'`).
// Pure builders + an injected-runner class so the read logic is electron-free and unit-testable;
// the actual ssh spawn is injected by the caller (Tasks 2/3 wire it to the project's runner).
import {
  transcriptWindowCommand,
  parseTranscriptWindow,
  transcriptPageCommand,
  parseTranscriptPage,
  transcriptSizesCommand,
  parseTranscriptSizes,
  type TranscriptWindow,
  type TranscriptPage,
  type TranscriptSize
} from '../../core/remote-ssh/transcript-window'
import { childArgs } from '../../core/remote-ssh/control-master'
import { posixQuote, type SshConnection } from '../../shared/ssh'

export interface RemoteFileRef {
  conn: SshConnection
  controlPath: string
  path: string
}

export function tailFromOffsetArgs(conn: SshConnection, controlPath: string, path: string, offset: number): string[] {
  return childArgs(conn, controlPath, `tail -c +${offset + 1} ${posixQuote(path)}`)
}
export function tailFromOffsetCappedArgs(
  conn: SshConnection,
  controlPath: string,
  path: string,
  offset: number,
  maxBytes: number
): string[] {
  // base64 wraps at 76 cols on GNU and not at all on BSD — the reader strips whitespace, so
  // no -w flag is used (macOS/BSD base64 has none).
  return childArgs(conn, controlPath, `tail -c +${offset + 1} ${posixQuote(path)} | head -c ${maxBytes} | base64`)
}
export function tailLastBytesArgs(conn: SshConnection, controlPath: string, path: string, bytes: number): string[] {
  return childArgs(conn, controlPath, `tail -c ${bytes} ${posixQuote(path)}`)
}

/**
 * A failed strict context read, with a `reason` the poller can log. The reason states only what was
 * observed — the exit status, or that the reply did not parse — never the command, the path or the
 * remote output, and never a guessed cause: the runner reports a timeout as status 1 (measured: a
 * killed ssh has no status, which the runner maps to 1), the same as a remote command that exited 1,
 * so a status is all it can honestly say. (255 is ssh's own status: no master, host unreachable,
 * authentication.)
 */
export class ContextReadError extends Error {
  constructor(readonly reason: string) {
    super(`Remote transcript read failed (${reason})`)
  }
}

/** How one read stands in its master's exec queue. `background` marks a POLL — a read nobody is
 *  waiting on, which must not stand in front of one somebody is (`SshChildPriority`). */
export interface RemoteRunOptions {
  background?: boolean
}
export type RemoteRunner = (args: string[], opts?: RemoteRunOptions) => Promise<{ code: number; stdout: string }>

/** The context poller's reads: one a second per live session for as long as the app runs. */
const POLL: RemoteRunOptions = { background: true }

/** Reads over the project's ControlMaster. Legacy methods fail open; context reads throw. */
export class RemoteFile {
  constructor(private run: RemoteRunner) {}

  /** Strict snapshot read for the context poller: failure must trigger backoff, not look idle. */
  async readContextWindow(ref: RemoteFileRef, offset: number | null, cap: number): Promise<TranscriptWindow> {
    const stdout = await this.runPoll(ref.conn, ref.controlPath, transcriptWindowCommand(ref.path, offset, cap))
    try {
      return parseTranscriptWindow(stdout, cap)
    } catch {
      throw new ContextReadError('malformed reply')
    }
  }

  /**
   * The current size of MANY transcripts on one connection, in ONE round trip (see
   * `transcriptSizesCommand` for why the idle poll is batched). STRICT like `readContextWindow`: a
   * probe that failed or cannot be parsed throws, so the poller falls back to per-transcript reads
   * instead of taking a broken probe for "nothing changed".
   */
  async readSizes(conn: SshConnection, controlPath: string, paths: readonly string[]): Promise<TranscriptSize[]> {
    const stdout = await this.runPoll(conn, controlPath, transcriptSizesCommand(paths))
    try {
      return parseTranscriptSizes(stdout, paths.length)
    } catch {
      throw new ContextReadError('malformed reply')
    }
  }

  /** One of the context poller's commands: background in the exec queue, and a failure is an error
   *  with a loggable reason, never an empty answer. */
  private async runPoll(conn: SshConnection, controlPath: string, command: string): Promise<string> {
    let result: { code: number; stdout: string }
    try {
      result = await this.run(childArgs(conn, controlPath, command), POLL)
    } catch {
      throw new ContextReadError('runner error')
    }
    const code: unknown = result.code
    if (typeof code !== 'number') {
      // The runner passes execFile's error code through, which is a Node identifier rather than a
      // status when ssh never produced one (ENOENT, ERR_CHILD_PROCESS_STDIO_MAXBUFFER).
      throw new ContextReadError(typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'runner error')
    }
    if (code !== 0) throw new ContextReadError(`exit ${code}`)
    return result.stdout
  }

  /**
   * One PAGE of a transcript for the ⌘M panel — a ranged read (window end + size in the same round
   * trip) instead of `readTail`'s whole 5 MB. STRICT like `readContextWindow`: a failed or malformed
   * read throws, because the caller must be able to tell "the host could not be read" from "an
   * empty page" (the latter is a real answer for an empty transcript).
   */
  async readTranscriptPage(ref: RemoteFileRef, before: number | null, maxBytes: number): Promise<TranscriptPage> {
    const { code, stdout } = await this.run(childArgs(ref.conn, ref.controlPath,
      transcriptPageCommand(ref.path, before, maxBytes)))
    if (code !== 0) throw new Error('Remote transcript command failed')
    return parseTranscriptPage(stdout, before, maxBytes)
  }

  async readFrom(ref: RemoteFileRef, offset: number): Promise<{ text: string; newOffset: number }> {
    try {
      const { code, stdout } = await this.run(tailFromOffsetArgs(ref.conn, ref.controlPath, ref.path, offset))
      if (code !== 0) return { text: '', newOffset: offset }
      return { text: stdout, newOffset: offset + Buffer.byteLength(stdout) }
    } catch {
      return { text: '', newOffset: offset }
    }
  }

  /** Capped, byte-exact read: base64 round-trips the bytes so a mid-multibyte cut cannot
   *  corrupt the offset accounting (stdout is a decoded string — see tailFromOffsetCappedArgs).
   *  Fail-open: errors → empty buffer, offset unchanged. */
  async readFromCapped(
    ref: RemoteFileRef,
    offset: number,
    maxBytes: number
  ): Promise<{ data: Buffer; newOffset: number }> {
    try {
      const { code, stdout } = await this.run(
        tailFromOffsetCappedArgs(ref.conn, ref.controlPath, ref.path, offset, maxBytes)
      )
      if (code !== 0) return { data: Buffer.alloc(0), newOffset: offset }
      const data = Buffer.from(stdout.replace(/\s+/g, ''), 'base64')
      return { data, newOffset: offset + data.length }
    } catch {
      return { data: Buffer.alloc(0), newOffset: offset }
    }
  }

  async readTail(ref: RemoteFileRef, bytes: number): Promise<string> {
    try {
      const { code, stdout } = await this.run(tailLastBytesArgs(ref.conn, ref.controlPath, ref.path, bytes))
      return code === 0 ? stdout : ''
    } catch {
      return ''
    }
  }
}

/** What `remoteFileOver` needs of the SSH-project manager: its runner. */
export interface RemoteFileHost {
  sshRun(
    args: string[],
    stdin?: string,
    opts?: { timeoutMs?: number; background?: boolean }
  ): Promise<{ code: number; stdout: string }>
}

/**
 * The RemoteFile main reads through: bound to the SSH-project manager's own ssh runner, so reads
 * reuse the live master. The manager is resolved on every read — it is created after this reader —
 * and a read before it exists fails open with a non-zero code (RemoteFile maps that to empty).
 *
 * This is also where a read's queue class reaches the runner: a poll is passed on as background,
 * everything else exactly as it always was (one argument).
 */
export function remoteFileOver(manager: () => RemoteFileHost | null | undefined): RemoteFile {
  return new RemoteFile((args, opts) => {
    const host = manager()
    if (!host) return Promise.resolve({ code: 1, stdout: '' })
    return opts?.background ? host.sshRun(args, undefined, { background: true }) : host.sshRun(args)
  })
}
