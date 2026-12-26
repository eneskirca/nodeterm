// What a pty's OUTPUT STREAM has told its terminal about bracketed paste (DECSET 2004) — issue #1480.
//
// WHY CORE KEEPS IT. An emulator frames a paste (`ESC[200~ … ESC[201~`) only while ITS OWN copy of
// this mode is on, and it learns the mode from the stream. A view that subscribes mid-stream — the
// kanban card modal, a second window, a reloaded renderer — starts with a fresh emulator that never
// saw the enable, and nothing re-sends it: tmux writes `ESC[?2004h` to a client ONCE, at attach.
// That view then pasted raw text, and every newline in it was an Enter. Core is the one place that
// sees every byte of the stream from the first, so it keeps the answer and hands it to a joiner
// (`PtyCreateResult.coAttachPaste`).
//
// WHAT IT IS NOT. This is the mode of the CLIENT side of the pty, not "the app in the pane asked
// for bracketed paste". Behind a tmux or Zellij client it is the multiplexer's own constant (on
// from attach, whatever the pane runs) and the multiplexer decides whether the frame reaches the
// pane; on a plain shell it is the shell's own request. Either way it is exactly what a terminal
// attached from the first byte would hold, which is all a second terminal needs to match. For the
// pane's real state, programmatic writes still ask tmux itself (`paste-buffer -p`) — see CLAUDE.md,
// "We have our own VT emulator".
//
// It follows the sequences that change the mode in xterm.js (measured against the real parser in
// paste-mode-tracker.test.ts): `CSI ? Pm h` / `CSI ? Pm l` with 2004 among the parameters, and the
// two resets that clear every private mode, RIS (`ESC c`) and DECSTR (`CSI ! p`). A sequence split
// across two chunks is carried over. Anything more exotic (an 8-bit CSI, a sequence with a control
// character inside it) is not followed: the answer then stays what it was, and the next ordinary
// enable/disable — a shell writes one around every prompt — puts it right.

const ESC = '\x1b'
const BRACKETED_PASTE = 2004
/** How much of a chunk's end can be an unfinished sequence worth carrying (a DECSET is ~8 bytes). */
const CARRY_WINDOW = 32

// eslint-disable-next-line no-control-regex -- matching terminal control sequences is the job
const MODE_SEQUENCE = /\x1b(?:c|\[!p|\[\?([0-9;:]*)([hl]))/g
// eslint-disable-next-line no-control-regex -- matching terminal control sequences is the job
const OPEN_SEQUENCE_AT_END = /\x1b(?:\[(?:!|\?[0-9;:]*)?)?$/

/** Is `2004` one of the parameters of a `CSI ? Pm h|l`? (`2004:1` is 2004 with a sub-parameter.) */
function namesBracketedPaste(params: string): boolean {
  for (const param of params.split(';')) {
    if (Number.parseInt(param, 10) === BRACKETED_PASTE) return true
  }
  return false
}

export class PasteModeTracker {
  private on = false
  /** An unfinished escape sequence from the end of the previous chunk, '' when there is none. */
  private carry = ''

  /** Bracketed paste is enabled on the client side of this stream right now. */
  get enabled(): boolean {
    return this.on
  }

  /** Feed one chunk of pty output, in order. Cheap for the chunks that cannot matter. */
  note(data: string): void {
    let text = data
    if (this.carry) {
      text = this.carry + data
      this.carry = ''
    } else if (data.indexOf(ESC) === -1) {
      return
    }
    if (text.includes('2004') || text.includes(`${ESC}c`) || text.includes(`${ESC}[!p`)) {
      MODE_SEQUENCE.lastIndex = 0
      for (let m = MODE_SEQUENCE.exec(text); m; m = MODE_SEQUENCE.exec(text)) {
        if (m[2] === undefined) this.on = false // RIS / DECSTR: every private mode is cleared
        else if (namesBracketedPaste(m[1])) this.on = m[2] === 'h'
      }
    }
    const open = OPEN_SEQUENCE_AT_END.exec(
      text.length > CARRY_WINDOW ? text.slice(-CARRY_WINDOW) : text
    )
    if (open) this.carry = open[0]
  }
}
