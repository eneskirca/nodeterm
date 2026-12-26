import { describe, expect, it } from 'vitest'
import {
  OVERFLOW_BACKOFF_MS,
  OVERFLOW_HOLD_MS,
  SshOverflow,
  isOverflowCandidate,
  overflowChildRefused,
  overflowControlPath,
  overflowPathFits
} from './overflow-master'
import {
  checkMasterArgs,
  childArgs,
  exitMasterArgs,
  hookForwardArgs,
  masterArgs,
  masterRoundTripArgs
} from './control-master'
import { controlPathOf } from './ssh-child-gate'
import type { SshConnection } from '../../shared/ssh'

const conn: SshConnection = { user: 'deploy', host: 'h.example.com', port: 2222 }
const P = '/home/u/.nodeterm/ssh-cm/0123456789abcdef.sock'
const X = '/home/u/.nodeterm/ssh-cm/0123456789abcdef.x.sock'
// What a child prints when the master it muxes over is at the host's MaxSessions. Its own fallback
// login usually works, so it still exits 0 (measured against a real sshd, OpenSSH 9.6).
const REFUSED =
  'mux_client_request_session: session request failed: Session open refused by peer\r\n' +
  `ControlSocket ${P} already exists, disabling multiplexing\r\n`
const ok = { code: 0, stderr: '', timedOut: false }
// Refused by the full master, then logged in by itself and ran: the command's own status.
const refused = { code: 0, stderr: REFUSED, timedOut: false }
// Refused, and its own login did not get through either (what `sshSessionRefused` reports).
const refusedNoLogin = { code: 255, stderr: REFUSED + 'deploy@h.example.com: Permission denied (publickey,password).\r\n', timedOut: false }
const noAnswer = { code: 124, stderr: '', timedOut: true }

function harness() {
  let now = 1_000_000
  const overflow = new SshOverflow(() => now)
  const cmd = (remote = 'true'): string[] => childArgs(conn, P, remote)
  /** Route one child and settle it straight away; answers which control path it ran over. */
  const run = (outcome = ok, remote = 'true'): string => {
    const args = cmd(remote)
    const routed = overflow.route(args)
    overflow.settle(args, routed.overflow, outcome)
    return controlPathOf(routed.args)!
  }
  return { overflow, cmd, run, advance: (ms: number) => { now += ms } }
}

describe('overflowControlPath', () => {
  it('names a sibling of the primary socket, two characters longer', () => {
    expect(overflowControlPath(P)).toBe(X)
    expect(overflowControlPath(P).length - P.length).toBe(2)
    expect(overflowControlPath('/cm/odd-name')).toBe('/cm/odd-name.x')
  })
  it('never maps two primaries onto one overflow, nor an overflow onto itself', () => {
    expect(overflowControlPath('/cm/a.sock')).not.toBe(overflowControlPath('/cm/b.sock'))
    expect(overflowControlPath(X)).not.toBe(X)
  })
})

describe('isOverflowCandidate: only a plain exec child may move', () => {
  it('an ordinary exec child is one', () => {
    expect(isOverflowCandidate(childArgs(conn, P, 'printf ok'))).toBe(true)
  })
  it.each([
    ['the master itself', masterArgs(conn, P)],
    ['a mux control command', checkMasterArgs(conn, P)],
    ['an exit', exitMasterArgs(conn, P)],
    ['a forward', hookForwardArgs(conn, P, '/tmp/s.sock', 1234)],
    // It asks about THAT master (`ControlMaster=no`): answering over another connection is a lie.
    ['the liveness round trip', masterRoundTripArgs(conn, P)],
    ['a terminal', ['-t', ...childArgs(conn, P, 'tmux attach')]],
    ['a child with no control path', ['-o', 'ControlMaster=auto', 'deploy@h.example.com', 'true']],
    // Whatever else it carries: `-O` addresses one specific master.
    ['a control command dressed as a child', ['-O', 'check', ...childArgs(conn, P)]]
  ])('%s is not', (_name, args) => {
    expect(isOverflowCandidate(args)).toBe(false)
  })
})

