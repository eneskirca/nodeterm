import { describe, expect, it } from 'vitest'
import { readClaudeScreen } from './claude-screen'

// The Windows session host's capture is a repaint of its emulator: the gap between two words is a
// cursor move (`CSI 1 C`), not a space, and the footer line ends in cursor moves and mode sets.
// Shape measured on Claude Code 2.1.332's folder-trust question in a live session-host pane
// (path reduced). Read with every escape stripped, it glued into `Entertoconfirm·Esctocancel`, no
// footer matched, and the dialog watch never saw a node stuck at the question.
const gap = (line: string): string => line.replace(/ /g, '\x1b[1C')
const CAPTURE = [
  'PS C:\\work> claude --permission-mode auto',
  '─'.repeat(77),
  gap(' Accessing workspace:'),
  gap(' C:\\work'),
  gap(' Quick safety check: Is this a project you created or one you trust?'),
  gap(" Claude Code'll be able to read, edit, and execute files here."),
  gap(' Security guide'),
  '\x1b[38;2;153;153;153m' + gap(' ❯ 1. No, exit') + '\x1b[0m',
  gap('   2. Yes, I trust this folder'),
  '\x1b[38;2;153;153;153m' + gap(' Enter to confirm · Esc to cancel') + '\x1b[3A\x1b[32D\x1b[0m\x1b[?2004h\x1b[?1004h'
].join('\r\n')

describe('readClaudeScreen: a session-host capture', () => {
  it('reads the trust question as a dialog when spaces are cursor moves', () => {
    const screen = readClaudeScreen(CAPTURE)
    expect(screen.kind).toBe('dialog')
    expect(screen.kind === 'dialog' && screen.text).toContain('Yes, I trust this folder')
  })

  it('turns a multi-column move into that many spaces', () => {
    const screen = readClaudeScreen(['x', '\x1b[2mEnter\x1b[1Cto\x1b[1Cconfirm\x1b[3C·\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel'].join('\n'))
    expect(screen.kind).toBe('dialog')
    expect(screen.kind === 'dialog' && screen.text).toContain('Enter to confirm   · Esc to cancel')
  })
})
