// The tracker's whole claim is "the mode a terminal attached from the first byte would hold", so
// the judge is the real xterm.js parser, not a table written from memory: every stream below is
// fed to both and the two answers must agree — whole, and at EVERY two-chunk split, because pty
// output is cut at arbitrary byte boundaries.
import { describe, it, expect } from 'vitest'
import { Terminal } from '@xterm/headless'
import { PasteModeTracker } from './paste-mode-tracker'

const ESC = '\x1b'
const ON = `${ESC}[?2004h`
const OFF = `${ESC}[?2004l`

async function xtermSays(chunks: string[]): Promise<boolean> {
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  for (const chunk of chunks) await new Promise<void>((done) => term.write(chunk, done))
  const mode = term.modes.bracketedPasteMode
  term.dispose()
  return mode
}

function trackerSays(chunks: string[]): boolean {
  const tracker = new PasteModeTracker()
  for (const chunk of chunks) tracker.note(chunk)
  return tracker.enabled
}

/** What tmux 3.4 writes to a client at attach (measured), trimmed to the mode-setting part. */
const TMUX_ATTACH = `${ESC}[?1049h${ESC}[22;0;0t${ESC}(B${ESC}[m${ESC}[?1l${ESC}>${ESC}[H${ESC}[2J${ESC}[?12l${ESC}[?25h${ESC}[?1000l${ESC}[?1002l${ESC}[?1003l${ESC}[?1006l${ESC}[?1005l${ESC}[?2004h${ESC}[?1004h`

const STREAMS: Record<string, string> = {
  'nothing at all': 'plain output\r\nno escapes',
  'colour but no mode': `${ESC}[31mred${ESC}[0m`,
  'a plain enable': ON,
  'enable then disable': ON + OFF,
  'disable then enable': OFF + ON,
  'a shell prompt cycle (enable, run, disable, prompt, enable)': `${ON}$ ls${OFF}\r\nfile\r\n${ON}$ `,
  'a multiplexer attach': TMUX_ATTACH,
  'enabled inside a combined DECSET': `${ESC}[?1049;2004h`,
  'disabled inside a combined DECRST': `${ON}${ESC}[?25;2004l`,
  'a leading zero in the parameter': `${ESC}[?02004h`,
  'a sub-parameter on 2004': `${ESC}[?2004:1h`,
  'a full reset (RIS) clears it': `${ON}${ESC}c`,
  'a soft reset (DECSTR) clears it': `${ON}${ESC}[!p`,
  'an alternate-screen round trip leaves it alone': `${ON}${ESC}[?1049h${ESC}[?1049l`,
  'a NON-private CSI 2004 h is a different mode': `${ESC}[2004h`,
  'another private mode whose number only contains 2004': `${ESC}[?12004h`,
  'the digits in ordinary text': 'order 2004 shipped',
  'enable after a long run of output': 'x'.repeat(500) + ON,
  'disable after a long run of output': ON + 'x'.repeat(500) + OFF
}

describe('PasteModeTracker agrees with the real xterm.js parser', () => {
  for (const [name, stream] of Object.entries(STREAMS)) {
    it(`${name} — whole, and at every two-chunk split`, async () => {
      const expected = await xtermSays([stream])
      expect(trackerSays([stream]), 'fed whole').toBe(expected)
      for (let cut = 1; cut < stream.length; cut++) {
        const chunks = [stream.slice(0, cut), stream.slice(cut)]
        // The split cannot change what the stream means, to the parser or to us.
        expect(trackerSays(chunks), `split at ${cut}: ${JSON.stringify(chunks)}`).toBe(expected)
      }
    })
  }

  it('the table is not all one answer (a tracker stuck on either value would fail)', async () => {
    const answers = await Promise.all(Object.values(STREAMS).map((s) => xtermSays([s])))
    expect(answers).toContain(true)
    expect(answers).toContain(false)
  })

  it('a sequence fed one byte at a time still lands', () => {
    expect(trackerSays([...TMUX_ATTACH])).toBe(true)
    expect(trackerSays([...(ON + OFF)])).toBe(false)
  })

  it('starts off, and keeps the last word across many chunks', () => {
    const tracker = new PasteModeTracker()
    expect(tracker.enabled).toBe(false)
    tracker.note(ON)
    tracker.note('output\r\n'.repeat(50))
    expect(tracker.enabled).toBe(true)
    tracker.note(OFF)
    tracker.note(`${ESC}[32mgreen${ESC}[0m`)
    expect(tracker.enabled).toBe(false)
  })
})
