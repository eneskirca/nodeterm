// Issue #1480, the two core halves, on a fake pty and fake timers so each race has ONE outcome.
// (The same behaviour against a real tmux, real node-pty and a real xterm parser is
// test/acceptance/paste-framing.realtmux.test.ts.)
//
// 1. THE HOLD. A session id is minted inside `create()` and the client learns it from the ANSWER,
//    so until the answer it cannot be listening on `pty:data:<id>` — and an event with no listener
//    is dropped. `flush` runs on an 8 ms timer regardless, so an `await` between the spawn and the
//    answer (a warm reattach's stale-cwd probe) pushed tmux's attach output at nobody: the
//    alternate-screen switch, the first paint and `ESC[?2004h`, none of which tmux sends twice.
// 2. THE JOINER. A view that subscribes mid-stream never saw the stream enable bracketed paste;
//    `coAttachPaste` hands it the stream's current answer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { IPC } from '../shared/ipc'
import type { PtyCreateOptions, PtyCreateResult } from '../shared/types'

interface FakePty {
  emit: (data: string) => void
  exit: (code: number) => void
}
const spawned: FakePty[] = []

vi.mock('./session-host-backend', async () =>
  (await import('./__fixtures__/no-session-host')).noSessionHost()
)
vi.mock('node-pty', () => ({
  spawn: () => {
    let onData: ((d: string) => void) | undefined
    let onExit: ((e: { exitCode: number }) => void) | undefined
    spawned.push({ emit: (d) => onData?.(d), exit: (exitCode) => onExit?.({ exitCode }) })
    return {
      onData: (cb: (d: string) => void) => {
        onData = cb
      },
      onExit: (cb: (e: { exitCode: number }) => void) => {
        onExit = cb
      },
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      pid: 4321
    }
  }
}))
vi.mock('./pty-devices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pty-devices')>()),
  readPtyDevices: () => ({ ceiling: 511, inUse: 8 })
}))

const ESC = '\x1b'
/** What a tmux client is sent at attach, trimmed: alternate screen, a paint, bracketed paste. */
const ATTACH = `${ESC}[?1049h${ESC}[H${ESC}[2Jscreen${ESC}[?2004h`
const PASTE_ON = `${ESC}[?2004h`
const PASTE_OFF = `${ESC}[?2004l`
const ALICE = 1
const BOB = 2

let fake: FakePlatform

beforeEach(() => {
  spawned.length = 0
  fake = fakePlatform()
  initPlatform(fake)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  resetPlatformForTests()
})

type Internals = {
  tmuxPath: string
  tmuxSessionExists: (key: string) => Promise<boolean>
  paneCwdStale: (key: string) => Promise<boolean>
}

/** A tmux-backed manager. `warm`: the node's session already exists, so a create REATTACHES. */
async function tmuxManager(warm: boolean) {
  const { PtyManager } = await import('./pty-manager')
  const m = new PtyManager()
  m.registerIpc()
  const internals = m as unknown as Internals
  internals.tmuxPath = '/usr/bin/tmux'
  vi.spyOn(internals, 'tmuxSessionExists').mockResolvedValue(warm)
  vi.spyOn(m, 'captureForResync').mockResolvedValue('current screen')
  return { m, internals }
}

/** A manager with no tmux: every session is the plain-shell fallback. */
async function plainManager() {
  const { PtyManager } = await import('./pty-manager')
  const m = new PtyManager()
  m.registerIpc()
  vi.spyOn(m, 'captureForResync').mockResolvedValue('')
  return m
}

const create = (clientId: number, options: Partial<PtyCreateOptions> = {}) =>
  fake.handlers[IPC.ptyCreate](clientId, {
    cols: 80,
    rows: 24,
    persistKey: 'node-1',
    ...options
  }) as Promise<PtyCreateResult>

/** Every `pty:data` push so far, whoever it was for. Before the create answers, none can land. */
const dataPushes = (): string[] =>
  fake.sent.filter((s) => s.channel.startsWith('pty:data:')).map((s) => String(s.args[0]))
