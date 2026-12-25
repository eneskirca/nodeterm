// ISSUE #1480 — a multi-line paste must reach the app in the pane FRAMED, whichever view pasted it.
//
// THE CHAIN, ALL OF IT REAL: a real tmux server, a real `PtyManager` attaching real tmux clients
// through the real node-pty, and a real xterm.js parser per viewer, seeded and repainted by the
// renderer's own helpers (`coAttachModesSeq`, `repaintResync`). Cross-layer on purpose, which is
// why it lives here: what core sends and what the renderer writes into its emulator have to agree,
// and production layering forbids either side importing the other.
//
// WHAT JUDGES. Not the emulator's mode flag and not a tmux format: the pane runs a program that
// puts its tty in raw mode and appends every byte it receives to a file. A paste either arrives
// between `ESC[200~` and `ESC[201~` or its newlines arrive as bare CRs — which is what an agent CLI
// reads as "Enter", the reported symptom.
//
// HOW A VIEWER IS MODELLED. Exactly the two rules the bug lives between:
//  - Delivery: core pushes `pty:data:<sid>` to a client whether or not anything listens, and an
//    event with no listener is DROPPED (Electron IPC and the WebSocket bridge both). A view can
//    only listen once `create()` has answered with the session id. `Wire` below implements that and
//    counts what was dropped.
//  - Paste: xterm frames a paste only while ITS OWN `bracketedPasteMode` is set (`pasteAsXterm` —
//    the rule is pinned against the real browser build in
//    src/renderer/terminal/paste-framing.xterm.test.ts).
//
// WHERE IT BINDS. `PtyManager` hardcodes `-L node-terminal` (TMUX_SOCKET), so that is the name this
// suite must use; `test/setup/tmux-sandbox.ts` re-points `TMUX_TMPDIR` for the whole run and the
// `beforeAll` below REFUSES to run unless that sandbox is in effect (issue #629). Its sessions are
// per-run unique and killed by exact target, never `kill-server`. Allowlisted in
// tmux-socket-isolation.guard.test.ts with that reason.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { chmodSync, existsSync, promises as fs, readFileSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { Terminal } from '@xterm/headless'
import { initPlatform, resetPlatformForTests } from '../../src/core/platform'
import { fakePlatform } from '../../src/core/platform-fake'
import { TMUX_SOCKET, sessionName } from '../../src/core/tmux-naming'
import { SANDBOX_ENV, tmuxSocketPath } from '../../src/core/tmux-test-socket'
import { DEFAULT_SETTINGS, type PtyCreateResult } from '../../src/shared/types'
import { IPC } from '../../src/shared/ipc'
import { stripTrailingNewline, toXtermText } from '../../src/shared/capture-paint'
import {
  CO_ATTACH_ALT_SCREEN_SEQ,
  coAttachModesSeq,
  repaintResync
} from '../../src/renderer/terminal/terminal-config'

const run = promisify(execFile)
const TMUX =
  ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => existsSync(p)) ?? null
/** The real node-pty, built for THIS Node. A checkout that only has the Electron build skips. */
const NODE_PTY_LOADS = await import('node-pty').then(
  (m) => typeof m.spawn === 'function',
  () => false
)

vi.mock('../../src/core/session-host-backend', async () =>
  (await import('../../src/core/__fixtures__/no-session-host')).noSessionHost()
)

const ESC = '\x1b'
const START = `${ESC}[200~`
const END = `${ESC}[201~`
const PASTED = 'first line\nsecond line\nthird line'
/** What the app must receive: ONE framed paste, its newlines as CRs inside the frame. */
const FRAMED = `${START}first line\rsecond line\rthird line${END}`
/** The reported symptom: no frame, so every CR is an Enter to the app. */
const UNFRAMED = 'first line\rsecond line\rthird line'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** One listener table per client, and a count of what reached nobody. */
class Wire {
  private listeners = new Map<string, Set<(data: string) => void>>()
  dropped: Array<{ channel: string; bytes: number }> = []
  private key = (client: number, channel: string): string => `${client} ${channel}`
  send(client: number, channel: string, data: unknown): void {
    const set = this.listeners.get(this.key(client, channel))
    if (!set || set.size === 0) {
      if (channel.startsWith('pty:data:')) this.dropped.push({ channel, bytes: String(data).length })
      return
    }
    for (const fn of [...set]) fn(String(data))
  }
  on(client: number, channel: string, fn: (data: string) => void): () => void {
    const key = this.key(client, channel)
    const set = this.listeners.get(key) ?? new Set()
    set.add(fn)
    this.listeners.set(key, set)
    return () => set.delete(fn)
  }
  droppedFor(sessionId: string): number {
    return this.dropped
      .filter((d) => d.channel === IPC.ptyData(sessionId))
      .reduce((n, d) => n + d.bytes, 0)
  }
}

