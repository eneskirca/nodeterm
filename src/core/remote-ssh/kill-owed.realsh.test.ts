// The OWED kill line (issue #1420), executed by a REAL /bin/sh against a REAL tmux.
//
// A kill that pays a debt is sent long after it was asked for, and it must end only a session that
// is older than the request: an SSH project's file lives on the host, so another computer may have
// started the same `nt-<id>` again in between, or attached to the one that was still there. The
// decision is made by generated shell on the host, and only execution proves what that shell does,
// so every case below runs the exact line `remoteTmuxKillOwedArgs` builds.
//
// Private sockets in a private TMUX_TMPDIR. A delegating `tmux` on PATH re-points the two
// production socket names at them and refuses every other, so neither production name is bound
// anywhere. A `date` on PATH can be shifted, which makes a session "old" without waiting for it.
// Everything else is tmux's own answer: the session ids, the attach times and the last, atomic
// step are real, because that step compares what tmux said a moment ago with what it says now.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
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
let tmuxLog = ''
let serial = 0
const clients: ChildProcess[] = []

/** The last argv element of an `ssh …` argv IS the remote command line. */
const line = (session: string, ageSeconds: number): string =>
  remoteTmuxKillOwedArgs(conn, '/cm/p1', session, ageSeconds).at(-1)!