const dataFor = (sessionId: string): string =>
  fake.sent
    .filter((s) => s.channel === IPC.ptyData(sessionId))
    .map((s) => String(s.args[0]))
    .join('')

/** A stale-cwd probe that answers when the test says so — i.e. slower than the attach. */
function gatedProbe(internals: Internals): { answer: () => void } {
  let answer!: () => void
  vi.spyOn(internals, 'paneCwdStale').mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        answer = () => resolve(false)
      })
  )
  return { answer: () => answer() }
}

describe('a new tmux client streams nothing until its create has answered', () => {
  it('holds the attach output across the warm reattach probe, then delivers ALL of it, in order', async () => {
    const { internals } = await tmuxManager(true)
    const probe = gatedProbe(internals)
    let answered = false
    const pending = create(ALICE).then((r) => {
      answered = true
      return r
    })
    // The tmux client is up and attached while the probe is still out.
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    spawned[0].emit(ATTACH)
    spawned[0].emit('more output')
    // Far past the 8 ms flush timer: on the old code the whole attach chunk went out here, at a
    // client that does not know the session id yet.
    await vi.advanceTimersByTimeAsync(100)
    expect(answered).toBe(false)
    expect(dataPushes()).toEqual([])

    probe.answer()
    const res = await pending
    expect(res.fresh).toBe(false)
    // Still nothing in the same tick as the answer — the flush is armed, not run inline, so the
    // answer is posted first and the client is listening by the time the data arrives.
    expect(dataPushes()).toEqual([])
    await vi.advanceTimersByTimeAsync(10)
    expect(dataFor(res.sessionId)).toBe(ATTACH + 'more output')
  })

  it('streams normally afterwards (the hold is over, not stuck)', async () => {
    const { internals } = await tmuxManager(true)
    const probe = gatedProbe(internals)
    const pending = create(ALICE)
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    spawned[0].emit(ATTACH)
    probe.answer()
    const res = await pending
    await vi.advanceTimersByTimeAsync(10)
    spawned[0].emit('later')
    await vi.advanceTimersByTimeAsync(10)
    expect(dataFor(res.sessionId)).toBe(ATTACH + 'later')
  })

  it('releases the hold when the probe FAILS as well (a held session must never go silent)', async () => {
    const { internals } = await tmuxManager(true)
    let fail!: () => void
    vi.spyOn(internals, 'paneCwdStale').mockImplementation(
      () =>
        new Promise<boolean>((_resolve, reject) => {
          fail = () => reject(new Error('tmux went away'))
        })
    )
    const pending = create(ALICE)
    const settled = pending.then(
      () => 'answered',
      () => 'threw'
    )
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    spawned[0].emit(ATTACH)
    await vi.advanceTimersByTimeAsync(50)
    expect(dataPushes()).toEqual([])
    fail()
    expect(await settled).toBe('threw')
    // The create failed, but the session is still registered: its output must flow again.
    await vi.advanceTimersByTimeAsync(10)
    expect(dataPushes().join('')).toBe(ATTACH)
    spawned[0].emit('still alive')
    await vi.advanceTimersByTimeAsync(10)
    expect(dataPushes().join('')).toBe(ATTACH + 'still alive')
  })

  it('a client that exits during the hold still gets its last output out before the exit', async () => {
    const { internals } = await tmuxManager(true)
    const probe = gatedProbe(internals)
    const pending = create(ALICE)
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    spawned[0].emit('attach refused')
    spawned[0].exit(1)
    const order = fake.sent.map((s) => s.channel.split(':').slice(0, 2).join(':'))
    expect(order.indexOf('pty:data')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('pty:data')).toBeLessThan(order.indexOf('pty:exit'))
    probe.answer()
    await pending
    // …and the released hold arms nothing for a session that is gone.
    const before = fake.sent.length
    await vi.advanceTimersByTimeAsync(50)
    expect(fake.sent.length).toBe(before)
  })

  it('changes nothing for a FRESH spawn: no await follows it, so output flushes on the usual timer', async () => {
    await tmuxManager(false)
    const res = await create(ALICE)
    expect(res.fresh).toBe(true)
    spawned[0].emit('prompt$ ')
    expect(dataPushes()).toEqual([])
    await vi.advanceTimersByTimeAsync(10)
    expect(dataFor(res.sessionId)).toBe('prompt$ ')
  })

  it('does not hold a plain shell (nothing awaits after its spawn, and it is not a tmux client)', async () => {
    await plainManager()
    const res = await create(ALICE)
    spawned[0].emit('sh-5.2$ ')
    await vi.advanceTimersByTimeAsync(10)
    expect(dataFor(res.sessionId)).toBe('sh-5.2$ ')
  })
})

