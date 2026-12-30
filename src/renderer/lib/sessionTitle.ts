/**
 * The status glyph an agent CLI animates in front of its terminal title while it works: Claude Code
 * cycles `◐ name` / `◑ name` and rests on `✳ name`, and Braille dots are the other common spinner.
 * Only these known frames are listed, so a title that starts with an emoji of its own keeps it.
 */
const TITLE_SPINNER = /^[\u2733\u25D0-\u25D3\u2800-\u28FF]\uFE0F?(?=\s|$)/

/**
 * The session name a terminal title carries, or null when it carries none.
 *
 * The spinner has to go before the name reaches `agentStatus.setSession`. That setter skips a value
 * it already holds, but two frames of one spinner are two different strings, so every frame passed
 * the check, replaced the store entry and rewrote the whole persisted table, about once a second for
 * as long as an agent was working.
 *
 * A path or prompt title (`user@host: ~/dir`) is not a session name.
 */
export function sessionNameFromTitle(raw: string): string | null {
  const title = raw.trim().replace(TITLE_SPINNER, '').trim()
  return title && !/[/:~]/.test(title) ? title : null
}
