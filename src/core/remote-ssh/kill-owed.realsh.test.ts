// The OWED kill line (issue #1420), executed by a REAL /bin/sh against a REAL tmux.
//
// A kill that pays a debt is sent long after it was asked for, and it must end only a session that
// is older than the request: an SSH project's file lives on the host, so another computer may have
// started the same `nt-<id>` again in between. The decision is made by generated shell on the
// host, and only execution proves what that shell does, so every case below runs the exact line
// `remoteTmuxKillOwedArgs` builds.
//
// Private sockets in a private TMUX_TMPDIR. A delegating `tmux` on PATH re-points the two
// production socket names at them and refuses every other, so neither production name is bound
// anywhere. A `date` on PATH can be shifted, which makes a session "old" without waiting for it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import {
  LEGACY_RMT_TMUX_SOCKET,
  REMOTE_KILL_AGE_MARGIN_S,
  REMOTE_KILL_SPARED_EXIT,
  REMOTE_KILL_UNREAD_EXIT,
  RMT_TMUX_SOCKET,
  remoteKillAnswer,
  remoteTmuxKillOwedArgs
} from './control-master'
import { testTmpDir } from '../test-tmp'
import { makeTmuxTmpdir } from '../tmux-test-socket'

const conn = { host: 'h.example.com', user: 'deploy', port: 2222 }
const SOCKET = `nt-kow-${process.pid}`
const LEGACY = `nt-kol-${process.pid}`
const REAL_TMUX = (() => {
  if (process.platform === 'win32') return null
  try {
    return execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim() || null
  } catch {
    return null
  }
})()

let binDir = ''
let tmuxTmp = ''
let emptyTmuxTmp = ''
let serial = 0

/** The last argv element of an `ssh …` argv IS the remote command line. */
const line = (session: string, ageSeconds: number): string =>
  remoteTmuxKillOwedArgs(conn, '/cm/p1', session, ageSeconds).at(-1)!

/** Run one line the way the host's shell would. `env` drives the two stubs. */
function run(remote: string, env: Record<string, string> = {}, shell = '/bin/sh'): number {
  try {
    execFileSync(shell, ['-c', remote], {
      env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: '/home/u', TMUX_TMPDIR: tmuxTmp, ...env },
      stdio: ['ignore', 'ignore', 'ignore']
    })
    return 0
  } catch (e) {
    return (e as { status?: number }).status ?? -1
  }
}