describe('a joiner is told whether the stream has bracketed paste on', () => {
  it('tmux: set on a joiner whose grid equals the pty (the screen-painted branch)', async () => {
    await tmuxManager(false)
    const a = await create(ALICE)
    spawned[0].emit(ATTACH)
    const b = await create(BOB)
    expect(b.sessionId).toBe(a.sessionId)
    expect(b.screen).toBe('current screen')
    expect(b.coAttachPaste).toBe(true)
  })

  it('tmux: set on a joiner that SHRINKS the pty too (a redraw re-sends no modes)', async () => {
    await tmuxManager(false)
    await create(ALICE, { cols: 120, rows: 40 })
    spawned[0].emit(ATTACH)
    const b = await create(BOB, { cols: 80, rows: 24 })
    expect(b.screen).toBeUndefined() // the resized branch
    expect(b.coAttachPaste).toBe(true)
  })

  it("the same client's second view (the kanban card modal) gets it", async () => {
    await tmuxManager(false)
    await create(ALICE)
    spawned[0].emit(ATTACH)
    const modal = await create(ALICE, { viewerId: 'modal-1' })
    expect(modal.coAttachPaste).toBe(true)
  })

  it('is NEVER set on a spawn — that client reads the enable off its own stream', async () => {
    await tmuxManager(false)
    const a = await create(ALICE)
    expect(a.coAttachPaste).toBeUndefined()
  })

  it('is absent while the stream has NOT enabled it (a joiner must not frame on a guess)', async () => {
    await tmuxManager(false)
    await create(ALICE)
    spawned[0].emit(`${ESC}[?1049h${ESC}[H${ESC}[2Jscreen`) // an attach with no paste enable
    const b = await create(BOB)
    expect(b.coAttachPaste).toBeUndefined()
  })

  it('reads the stream at ANSWER time: an enable that arrives during the capture still counts', async () => {
    const { m } = await tmuxManager(false)
    await create(ALICE)
    vi.spyOn(m, 'captureForResync').mockImplementation(async () => {
      spawned[0].emit(ATTACH) // the tmux client finishes attaching while the joiner's capture is out
      return 'current screen'
    })
    const b = await create(BOB)
    expect(b.coAttachPaste).toBe(true)
  })

  describe('a plain shell: the stream is the app, so the answer follows the app', () => {
    it('set while the shell has it on, absent once it turned it off', async () => {
      await plainManager()
      await create(ALICE)
      spawned[0].emit(`${PASTE_ON}$ `) // a prompt: readline asks for bracketed paste
      expect((await create(BOB)).coAttachPaste).toBe(true)
      spawned[0].emit(`cat${PASTE_OFF}\r\n`) // a command runs: readline turns it off again
      expect((await create(ALICE, { viewerId: 'modal-1' })).coAttachPaste).toBeUndefined()
    })

    it('absent for a shell that never asked — its joiner pastes unframed, as it always has', async () => {
      await plainManager()
      await create(ALICE)
      spawned[0].emit('$ ')
      expect((await create(BOB)).coAttachPaste).toBeUndefined()
    })
  })
})
