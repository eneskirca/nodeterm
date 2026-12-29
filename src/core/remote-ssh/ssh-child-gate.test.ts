import { describe, it, expect } from 'vitest'
import {
  SshChildGate,
  controlPathOf,
  isMuxControlCommand,
  SSH_CHILD_BACKGROUND_MAX_WAIT_MS,
  SSH_CHILD_CONCURRENCY,
  SSH_CHILD_INTERACTIVE_RESERVE
} from './ssh-child-gate'
import { childArgs, checkMasterArgs, exitMasterArgs, hookForwardArgs } from './control-master'
import type { SshConnection } from '../../shared/ssh'

const conn: SshConnection = { user: 'deploy', host: 'h.example.com' }

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('controlPathOf', () => {
  it('reads the path out of the argv our own builders emit', () => {
    expect(controlPathOf(childArgs(conn, '/cm/p1.sock', 'true'))).toBe('/cm/p1.sock')
    expect(controlPathOf(checkMasterArgs(conn, '/cm/p1.sock'))).toBe('/cm/p1.sock')
  })

  it('accepts the single-token spelling ssh also accepts', () => {
    expect(controlPathOf(['-oControlPath=/cm/x.sock', 'h'])).toBe('/cm/x.sock')
  })

  it('is undefined when no control path is named', () => {
    expect(controlPathOf(['-G', 'deploy@h.example.com'])).toBeUndefined()
  })

  it('does not mistake another ControlPath-suffixed option for the path', () => {
    expect(controlPathOf(['-o', 'ControlPersist=300', '-o', 'ControlMaster=auto'])).toBeUndefined()
  })
})

describe('isMuxControlCommand', () => {
  it('recognises every -O command we build', () => {
    expect(isMuxControlCommand(checkMasterArgs(conn, '/cm/p.sock'))).toBe(true)
    expect(isMuxControlCommand(exitMasterArgs(conn, '/cm/p.sock'))).toBe(true)
    expect(isMuxControlCommand(hookForwardArgs(conn, '/cm/p.sock', '/tmp/s.sock', 1234))).toBe(true)
  })

  it('an ordinary exec child is not one', () => {
    expect(isMuxControlCommand(childArgs(conn, '/cm/p.sock', 'printf ok'))).toBe(false)
  })
})

describe('SshChildGate', () => {
  it('never runs more than the limit at once for one control path', async () => {
    const gate = new SshChildGate(3)
    const args = childArgs(conn, '/cm/p1.sock', 'true')
    let live = 0
    let peak = 0
    const gates = Array.from({ length: 8 }, () => deferred())

    const runs = gates.map((g) =>
      gate.run(args, async () => {
        live++
        peak = Math.max(peak, live)
        await g.promise
        live--
      })
    )

    await Promise.resolve()
    expect(peak).toBe(3)
    // Release them one at a time; the queue must refill but never overshoot.
    for (const g of gates) {
      g.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }
    await Promise.all(runs)
    expect(peak).toBe(3)
    expect(gate.inFlight('/cm/p1.sock')).toBe(0)
    expect(gate.queued('/cm/p1.sock')).toBe(0)
  })

  it('budgets are per control path — one busy host never throttles another', async () => {
    const gate = new SshChildGate(1)
    const a = deferred()
    const b = deferred()
    let startedB = false

    void gate.run(childArgs(conn, '/cm/a.sock', 'true'), () => a.promise)
    const runB = gate.run(childArgs(conn, '/cm/b.sock', 'true'), async () => {
      startedB = true
      await b.promise
    })

    await Promise.resolve()
    expect(startedB).toBe(true)
    b.resolve()
    a.resolve()
    await runB
  })

  it('mux control commands bypass the queue entirely', async () => {
    const gate = new SshChildGate(1)
    const held = deferred()
    void gate.run(childArgs(conn, '/cm/p1.sock', 'true'), () => held.promise)
    await Promise.resolve()

    // The watchdog's health probe must not wait behind a 5 MB transcript read.
    let checked = false
    await gate.run(checkMasterArgs(conn, '/cm/p1.sock'), async () => {
      checked = true
    })
    expect(checked).toBe(true)
    held.resolve()
  })

  it('releases the slot when the work throws', async () => {
    const gate = new SshChildGate(1)
    const args = childArgs(conn, '/cm/p1.sock', 'true')
    await expect(
      gate.run(args, async () => {
        throw new Error('spawn failed')
      })
    ).rejects.toThrow('spawn failed')
    expect(gate.inFlight('/cm/p1.sock')).toBe(0)

    let ran = false
    await gate.run(args, async () => {
      ran = true
    })
    expect(ran).toBe(true)
  })

  it('runs FIFO, so a queued read cannot be starved by later arrivals', async () => {
    const gate = new SshChildGate(1)
    const args = childArgs(conn, '/cm/p1.sock', 'true')
    const order: number[] = []
    const first = deferred()

    const runs = [
      gate.run(args, async () => {
        order.push(0)
        await first.promise
      }),
      gate.run(args, async () => {
        order.push(1)
      }),
      gate.run(args, async () => {
        order.push(2)
      })
    ]
    await Promise.resolve()
    first.resolve()
    await Promise.all(runs)
    expect(order).toEqual([0, 1, 2])
  })

  it('ships a ceiling below a stock sshd MaxSessions', () => {
    expect(SSH_CHILD_CONCURRENCY).toBeLessThan(10)
    expect(SSH_CHILD_CONCURRENCY).toBeGreaterThan(1)
  })
})

