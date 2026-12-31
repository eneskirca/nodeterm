import { describe, expect, it } from 'vitest'
import { readClaudeScreen } from './claude-screen'

// MEASURED on Claude Code 2.1.358 (tmux `capture-pane -p`, a scratch config, paths reduced): the
// folder-trust question, and the form it takes in a git worktree of a repository Claude does not
// trust yet. Both end in a LOWER-CASE key-hint footer. The reader matched only the capitalized
// footer of 2.1.283 to 2.1.332, so both read as `no-prompt` and the dialog watch
// (core/agents/dialog-watch.ts) raised nothing for a node standing at the question.
const RULE = '─'.repeat(110)
const TRUST_FOLDER = [
  RULE,
  ' Trust this folder?',
  '',
  ' /work/repo',
  '',
  ' Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions',
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  ' enter to confirm · esc to cancel',
  ''
].join('\n')
const TRUST_REPOSITORY = [
  RULE,
  ' Trust this repository?',
  ' /work/repo',
  ' Opened from /work/repo-wt',
  ' Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions',
  ' ❯ No, exit',
  '   Yes, I trust this repository',
  ' enter to confirm · esc to cancel'
].join('\n')
// The same CLI at its input box, working: the spinner's own lower-case hint is not a footer.
const WORKING = [
  ' ▐▛███▛█   Claude Code v2.1.358',
  '',
  '✻ Working… (12s · esc to interrupt)',
  '',
  RULE,
  '❯ ',
  RULE,
  '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents'
].join('\n')

describe('readClaudeScreen: the lower-case footer of Claude Code 2.1.358', () => {
  it('reads the folder-trust question as a dialog', () => {
    const screen = readClaudeScreen(TRUST_FOLDER)
    expect(screen.kind).toBe('dialog')
    expect(screen.kind === 'dialog' && screen.text).toContain('Yes, I trust this folder')
  })

  it('reads the worktree form ("Trust this repository?") as a dialog', () => {
    const screen = readClaudeScreen(TRUST_REPOSITORY)
    expect(screen.kind).toBe('dialog')
    expect(screen.kind === 'dialog' && screen.text).toContain('Opened from /work/repo-wt')
  })

  it('still reads the working spinner over an input box as the prompt', () => {
    expect(readClaudeScreen(WORKING).kind).toBe('prompt')
  })

  it('reads a lower-case footer that only closes a dialog ("esc to cancel")', () => {
    const picker = [RULE, ' Select model', ' ❯ Default', '   Other', ' ↑/↓ to navigate · esc to cancel'].join('\n')
    expect(readClaudeScreen(picker).kind).toBe('dialog')
  })
})