/** Run one line the way the host's shell would. `env` drives the two stubs. */
function run(remote: string, env: Record<string, string> = {}, shell = '/bin/sh'): number {
  try {
    execFileSync(shell, ['-c', remote], {
      env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: '/home/u', TMUX_TMPDIR: tmuxTmp, NT_TMUX_LOG: tmuxLog, ...env },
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

/** A real client on the session, so tmux itself stamps it as attached to. Control mode needs no tty. */
const attach = async (name: string): Promise<void> => {
  clients.push(
    spawn(REAL_TMUX!, ['-L', SOCKET, '-C', 'attach-session', '-t', `=${name}`], {
      env: { ...process.env, TMUX_TMPDIR: tmuxTmp },
      stdio: ['pipe', 'ignore', 'ignore']
    })
  )
  await expect
    .poll(() => tm(SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{session_attached}'), { timeout: 10_000 })
    .toBe('1')
}

/** The stub clock runs this far ahead, so a session started a moment ago reads as this old. */
const OLD = { NT_DATE_SHIFT: '1000' }
/** Only the START reads as this much older; when it was last attached to stays tmux's own answer. */
const STARTED_LONG_AGO = { NT_TMUX_OLDER: '1000' }
/** Seconds ago, as the epoch second tmux would print. */
const ago = (seconds: number): number => Math.floor(Date.now() / 1000) - seconds
/** What the line asked tmux to do, one invocation per line, since the last call. */
const asked = (): string[] => {
  const lines = fs.existsSync(tmuxLog) ? fs.readFileSync(tmuxLog, 'utf8').split('\n').filter(Boolean) : []
  fs.rmSync(tmuxLog, { force: true })
  return lines
}

beforeAll(() => {
  if (!REAL_TMUX) return
  const root = testTmpDir('ntkow-')
  binDir = path.join(root, 'bin')
  fs.mkdirSync(binDir)
  tmuxTmp = makeTmuxTmpdir('ntko-', SOCKET)
  emptyTmuxTmp = makeTmuxTmpdir('ntke-', SOCKET)
  tmuxLog = path.join(root, 'tmux.log')
  // Re-point the production names, refuse everything else, and log what was asked. The knobs:
  //  NT_TMUX_SAYS             the read of a session is answered with this text instead (a tmux
  //                           that says nothing, or something that is not what was asked for)
  //  NT_TMUX_OLDER            the session's START reads as this many seconds older
  //  NT_TMUX_ENTER_AFTER_READ a real client attaches right after the read was answered
  //  NT_TMUX_NO_COMPARE       a tmux whose formats have no `#{==:}`
  //  NT_TMUX_IF_SHELL_FAILS   a tmux whose `if-shell` fails and does nothing
  const real = `'${REAL_TMUX}' -L "$s"`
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
      '[ -n "${NT_TMUX_LOG:-}" ] && printf \'%s\\n\' "$*" >> "$NT_TMUX_LOG"',
      'if [ "$1" = "display-message" ] && [ "$3" = "-t" ]; then',
      '  if [ "${NT_TMUX_SAYS+set}" = "set" ]; then printf \'%s\\n\' "$NT_TMUX_SAYS"; exit 0; fi',
      `  out=$(${real} "$@") || exit $?`,
      '  if [ -n "${NT_TMUX_OLDER:-}" ]; then out="$(( ${out%% *} - NT_TMUX_OLDER )) ${out#* }"; fi',
      '  if [ -n "${NT_TMUX_ENTER_AFTER_READ:-}" ]; then',
      `    ( sleep 5 | ${real} -C attach-session -t "\${4%:}" ) >/dev/null 2>&1 &`,
      '    n=0',
      `    while [ "$(${real} display-message -p -t "$4" '#{session_attached}')" != 1 ] && [ "$n" -lt 50 ]; do`,
      '      sleep 0.1; n=$((n + 1))',
      '    done',
      '  fi',
      '  printf \'%s\\n\' "$out"',
      '  exit 0',
      'fi',
      'if [ "$1" = "display-message" ] && [ -n "${NT_TMUX_NO_COMPARE:-}" ]; then echo "a,a"; exit 0; fi',
      'if [ "$1" = "if-shell" ] && [ -n "${NT_TMUX_IF_SHELL_FAILS:-}" ]; then exit 1; fi',
      `exec ${real} "$@"`,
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
  for (const client of clients) client.kill()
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
    const id = tm(SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{session_id}')
    asked()
    // The request was made 100 s ago, the session reads as 1000 s old.
    expect(run(line(name, 100), OLD)).toBe(0)
    expect(alive(name)).toBe(false)
    expect(remoteKillAnswer(0, false)).toBe(true)
    // Ended by the one tmux command that also checks, on the session's id and never its name.
    const did = asked()
    expect(did).toContain(`if-shell -F -t ${id}: #{==:#{session_last_attached},} kill-session -t '${id}'`)
    expect(did.filter((l) => l.startsWith('kill-session'))).toEqual([])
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
    // One second either side of the edge: the two clocks tick in whole seconds, and one may tick
    // between the session's start and the line's own reading.
    const justInside = { NT_DATE_SHIFT: String(100 + REMOTE_KILL_AGE_MARGIN_S - 1) }
    const justPast = { NT_DATE_SHIFT: String(100 + REMOTE_KILL_AGE_MARGIN_S + 1) }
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
    ['something that is not a time', 'soon  $1'],
    ['a time with something stuck to it', '1798315362x  $1'],
    ['zero', '0  $1'],
    ['a start and nothing else', '1798315362'],
    ['an attach time that is not a time', `${ago(1000)} never $1`],
    ['an id that is not an id', `${ago(1000)}  12`],
    ['an id with something stuck to it', `${ago(1000)}  $1;x`]
  ])('does NOT end the session when tmux answers %s', (_what, says) => {
    const name = start()
    asked()
    expect(run(line(name, 100), { ...OLD, NT_TMUX_SAYS: says })).toBe(REMOTE_KILL_UNREAD_EXIT)
    expect(alive(name)).toBe(true)
    // Not even attempted, and not an answer: the request stands.
    expect(asked().filter((l) => /^(if-shell|kill-session)/.test(l))).toEqual([])
    expect(remoteKillAnswer(REMOTE_KILL_UNREAD_EXIT, false)).toBe(false)
  })

  // The request usually finds the old session still there (that is why it is owed), and another
  // computer then ATTACHES to it instead of starting one. It is not new, but it is in use.
  describe('entered counts like started', () => {
    it('leaves a session that somebody attached to after the request', async () => {
      const name = start()
      await attach(name)
      // Started 1000 s ago, the request is 100 s old, and somebody attached a moment ago.
      expect(run(line(name, 100), STARTED_LONG_AGO)).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(name)).toBe(true)
    })

    it('ends a session whose last attach was before the request', async () => {
      const name = start()
      await attach(name)
      const at = tm(SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{session_last_attached}')
      expect(at).toMatch(/^\d+$/)
      asked()
      // Both the start and the attach read as 1000 s old; the request is 100 s old.
      expect(run(line(name, 100), OLD)).toBe(0)
      expect(alive(name)).toBe(false)
      expect(asked().some((l) => l.includes(`#{==:#{session_last_attached},${at}}`))).toBe(true)
    })

    it('needs more than the margin here too', async () => {
      const name = start()
      await attach(name)
      const justInside = { ...STARTED_LONG_AGO, NT_DATE_SHIFT: String(100 + REMOTE_KILL_AGE_MARGIN_S - 1) }
      const justPast = { ...STARTED_LONG_AGO, NT_DATE_SHIFT: String(100 + REMOTE_KILL_AGE_MARGIN_S + 1) }
      expect(run(line(name, 100), justInside)).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(name)).toBe(true)
      expect(run(line(name, 100), justPast)).toBe(0)
      expect(alive(name)).toBe(false)
    })

    // The frozen-link case: the kill and the terminal that started again reach the host together,
    // and the terminal attaches while the kill line is between its read and its kill.
    it('an attach that lands between the read and the kill is seen by tmux itself: the session stays', () => {
      const name = start()
      asked()
      expect(run(line(name, 100), { ...OLD, NT_TMUX_ENTER_AFTER_READ: '1' })).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(name)).toBe(true)
      expect(tm(SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{session_attached}')).toBe('1')
      const did = asked()
      // The read said "never attached to" and the line went on to the last step, which declined.
      expect(did.some((l) => l.startsWith('if-shell -F'))).toBe(true)
      expect(did.filter((l) => l.startsWith('kill-session'))).toEqual([])
    })
  })

  // A host's tmux may be older than the one step this line relies on. It must still be payable.
  describe('a tmux that cannot check and end in one command', () => {
    it.each([
      ['has no comparison in its formats', { NT_TMUX_NO_COMPARE: '1' }],
      ['fails its if-shell', { NT_TMUX_IF_SHELL_FAILS: '1' }],
      ['knows no session id', { NT_TMUX_SAYS: `${ago(1000)}  ` }]
    ])('%s: the session is ended by the plain kill on its exact name', (_what, knob) => {
      const name = start()
      asked()
      expect(run(line(name, 100), { ...OLD, ...knob })).toBe(0)
      expect(alive(name)).toBe(false)
      expect(asked()).toContain(`kill-session -t =${name}`)
    })

    it('still leaves a session started or entered after the request', async () => {
      const name = start()
      expect(run(line(name, 2000), { ...OLD, NT_TMUX_NO_COMPARE: '1' })).toBe(REMOTE_KILL_SPARED_EXIT)
      await attach(name)
      expect(run(line(name, 100), { ...STARTED_LONG_AGO, NT_TMUX_NO_COMPARE: '1' })).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(name)).toBe(true)
    })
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
      expect(run(line(name, 100), { ...OLD, NT_TMUX_SAYS: '' }, shell)).toBe(REMOTE_KILL_UNREAD_EXIT)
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
    'by the real clock: the session that was there is ended; one started or entered afterwards is not',
    async () => {
      const name = start()
      const entered = start()
      // Asked for right now, with the session a moment old: inside the margin, so it stays.
      expect(run(line(name, 0))).toBe(REMOTE_KILL_SPARED_EXIT)
      await new Promise((resolve) => setTimeout(resolve, (REMOTE_KILL_AGE_MARGIN_S + 2) * 1000))
      // Somebody opens the second one; tmux stamps the attach itself.
      await attach(entered)
      // A request paid now: the untouched session is older than it by the margin and ends, the one
      // that was just entered stays although it is exactly as old.
      expect(run(line(name, 0))).toBe(0)
      expect(alive(name)).toBe(false)
      expect(run(line(entered, 0))).toBe(REMOTE_KILL_SPARED_EXIT)
      expect(alive(entered)).toBe(true)
      // Another computer starts the first name again; the request, now 30 s old, is paid once more.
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