const tm = (socket: string, ...args: string[]): string =>
  execFileSync(REAL_TMUX!, ['-L', socket, '-f', '/dev/null', ...args], {
    env: { ...process.env, TMUX_TMPDIR: tmuxTmp },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim()

const alive = (name: string, socket = SOCKET): boolean => {
  try {
    return tm(socket, 'list-sessions', '-F', '#{session_name}').split('\n').includes(name)
  } catch {
    return false
  }
}

/** A fresh session under a name of its own. */
const start = (name = `nt-kow-${++serial}`, socket = SOCKET): string => {
  tm(socket, 'new-session', '-d', '-s', name, 'sleep 300')
  return name
}

/** The stub clock runs this far ahead, so a session started a moment ago reads as this old. */
const OLD = { NT_DATE_SHIFT: '1000' }

beforeAll(() => {
  if (!REAL_TMUX) return
  const root = testTmpDir('ntkow-')
  binDir = path.join(root, 'bin')
  fs.mkdirSync(binDir)
  tmuxTmp = makeTmuxTmpdir('ntko-', SOCKET)
  emptyTmuxTmp = makeTmuxTmpdir('ntke-', SOCKET)
  // Re-point the production names, refuse everything else. `NT_TMUX_CREATED` replaces what tmux
  // answers the creation-time read with: a host whose tmux says nothing, or says something else.
  fs.writeFileSync(
    path.join(binDir, 'tmux'),
    [
      '#!/bin/sh',
      '[ "$1" = "-L" ] || exit 99',
      'case "$2" in',
      `  ${RMT_TMUX_SOCKET}) s='${SOCKET}' ;;`,
      `  ${LEGACY_RMT_TMUX_SOCKET}) s='${LEGACY}' ;;`,
      '  *) exit 99 ;;',
      'esac',
      'shift 2',
      'if [ "$1" = "display-message" ] && [ "${NT_TMUX_CREATED+set}" = "set" ]; then',
      '  printf \'%s\\n\' "$NT_TMUX_CREATED"',
      '  exit 0',
      'fi',
      `exec '${REAL_TMUX}' -L "$s" "$@"`,
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
  fs.writeFileSync(
    path.join(binDir, 'date'),
    [
      '#!/bin/sh',
      'if [ "${NT_DATE_SAYS+set}" = "set" ]; then printf \'%s\\n\' "$NT_DATE_SAYS"; exit 0; fi',
      'echo $(( $(/bin/date +%s) + ${NT_DATE_SHIFT:-0} ))',
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
  // One session that outlives every case keeps both servers up, so "no such session" is tmux's
  // answer about a NAME and not "no server running".
  tm(SOCKET, 'new-session', '-d', '-s', 'keep', 'sleep 300')
  tm(LEGACY, 'new-session', '-d', '-s', 'keep', 'sleep 300')
})

afterAll(() => {
  if (!REAL_TMUX || !tmuxTmp) return
  for (const socket of [SOCKET, LEGACY]) {
    try {
      // Private servers in a private TMUX_TMPDIR: nothing else can be on them.
      tm(socket, 'kill-server')
    } catch {
      /* already gone */
    }
  }
  fs.rmSync(tmuxTmp, { recursive: true, force: true })
  fs.rmSync(emptyTmuxTmp, { recursive: true, force: true })
})

describe.skipIf(!REAL_TMUX)('the owed kill line (real /bin/sh, real tmux)', () => {
  it('ends a session that is older than the request', () => {
    const name = start()
    // The request was made 100 s ago, the session reads as 1000 s old.
    expect(run(line(name, 100), OLD)).toBe(0)
    expect(alive(name)).toBe(false)
    expect(remoteKillAnswer(0, false)).toBe(true)
  })

  it('leaves a session that was started after the request, and says so', () => {
    const name = start()
    // The request was made 2000 s ago; the session is 1000 s old, so it is not the one asked about.
    expect(run(line(name, 2000), OLD)).toBe(REMOTE_KILL_SPARED_EXIT)
    expect(alive(name)).toBe(true)
    expect(remoteKillAnswer(REMOTE_KILL_SPARED_EXIT, false)).toBe('spared')
  })

  it('a request dated in 1970 ends nothing: no session is older than it', () => {
    const name = start()
    const sinceEpoch = Math.floor(Date.now() / 1000)
    expect(run(line(name, sinceEpoch), OLD)).toBe(REMOTE_KILL_SPARED_EXIT)
    expect(alive(name)).toBe(true)
  })

  it('needs more than the margin: a session started a moment before the request stays', () => {
    const name = start()
    const justInside = { NT_DATE_SHIFT: String(100 + REMOTE_KILL_AGE_MARGIN_S) }
    const justPast = { NT_DATE_SHIFT: String(100 + REMOTE_KILL_AGE_MARGIN_S + 2) }
    expect(run(line(name, 100), justInside)).toBe(REMOTE_KILL_SPARED_EXIT)
    expect(alive(name)).toBe(true)
    expect(run(line(name, 100), justPast)).toBe(0)
    expect(alive(name)).toBe(false)
  })

  it("answers tmux's own 1 when there is no such session, and touches no neighbour", () => {
    // `nt-…-1` is a prefix of `nt-…-12`: an inexact target would read, and end, the neighbour.
    const neighbour = start(`nt-kow-p${++serial}-12`)
    const missing = neighbour.slice(0, -1)
    expect(run(line(missing, 100), OLD)).toBe(1)
    expect(alive(neighbour)).toBe(true)
    expect(remoteKillAnswer(1, false)).toBe(true)
  })

  it("answers tmux's own 1 when no tmux server runs on the host at all", () => {
    expect(run(line('nt-kow-none', 100), { ...OLD, TMUX_TMPDIR: emptyTmuxTmp })).toBe(1)
  })

  it.each([
    ['nothing', ''],
    ['something that is not a time', 'soon'],
    ['a time with something after it', '1798315362 x'],
    ['zero', '0']
  ])('does NOT end the session when tmux answers %s for its start', (_what, says) => {
    const name = start()
    expect(run(line(name, 100), { ...OLD, NT_TMUX_CREATED: says })).toBe(REMOTE_KILL_UNREAD_EXIT)
    expect(alive(name)).toBe(true)
    // Not an answer: the request stands.
    expect(remoteKillAnswer(REMOTE_KILL_UNREAD_EXIT, false)).toBe(false)
  })

  it("does NOT end the session when the host's clock cannot be read", () => {
    const name = start()
    expect(run(line(name, 100), { NT_DATE_SAYS: '' })).toBe(REMOTE_KILL_UNREAD_EXIT)
    expect(run(line(name, 100), { NT_DATE_SAYS: 'Sat Dec 26' })).toBe(REMOTE_KILL_UNREAD_EXIT)
    expect(alive(name)).toBe(true)
  })

  it('a session name that needs quoting reaches tmux as one word and runs nothing', () => {
    const marker = path.join(binDir, 'ran')
    const name = `nt-o'k $(touch ${marker});x`
    start(name)
    expect(run(line(name, 2000), OLD)).toBe(REMOTE_KILL_SPARED_EXIT)
    expect(alive(name)).toBe(true)
    expect(run(line(name, 100), OLD)).toBe(0)
    expect(alive(name)).toBe(false)
    expect(fs.existsSync(marker)).toBe(false)
  })

  // The line is read by the remote user's LOGIN shell, which is not always the system's `sh`.
  it.each(['/bin/bash', '/bin/dash', '/bin/zsh'].filter((shell) => fs.existsSync(shell)))(
    'reads the same under %s',
    (shell) => {
      const name = start()
      expect(run(line(name, 100), { ...OLD, NT_TMUX_CREATED: '' }, shell)).toBe(REMOTE_KILL_UNREAD_EXIT)
      expect(run(line(name, 2000), OLD, shell)).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(name)).toBe(true)
      expect(run(line(name, 100), OLD, shell)).toBe(0)
      expect(alive(name)).toBe(false)
      expect(run(line(name, 100), OLD, shell)).toBe(1)
    }
  )

  it('ends an adopted session on the socket that holds it', () => {
    // A session an older build left on the legacy socket is this node's session all the same.
    const name = start(`nt-kow-${++serial}`, LEGACY)
    expect(run(line(name, 2000), OLD)).toBe(REMOTE_KILL_SPARED_EXIT)
    expect(alive(name, LEGACY)).toBe(true)
    expect(run(line(name, 100), OLD)).toBe(0)
    expect(alive(name, LEGACY)).toBe(false)
  })

  it(
    'by the real clock: the session that was there is ended, the one started afterwards is not',
    async () => {
      const name = start()
      // Asked for right now, with the session a moment old: inside the margin, so it stays.
      expect(run(line(name, 0))).toBe(REMOTE_KILL_SPARED_EXIT)
      await new Promise((resolve) => setTimeout(resolve, (REMOTE_KILL_AGE_MARGIN_S + 2) * 1000))
      // The same request paid a few seconds later: the session is now older than it by the margin.
      expect(run(line(name, 0))).toBe(0)
      expect(alive(name)).toBe(false)
      // Another computer starts the name again; the request, now 30 s old, is paid once more.
      start(name)
      expect(run(line(name, 30))).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(name)).toBe(true)
    },
    30_000
  )
})

describe('remoteTmuxKillOwedArgs', () => {
  it('refuses a request it cannot date instead of sending one that reads as made just now', () => {
    for (const age of [-1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => remoteTmuxKillOwedArgs(conn, '/cm/p1', 'nt-abc', age)).toThrow()
  })

  it('reads every other exit status as no answer, and a refusal as a refusal', () => {
    expect(remoteKillAnswer(255, false)).toBe(false)
    expect(remoteKillAnswer(124, false)).toBe(false)
    expect(remoteKillAnswer(127, false)).toBe(false)
    expect(remoteKillAnswer(null, false)).toBe(false)
    expect(remoteKillAnswer(255, true)).toBe('refused')
  })
})
