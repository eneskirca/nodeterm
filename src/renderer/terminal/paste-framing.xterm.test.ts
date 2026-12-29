// @vitest-environment jsdom
// Issue #1480 against the REAL browser build of xterm (the one the app ships), not a stand-in.
//
// The fix rests on one fact about xterm: EVERY user paste leaves through a single function, which
// frames the text only while the emulator's own `bracketedPasteMode` is set. That is what makes
// "put the mode right" a complete fix for the paste chord, the context menu, a dropped file's path
// and the image-paste confirm (`term.paste`) at once, in the canvas node and the card modal alike.
// If an xterm upgrade ever moves the decision, this file fails rather than the fix going quietly
// inert. It also runs the two renderer halves — `coAttachModesSeq` for a joiner and
// `repaintResync` for a backlog redraw — through that real paste path.
import { afterEach, describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { CO_ATTACH_PASTE_SEQ, coAttachModesSeq, repaintResync } from './terminal-config'

const ESC = '\x1b'
const PASTED = 'first line\nsecond line\r\nthird line'
const BARE = 'first line\rsecond line\rthird line'
const FRAMED = `${ESC}[200~${BARE}${ESC}[201~`

// The hosts are removed and the terminals left to the collector, as in the other real-xterm
// suites: xterm's viewport still has an animation frame queued, and disposing under it throws.
const hosts: HTMLDivElement[] = []
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove()
})

/** A mounted terminal and everything it sends towards the pty (`onData`, the keyboard path). */
function open(): { term: Terminal; sent: string[] } {
  ;(window as unknown as { matchMedia?: unknown }).matchMedia ??= () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {}
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  hosts.push(host)
  const term = new Terminal({ cols: 80, rows: 24 })
  term.open(host)
  const sent: string[] = []
  term.onData((d) => sent.push(d))
  return { term, sent }
}

const write = (t: Terminal, data: string): Promise<void> => new Promise((r) => t.write(data, r))
const parsed = (t: Terminal): Promise<void> => write(t, '')

/** ⌘V / Ctrl+V / the context menu's Paste: the browser hands the text to xterm's own listener. */
function pasteEvent(t: Terminal, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text/plain' ? text : '') }
  })
  t.textarea!.dispatchEvent(event)
}

describe('xterm frames a paste from its own mode, on every path a user paste takes', () => {
  it('a fresh emulator pastes UNFRAMED: bare CRs, one Enter per line (the reported symptom)', () => {
    const { term, sent } = open()
    term.paste(PASTED)
    pasteEvent(term, PASTED)
    expect(sent).toEqual([BARE, BARE])
  })

  it('once the stream enabled bracketed paste, `term.paste` and the paste event both frame', async () => {
    const { term, sent } = open()
    await write(term, `${ESC}[?2004h`)
    term.paste(PASTED) // a dropped or pasted file's path, the image-paste confirm
    pasteEvent(term, PASTED) // the paste chord, the Edit menu, the context menu
    expect(sent).toEqual([FRAMED, FRAMED])
  })
})

describe('a joiner (a fresh emulator that subscribed mid-stream)', () => {
  it('frames once it has been told the stream has bracketed paste on', async () => {
    const { term, sent } = open()
    await write(term, coAttachModesSeq({ coAttachMouse: true, coAttachPaste: true }))
    pasteEvent(term, PASTED)
    expect(sent).toEqual([FRAMED])
    expect(term.modes.mouseTrackingMode).not.toBe('none') // the mouse half is untouched
  })

  it('does NOT frame when core did not say so (the app never asked)', async () => {
    const { term, sent } = open()
    await write(term, coAttachModesSeq({ coAttachMouse: true }))
    pasteEvent(term, PASTED)
    expect(sent).toEqual([BARE])
  })
})

describe('a backlog resync (`repaintResync`: reset + repaint) on the real emulator', () => {
  it('CONTROL: a bare reset() forgets the mode — this is what the repaint used to leave behind', async () => {
    const { term, sent } = open()
    await write(term, CO_ATTACH_PASTE_SEQ)
    term.reset()
    term.paste(PASTED)
    expect(sent).toEqual([BARE])
  })

  it('keeps framing across the repaint, for a tmux client and for any other session', async () => {
    for (const tmuxClient of [true, false]) {
      const { term, sent } = open()
      await write(term, CO_ATTACH_PASTE_SEQ)
      repaintResync(term, 'screen line 1\nscreen line 2', () => true, tmuxClient)
      await parsed(term) // the reset rides a write callback …
      await parsed(term) // … and queues the writes that follow it
      pasteEvent(term, PASTED)
      expect(sent, `tmuxClient=${tmuxClient}`).toEqual([FRAMED])
    }
  })

  it('does not START framing where the stream never enabled it (a plain shell must not see a frame)', async () => {
    for (const tmuxClient of [true, false]) {
      const { term, sent } = open()
      repaintResync(term, 'screen line 1\nscreen line 2', () => true, tmuxClient)
      await parsed(term)
      await parsed(term)
      pasteEvent(term, PASTED)
      expect(sent, `tmuxClient=${tmuxClient}`).toEqual([BARE])
    }
  })
})