describe('SshOverflow', () => {
  it('leaves every child on the primary until the host turns one away', () => {
    const h = harness()
    expect(h.run()).toBe(P)
    expect(h.run()).toBe(P)
  })

  it('moves exec children to the overflow path once the primary refused a session', () => {
    const h = harness()
    expect(h.run(refused)).toBe(P) // this one paid for the discovery with its own login
    expect(h.run()).toBe(X)
    expect(h.run()).toBe(X)
  })

  it('changes the control path and nothing else about the command', () => {
    const h = harness()
    h.run(refused)
    const args = h.cmd("printf '%s' \"ControlPath=$HOME\"")
    const routed = h.overflow.route(args)
    expect(routed.overflow).toBe(true)
    expect(routed.args).toEqual(args.map((a) => (a === `ControlPath=${P}` ? `ControlPath=${X}` : a)))
    // The caller's argv is not edited in place: the exec gate and the settle key off the original.
    expect(controlPathOf(args)).toBe(P)
  })

  it('accepts the single-token spelling of the option', () => {
    const h = harness()
    h.run(refused)
    const args = ['-o', 'ControlMaster=auto', `-oControlPath=${P}`, 'deploy@h.example.com', 'true']
    expect(h.overflow.route(args).args).toEqual(['-o', 'ControlMaster=auto', `-oControlPath=${X}`, 'deploy@h.example.com', 'true'])
  })

  it('never moves a control command, the master or a terminal, even while the primary is full', () => {
    const h = harness()
    h.run(refused)
    for (const args of [checkMasterArgs(conn, P), masterArgs(conn, P), ['-t', ...childArgs(conn, P, 'tmux attach')]]) {
      expect(h.overflow.route(args)).toEqual({ args, overflow: false })
    }
  })

  it('keeps one project\'s full master from moving another project\'s children', () => {
    const h = harness()
    h.run(refused)
    const other = childArgs(conn, '/home/u/.nodeterm/ssh-cm/ffffffffffffffff.sock', 'true')
    expect(h.overflow.route(other).overflow).toBe(false)
  })

  it('asks the primary again with ONE child when the hold runs out, and stays on overflow if it is still full', () => {
    const h = harness()
    h.run(refused)
    h.advance(OVERFLOW_HOLD_MS - 1)
    expect(h.run()).toBe(X)
    h.advance(1)
    // Three children arrive together: one is the probe, the others do not pay a login each.
    const args = [h.cmd(), h.cmd(), h.cmd()]
    const routed = args.map((a) => h.overflow.route(a))
    expect(routed.map((r) => controlPathOf(r.args))).toEqual([P, X, X])
    h.overflow.settle(args[0], false, refused)
    h.overflow.settle(args[1], true, ok)
    h.overflow.settle(args[2], true, ok)
    expect(h.run()).toBe(X)
    // …for another whole hold.
    h.advance(OVERFLOW_HOLD_MS - 1)
    expect(h.run()).toBe(X)
  })

  it('returns everything to the primary once the probe gets a session there', () => {
    const h = harness()
    h.run(refused)
    h.advance(OVERFLOW_HOLD_MS)
    expect(h.run(ok)).toBe(P) // the probe: the primary has room again
    // Every child, not one at a time: three in flight together all ride the primary.
    const together = [h.cmd(), h.cmd(), h.cmd()]
    expect(together.map((a) => controlPathOf(h.overflow.route(a).args))).toEqual([P, P, P])
    for (const a of together) h.overflow.settle(a, false, ok)
    h.advance(OVERFLOW_HOLD_MS * 3)
    expect(h.run()).toBe(P)
  })

  it('a child that got the last free session before the refusal was known does not undo it', () => {
    const h = harness()
    const early = h.cmd()
    h.overflow.route(early) // on the primary, before anything is known
    h.run(refused) // another child learns the primary is full
    h.overflow.settle(early, false, ok) // …the early one had taken the last slot. It is not a probe.
    expect(h.run()).toBe(X)
  })

  it('a probe that never answered does not strand the others on a guess: the next one probes again', () => {
    const h = harness()
    h.run(refused)
    h.advance(OVERFLOW_HOLD_MS)
    const probe = h.cmd()
    expect(h.overflow.route(probe).overflow).toBe(false)
    expect(h.run()).toBe(X) // while the probe is out
    h.overflow.settle(probe, false, noAnswer)
    // A timeout says nothing about room on the primary. Ask again — with one child, as before.
    const next = [h.cmd(), h.cmd()]
    expect(next.map((a) => controlPathOf(h.overflow.route(a).args))).toEqual([P, X])
    h.overflow.settle(next[0], false, refused)
    h.overflow.settle(next[1], true, ok)
    expect(h.run()).toBe(X)
  })

  it('stops using an overflow connection that does not answer, and leaves it alone for a while', () => {
    const h = harness()
    h.run(refused)
    const args = h.cmd()
    expect(h.overflow.route(args).overflow).toBe(true)
    h.overflow.settle(args, true, noAnswer)
    // Back on the primary — where a full master still costs each child its own login, as before
    // this existed — until the dead overflow master has had time to notice and exit.
    expect(h.run(refused)).toBe(P)
    expect(h.run(refused)).toBe(P)
    h.advance(OVERFLOW_BACKOFF_MS)
    expect(h.run(refused)).toBe(P)
    expect(h.run()).toBe(X)
  })

  it('never moves on a host where a refused child cannot log in by itself', () => {
    // A password host: only the master can authenticate. Every refused child ends in ssh's 255,
    // and a second connection would be the same failed login. It must stay exactly as it was.
    const h = harness()
    for (let i = 0; i < 5; i++) expect(h.run(refusedNoLogin)).toBe(P)
    expect(h.run({ code: 124, stderr: REFUSED, timedOut: true })).toBe(P) // refused, then hung
    expect(h.run()).toBe(P)
    // …until a child proves its own login works.
    expect(h.run(refused)).toBe(P)
    expect(h.run()).toBe(X)
  })

  it('once on the overflow path, a probe refused without a login of its own still means "full"', () => {
    const h = harness()
    h.run(refused)
    h.run() // an overflow connection exists and works
    h.advance(OVERFLOW_HOLD_MS)
    expect(h.run(refusedNoLogin)).toBe(P) // the probe
    expect(h.run()).toBe(X)
  })

  it('never hands a child an overflow path that would not fit a unix socket address', () => {
    const long = `/home/${'u'.repeat(60)}/.nodeterm/ssh-cm/0123456789abcdef.sock`
    expect(overflowPathFits(P)).toBe(true)
    expect(overflowPathFits(long)).toBe(false)
    // The edge: path + ssh's 17-character bind suffix must stay under 104 bytes.
    const at = (n: number): string => `/${'p'.repeat(n - 1 - '.sock'.length)}.sock`
    expect(Buffer.byteLength(overflowControlPath(at(84)))).toBe(86)
    expect(overflowPathFits(at(84))).toBe(true) // 86 + 17 = 103
    expect(overflowPathFits(at(85))).toBe(false) // 87 + 17 = 104
    // Counted in bytes, not characters.
    expect(overflowPathFits(`/home/${'ü'.repeat(30)}/.nodeterm/ssh-cm/0123456789abcdef.sock`)).toBe(false)
    const now = 0
    const overflow = new SshOverflow(() => now)
    const args = childArgs(conn, long, 'true')
    overflow.route(args)
    expect(overflow.settle(args, false, refused)).toEqual({ entered: false })
    expect(overflow.route(args)).toEqual({ args, overflow: false })
  })

  it('goes back to the primary when ssh itself fails on the overflow path', () => {
    const h = harness()
    h.run(refused)
    const args = h.cmd()
    expect(h.overflow.route(args).overflow).toBe(true)
    h.overflow.settle(args, true, { code: 255, stderr: 'kex_exchange_identification: Connection closed by remote host\r\n', timedOut: false })
    expect(h.run(refused)).toBe(P)
    h.advance(OVERFLOW_BACKOFF_MS)
    expect(h.run(refused)).toBe(P) // the probe that is due by now
    expect(h.run()).toBe(X)
  })

  it('a command that fails with a status of its own does not take the overflow path away', () => {
    const h = harness()
    h.run(refused)
    for (const code of [1, 2, 127]) {
      const args = h.cmd()
      expect(h.overflow.route(args).overflow).toBe(true)
      h.overflow.settle(args, true, { code, stderr: 'no such session', timedOut: false })
    }
    expect(h.run()).toBe(X)
  })

  it('reports an overflow child that ssh failed the way the full primary would have: refused', () => {
    expect(overflowChildRefused(255)).toBe(true)
    for (const code of [0, 1, 124, 127]) expect(overflowChildRefused(code)).toBe(false)
  })

  it('a refusal ON the overflow path is not news about the primary', () => {
    const h = harness()
    h.run(refused)
    h.advance(OVERFLOW_HOLD_MS - 10)
    expect(h.run(refused)).toBe(X) // the overflow is full too: that child logged in by itself
    h.advance(10)
    expect(h.run(ok)).toBe(P) // the hold was not extended by it
  })

  it('reports the first move per primary, once, so the shell can log it', () => {
    const h = harness()
    const first = h.cmd()
    h.overflow.route(first)
    expect(h.overflow.settle(first, false, refused)).toEqual({ entered: true })
    h.advance(OVERFLOW_HOLD_MS)
    const probe = h.cmd()
    h.overflow.route(probe)
    expect(h.overflow.settle(probe, false, refused)).toEqual({ entered: false })
    expect(h.overflow.settle(h.cmd(), false, ok)).toEqual({ entered: false })
  })

  it('reads a refusal only off the mux client\'s own sentence', () => {
    const h = harness()
    for (const stderr of ['Connection refused', 'refused', 'Permission denied (publickey).', '']) {
      expect(h.run({ code: 0, stderr, timedOut: false })).toBe(P)
      expect(h.run()).toBe(P)
    }
  })

  describe('when the primary master is told to exit', () => {
    it('hands back the matching exit for an overflow it used, and forgets the path', () => {
      const h = harness()
      h.run(refused)
      h.run() // an overflow master now exists
      expect(h.overflow.exitFor(exitMasterArgs(conn, P))).toEqual(exitMasterArgs(conn, X))
      // Forgotten: the next master starts with a clean slate, and there is nothing left to exit.
      expect(h.run()).toBe(P)
      expect(h.overflow.exitFor(exitMasterArgs(conn, P))).toBeNull()
    })
    it('answers nothing for a path that never used one, or for any other command', () => {
      const h = harness()
      expect(h.overflow.exitFor(exitMasterArgs(conn, P))).toBeNull()
      h.run(refused) // refused, but no child has gone over the overflow yet
      expect(h.overflow.exitFor(exitMasterArgs(conn, P))).toBeNull()
      h.run(refused)
      h.run()
      expect(h.overflow.exitFor(checkMasterArgs(conn, P))).toBeNull()
      expect(h.overflow.exitFor(h.cmd('exit'))).toBeNull()
    })
  })
})