// Polls are not the user's work. Measured 2026-12-26 on an 86-terminal SSH project whose master was
// at the host's MaxSessions: idle transcript polls kept all six slots busy and the queue ~40 deep,
// strictly FIFO, so the one command a person was waiting for — the probe and the save in front of a
// new node's launch line — sat ~9 s behind polls nobody was looking at.
describe('SshChildGate priority', () => {
  const args = childArgs(conn, '/cm/p1.sock', 'true')
  const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve() }
  /** Queue a child that records when it starts and finishes when told to. */
  function child(gate: SshChildGate, order: string[], name: string, priority?: 'interactive' | 'background') {
    const d = deferred()
    const done = gate.run(args, async () => { order.push(name); await d.promise }, priority)
    return { finish: async () => { d.resolve(); await done; await settle() } }
  }

  it('serves an interactive child before background ones that were already waiting', async () => {
    const gate = new SshChildGate(1)
    const order: string[] = []
    const held = child(gate, order, 'held')
    const poll1 = child(gate, order, 'poll1', 'background')
    const poll2 = child(gate, order, 'poll2', 'background')
    const user = child(gate, order, 'user')
    await settle()
    expect(order).toEqual(['held'])
    await held.finish()
    expect(order).toEqual(['held', 'user'])
    await user.finish()
    await poll1.finish()
    await poll2.finish()
    // Background keeps its own arrival order.
    expect(order).toEqual(['held', 'user', 'poll1', 'poll2'])
    expect(gate.inFlight('/cm/p1.sock')).toBe(0)
    expect(gate.queued('/cm/p1.sock')).toBe(0)
  })

  it('background children never fill the budget: slots stay free for interactive work', async () => {
    const gate = new SshChildGate(5) // background may hold 5 - reserve
    const order: string[] = []
    const polls = Array.from({ length: 6 }, (_, i) => child(gate, order, `poll${i}`, 'background'))
    await settle()
    const cap = 5 - SSH_CHILD_INTERACTIVE_RESERVE
    expect(order).toEqual(Array.from({ length: cap }, (_, i) => `poll${i}`))
    expect(gate.inFlight('/cm/p1.sock')).toBe(cap)
    expect(gate.queued('/cm/p1.sock')).toBe(6 - cap)
    // The person's command starts at once, although background work is queued.
    const user = child(gate, order, 'user')
    await settle()
    expect(order.at(-1)).toBe('user')
    // A finished poll hands its share to the next poll, not to a second one on top.
    await polls[0].finish()
    expect(order.at(-1)).toBe(`poll${cap}`)
    expect(gate.inFlight('/cm/p1.sock')).toBe(cap + 1)
    await user.finish()
    for (const p of polls.slice(1)) await p.finish()
    expect(order.length).toBe(7)
    expect(gate.inFlight('/cm/p1.sock')).toBe(0)
  })

  it('a budget too small to reserve anything still runs background work', async () => {
    const gate = new SshChildGate(1)
    const order: string[] = []
    const poll = child(gate, order, 'poll', 'background')
    await settle()
    expect(order).toEqual(['poll'])
    await poll.finish()
  })

  it('a background child that has waited out its bound keeps its place in arrival order', async () => {
    let now = 0
    const gate = new SshChildGate(1, { now: () => now })
    const order: string[] = []
    const held = child(gate, order, 'held')
    const poll = child(gate, order, 'poll', 'background')
    now = SSH_CHILD_BACKGROUND_MAX_WAIT_MS
    const late = child(gate, order, 'late-user')
    await held.finish()
    // Interactive work may overtake a poll, but not for ever: this one has waited its bound, and
    // it was here first.
    expect(order).toEqual(['held', 'poll'])
    await poll.finish()
    await late.finish()
    expect(order).toEqual(['held', 'poll', 'late-user'])
  })

  it('an interactive child that arrived BEFORE an aged background one still goes first', async () => {
    let now = 0
    const gate = new SshChildGate(1, { now: () => now })
    const order: string[] = []
    const held = child(gate, order, 'held')
    const user = child(gate, order, 'user')
    now = 1
    const poll = child(gate, order, 'poll', 'background')
    now = 60_000
    await held.finish()
    expect(order).toEqual(['held', 'user'])
    await user.finish()
    await poll.finish()
  })

  it('one tick short of the bound, interactive work still overtakes', async () => {
    let now = 0
    const gate = new SshChildGate(1, { now: () => now })
    const order: string[] = []
    const held = child(gate, order, 'held')
    const poll = child(gate, order, 'poll', 'background')
    now = SSH_CHILD_BACKGROUND_MAX_WAIT_MS - 1
    const user = child(gate, order, 'user')
    await held.finish()
    expect(order).toEqual(['held', 'user'])
    await user.finish()
    await poll.finish()
  })

  it('a background child that throws gives back its slot and its background share', async () => {
    const gate = new SshChildGate(3) // one background slot
    await expect(gate.run(args, async () => { throw new Error('spawn failed') }, 'background')).rejects.toThrow('spawn failed')
    expect(gate.inFlight('/cm/p1.sock')).toBe(0)
    const order: string[] = []
    const poll = child(gate, order, 'poll', 'background')
    await settle()
    expect(order).toEqual(['poll']) // the share was not leaked
    await poll.finish()
  })

  it('never exceeds the limit with both classes queued', async () => {
    const gate = new SshChildGate(4)
    let live = 0
    let peak = 0
    const gates = Array.from({ length: 20 }, () => deferred())
    const runs = gates.map((g, i) => gate.run(args, async () => {
      live++
      peak = Math.max(peak, live)
      await g.promise
      live--
    }, i % 2 ? 'background' : 'interactive'))
    await settle()
    for (const g of gates) { g.resolve(); await settle() }
    await Promise.all(runs)
    expect(peak).toBe(4)
    expect(gate.inFlight('/cm/p1.sock')).toBe(0)
    expect(gate.queued('/cm/p1.sock')).toBe(0)
  })

  it('ships a reserve that leaves background work most of the budget', () => {
    expect(SSH_CHILD_INTERACTIVE_RESERVE).toBeGreaterThanOrEqual(1)
    expect(SSH_CHILD_CONCURRENCY - SSH_CHILD_INTERACTIVE_RESERVE).toBeGreaterThanOrEqual(3)
  })
})