/** xterm's own paste rule (browser/Clipboard.ts): CRLF/LF → CR, framed only when the mode is on. */
function pasteAsXterm(term: Terminal, text: string): string {
  const prepared = text.replace(/\r?\n/g, '\r')
  return term.modes.bracketedPasteMode ? START + prepared + END : prepared
}

const parsed = (term: Terminal): Promise<void> => new Promise((done) => term.write('', done))

describe.skipIf(!TMUX || !NODE_PTY_LOADS || process.platform === 'win32')(
  'issue #1480 — a paste is framed for every view of a session',
  { timeout: 30_000 },
  () => {
    const base = `pf${process.pid}${Date.now().toString(36)}`
    const keys: string[] = []
    let n = 0
    let dir: string
    let recorder: string
    let wire: Wire
    let manager: import('../../src/core/pty-manager').PtyManager
    const viewers: Viewer[] = []

    const tmux = (args: string[]) => run(TMUX!, ['-L', TMUX_SOCKET, ...args], { encoding: 'utf8' })

    /** One view of a node: an emulator, subscribed and seeded the way the renderer does it. */
    class Viewer {
      readonly term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
      result!: PtyCreateResult
      private off: (() => void) | undefined
      /** The core this view talks to — the plain-shell cases swap `manager` for one without tmux. */
      private core!: typeof manager
      constructor(
        readonly client: number,
        readonly viewerId?: string
      ) {
        viewers.push(this)
      }
      async open(key: string, extra: Record<string, unknown> = {}): Promise<PtyCreateResult> {
        this.core = manager
        const res = await this.core.create(this.client, {
          cols: 80,
          rows: 24,
          cwd: dir,
          persistKey: key,
          ...(this.viewerId ? { viewerId: this.viewerId } : {}),
          ...extra
        })
        this.result = res
        // The renderer's order (TerminalNode / ModalTerminal): listen the moment create() answers …
        this.off = wire.on(this.client, IPC.ptyData(res.sessionId), (d) => this.term.write(d))
        // … then seed a joiner: alternate buffer, the captured screen, the modes it missed.
        if (res.coAttachAltScreen) this.term.write(CO_ATTACH_ALT_SCREEN_SEQ)
        if (res.screen) this.term.write(`${ESC}[0m` + toXtermText(stripTrailingNewline(res.screen)))
        this.term.write(coAttachModesSeq(res))
        return res
      }
      /** ⌘V / Ctrl+V / `term.paste()`: every user paste leaves through xterm's one rule. */
      async paste(text: string): Promise<void> {
        await parsed(this.term)
        this.core.write(this.client, this.result.sessionId, pasteAsXterm(this.term, text))
      }
      /** The page went away without a goodbye (a reload): its listeners are gone, core's view of
       *  the client is not. */
      forget(): void {
        this.off?.()
        this.off = undefined
      }
      close(): void {
        this.forget()
        if (this.result?.sessionId) this.core.kill(this.client, this.result.sessionId, this.viewerId)
        this.term.dispose()
      }
    }

    /** A live tmux session for a new node id whose pane records its raw input. */
    async function recorderSession(kind: 'aware' | 'unaware'): Promise<{ key: string; out: string }> {
      const key = `${base}n${n++}`
      keys.push(key)
      const out = path.join(dir, `${key}.bytes`)
      await tmux(['new-session', '-d', '-s', sessionName(key), '-x', '80', '-y', '24', `${recorder} ${out} ${kind}`])
      await vi.waitFor(() => expect(existsSync(`${out}.ready`)).toBe(true), { timeout: 10_000 })
      return { key, out }
    }
    const received = (out: string): string => (existsSync(out) ? readFileSync(out, 'latin1') : '')
    /** The view's emulator has parsed the stream's bracketed-paste enable (tmux's, at attach, or
     *  the app's own on a plain shell). Every "second view" case waits for this on the FIRST view,
     *  so the second one really does subscribe after the enable went by — which is the scenario. */
    const sawTheEnable = (view: Viewer): Promise<void> =>
      vi.waitFor(
        async () => {
          await parsed(view.term)
          expect(view.term.modes.bracketedPasteMode).toBe(true)
        },
        { timeout: 10_000, interval: 25 }
      )
    const receives = (out: string, bytes: string): Promise<void> =>
      vi.waitFor(() => expect(received(out)).toBe(bytes), { timeout: 4_000, interval: 50 })

    beforeAll(async () => {
      // The socket NAME is the live one; only `TMUX_TMPDIR` keeps it off the live SERVER (issue #629).
      const sandbox = process.env[SANDBOX_ENV]
      expect(sandbox, 'tmux sandbox not in effect — see test/setup/tmux-sandbox.ts').toBeTruthy()
      expect(process.env.TMUX_TMPDIR).toBe(sandbox)
      expect(tmuxSocketPath(sandbox!, process.getuid?.() ?? 0, TMUX_SOCKET)).not.toBe(
        tmuxSocketPath('/tmp', process.getuid?.() ?? 0, TMUX_SOCKET)
      )
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-pf-'))
      // Raw mode matters: a cooked tty rewrites CR to NL on input and would hide the frame's shape.
      recorder = path.join(dir, 'recorder')
      writeFileSync(
        recorder,
        [
          '#!/bin/sh',
          'stty raw -echo',
          // "aware": request bracketed paste (DECSET 2004), the way an agent CLI does at startup.
          '[ "$2" = aware ] && printf \'\\033[?2004h\'',
          'touch "$1.ready"',
          'exec cat > "$1"'
        ].join('\n') + '\n'
      )
      chmodSync(recorder, 0o755)
      wire = new Wire()
      initPlatform(
        fakePlatform({
          userDataDir: dir,
          sendTo: (to, channel, ...args) => wire.send(to as number, channel, args[0])
        })
      )
      const { PtyManager } = await import('../../src/core/pty-manager')
      manager = new PtyManager()
      manager.init(() => DEFAULT_SETTINGS)
    })

    afterEach(() => {
      vi.restoreAllMocks()
      for (const v of viewers.splice(0)) v.close()
    })

    afterAll(async () => {
      for (const key of keys) {
        try {
          await tmux(['kill-session', '-t', `=${sessionName(key)}`])
        } catch {
          /* already gone */
        }
      }
      resetPlatformForTests()
      if (dir) await fs.rm(dir, { recursive: true, force: true })
    })

    /** Make the warm reattach's stale-cwd probe outlast the attach. Unprovoked that is rare and
     *  load-dependent (observed once in the first 12 reattaches measured on this suite's host, not
     *  in ~200 after). The probe is real work in production (a tmux subprocess); only its duration
     *  is fixed here, so the race has one outcome. */
    function slowStaleCwdProbe(): void {
      vi.spyOn(
        manager as unknown as { paneCwdStale: (key: string) => Promise<boolean> },
        'paneCwdStale'
      ).mockImplementation(async () => {
        await sleep(300)
        return false
      })
    }

    it('a warm reattach loses none of the attach bytes to a renderer that is not listening yet', async () => {
      const { key, out } = await recorderSession('aware')
      slowStaleCwdProbe()
      const view = new Viewer(1)
      const res = await view.open(key)
      expect(res.fresh).toBe(false) // a warm reattach: the path a remount, a revive and a restart take
      // tmux enables bracketed paste on its client once, at attach. It has to ARRIVE.
      await sawTheEnable(view)
      // Nothing was pushed at a client that could not yet know the session id.
      expect(wire.droppedFor(res.sessionId)).toBe(0)
      // The same bytes carry the alternate-screen switch, which is how this used to show up too.
      expect(view.term.buffer.active.type).toBe('alternate')
      await view.paste(PASTED)
      await receives(out, FRAMED)
    })

    it('a second view of the same node (the kanban card modal) pastes framed', async () => {
      const { key, out } = await recorderSession('aware')
      const canvas = new Viewer(1)
      await canvas.open(key)
      await sawTheEnable(canvas)
      const modal = new Viewer(1, 'modal-a')
      const joined = await modal.open(key)
      // It JOINED the canvas node's tmux client — tmux sent it no attach bytes of its own.
      expect(joined.sessionId).toBe(canvas.result.sessionId)
      expect(joined.coAttachPaste).toBe(true)
      await modal.paste(PASTED)
      await receives(out, FRAMED)
    })

    it('a reloaded page (the same client re-joining its own live session) pastes framed', async () => {
      const { key, out } = await recorderSession('aware')
      const before = new Viewer(1)
      await before.open(key)
      await sawTheEnable(before)
      before.forget() // the old page's listeners are gone; core still holds the tmux client
      const after = new Viewer(1)
      const rejoined = await after.open(key)
      expect(rejoined.sessionId).toBe(before.result.sessionId)
      expect(rejoined.coAttachPaste).toBe(true)
      await after.paste(PASTED)
      await receives(out, FRAMED)
    })

    it('another client co-attaching (a second window, a teammate) pastes framed', async () => {
      const { key, out } = await recorderSession('aware')
      const owner = new Viewer(1)
      await owner.open(key)
      await sawTheEnable(owner)
      const peer = new Viewer(2)
      expect((await peer.open(key)).coAttachPaste).toBe(true)
      await peer.paste(PASTED)
      await receives(out, FRAMED)
    })

    it('a backlog resync (reset + repaint) does not turn framing off', async () => {
      const { key, out } = await recorderSession('aware')
      const view = new Viewer(1)
      const res = await view.open(key)
      await sawTheEnable(view)
      const screen = await manager.captureForResync(res.sessionId)
      expect(screen).not.toBe('')
      // What a `pty:resync` does in TerminalNode, on the real parser.
      repaintResync(view.term, screen, () => true, res.tmuxClient === true)
      await view.paste(PASTED)
      await receives(out, FRAMED)
    })

    it('never frames for a pane that did not ask — tmux strips the frame, on every one of those paths', async () => {
      const { key, out } = await recorderSession('unaware')
      slowStaleCwdProbe()
      const canvas = new Viewer(1)
      const res = await canvas.open(key)
      // The emulators DO frame here (tmux's client-side enable has nothing to do with the pane) …
      await sawTheEnable(canvas)
      await canvas.paste('a\nb')
      await receives(out, 'a\rb')
      const modal = new Viewer(1, 'modal-b')
      expect((await modal.open(key)).coAttachPaste).toBe(true)
      await modal.paste('c\nd')
      await receives(out, 'a\rbc\rd')
      repaintResync(canvas.term, await manager.captureForResync(res.sessionId), () => true, true)
      await canvas.paste('e\nf')
      await receives(out, 'a\rbc\rde\rf')
      // … and tmux, which knows this pane never asked, lets none of the three frames through.
      expect(received(out)).not.toContain(ESC)
    })

    describe('a plain shell (no tmux): the pty IS the app, so only the app can ask', () => {
      let plain: import('../../src/core/pty-manager').PtyManager
      let saved: typeof manager

      beforeAll(async () => {
        const { PtyManager } = await import('../../src/core/pty-manager')
        // Never `init()`ed, so it has no tmux path: every session is the plain-shell fallback.
        plain = new PtyManager()
      })
      /** A plain-shell session whose "shell" is the recorder. */
      function plainRecorder(kind: 'aware' | 'unaware'): { key: string; out: string; extra: object } {
        const key = `${base}p${n++}`
        const out = path.join(dir, `${key}.bytes`)
        return { key, out, extra: { shell: recorder, shellArgs: [out, kind] } }
      }
      const swap = (): void => {
        saved = manager
        manager = plain
      }
      afterEach(() => {
        if (saved) manager = saved
      })

      it('a joiner frames when the app itself enabled bracketed paste', async () => {
        swap()
        const { key, out, extra } = plainRecorder('aware')
        const first = new Viewer(1)
        const spawned = await first.open(key, extra)
        expect(spawned.tmuxClient).toBeUndefined() // really the fallback
        await vi.waitFor(() => expect(existsSync(`${out}.ready`)).toBe(true), { timeout: 10_000 })
        await sawTheEnable(first) // the app's own request, read off the stream
        const second = new Viewer(1, 'modal-c')
        const joined = await second.open(key, extra)
        expect(joined.sessionId).toBe(spawned.sessionId)
        expect(joined.coAttachPaste).toBe(true)
        await second.paste(PASTED)
        await receives(out, FRAMED)
      })

      it('NO view frames when the app did not ask — nothing sits in between to strip a frame', async () => {
        swap()
        const { key, out, extra } = plainRecorder('unaware')
        const first = new Viewer(1)
        const spawned = await first.open(key, extra)
        await vi.waitFor(() => expect(existsSync(`${out}.ready`)).toBe(true), { timeout: 10_000 })
        const second = new Viewer(1, 'modal-d')
        const joined = await second.open(key, extra)
        expect(joined.sessionId).toBe(spawned.sessionId)
        expect(joined.coAttachPaste).toBeUndefined()
        await first.paste('a\nb')
        await second.paste('c\nd')
        await receives(out, 'a\rbc\rd')
        expect(received(out)).not.toContain(ESC)
      })
    })

    it('CONTROL: an emulator that missed the enable pastes the reported symptom', async () => {
      // The judge can see the bug: same pane, same tmux client, a fresh parser that was told nothing.
      const { key, out } = await recorderSession('aware')
      const view = new Viewer(1)
      await view.open(key)
      const blind = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
      manager.write(1, view.result.sessionId, pasteAsXterm(blind, PASTED))
      blind.dispose()
      await receives(out, UNFRAMED)
    })
  }
)
