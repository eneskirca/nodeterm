// The keys `write --node <id> --key <k,k,...>` may press in a node's pane.
//
// WHY A KEY LIST AND NOT `--text`. `write --text` pastes text and reports success only once the
// text shows on screen. That is right for a prompt and useless for an agent CLI's own dialog (the
// folder-trust prompt, a picker, an approval): a select menu never echoes the text, and on the
// Windows session host the paste path strips ESC, so a down-arrow arrived as the two characters
// `[B`. An opener that wanted to answer such a dialog had no way to.
//
// The set is CLOSED, like the phone's relay keys (core/relay-keys.ts, which this list feeds): named
// keys and single digits only, never free text. A key outside the set is refused, so `--key` cannot
// become a second, unconfirmed way to type a command.

/** The named keys, in the spelling the reply and the docs use. */
export const CONTROL_KEY_NAMES = ['Enter', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right'] as const
export type ControlKeyName = (typeof CONTROL_KEY_NAMES)[number]

/** A digit 1-9 (a picker's numbered option) or a named key. */
export type ControlKey = { digit: string } | { name: ControlKeyName }

/** At most this many keys in one call: enough to walk a picker, too few to type a command. */
export const CONTROL_KEYS_MAX = 16

const ALIASES: Record<string, ControlKeyName> = {
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right'
}

/**
 * `"Down,Down,Enter"` (case-insensitive, `esc`/`return` accepted) into keys, or a sentence saying
 * what is wrong. Refuses an empty list, an unknown key and a list longer than CONTROL_KEYS_MAX.
 */
export function parseControlKeys(spec: unknown): { keys: ControlKey[] } | { error: string } {
  if (typeof spec !== 'string' || spec.trim() === '') {
    return { error: `--key needs one or more of: ${controlKeyChoices()}` }
  }
  const parts = spec.split(',').map((p) => p.trim())
  if (parts.length > CONTROL_KEYS_MAX) {
    return { error: `--key takes at most ${CONTROL_KEYS_MAX} keys per call` }
  }
  const keys: ControlKey[] = []
  for (const part of parts) {
    if (/^[1-9]$/.test(part)) {
      keys.push({ digit: part })
      continue
    }
    const name = Object.hasOwn(ALIASES, part.toLowerCase()) ? ALIASES[part.toLowerCase()] : undefined
    if (!name) return { error: `unknown key "${part}"; --key takes: ${controlKeyChoices()}` }
    keys.push({ name })
  }
  return { keys }
}

/** The choices, as the refusal and the agent docs print them. */
export function controlKeyChoices(): string {
  return `${CONTROL_KEY_NAMES.join(', ')}, or a digit 1-9`
}

/** One line per key list, for the confirm dialog and the reply: `Down, Down, Enter`. */
export function describeControlKeys(keys: readonly ControlKey[]): string {
  return keys.map((k) => ('digit' in k ? k.digit : k.name)).join(', ')
}

/**
 * `write` takes exactly one of `--text` (pasted, then Enter) and `--key` (named keys pressed one by
 * one, this module). Null = fine. The Server Edition's `parseControlRequest` and the desktop's `write`
 * handler (which never runs it) both call this, so they refuse the same requests.
 */
export function writeKeyRefusal(args: Record<string, string | undefined>): string | null {
  const hasText = args.text !== undefined && args.text !== ''
  const hasKey = args.key !== undefined
  if (hasText && hasKey) return 'write takes --text or --key, not both'
  if (!hasText && !hasKey) return 'write requires --text or --key'
  if (hasKey) {
    const parsed = parseControlKeys(args.key)
    if ('error' in parsed) return `write: ${parsed.error}`
  }
  return null
}

/**
 * May a standing waiver of `write`'s confirm ("Agents may, without asking: Type into terminals",
 * @shared/control-confirm) let THIS write through without a dialog? Never a `--key` write.
 *
 * The waiver was given for text typed at a prompt. Keys exist to answer a CLI's own dialog, and
 * the dialogs they answer are the ones that ask a PERSON: Claude Code's folder-trust question (its
 * yes lets the folder's files run code without asking), an agent's approval prompt. Under the
 * waiver an orchestrating agent told a station "is waiting at its own dialog" could press the yes
 * itself, which is the one thing the canvas's own trust dialog refuses to make waivable. So every
 * key list is shown to the user first, whatever is waived.
 */
export function writeWaiverApplies(args: Record<string, string | undefined>): boolean {
  return args.key === undefined
}

/**
 * What the user reads before keys are pressed. The key names alone ("Down, Enter") do not say
 * what a yes does: keys answer whatever the node's screen is asking at that moment, which the
 * dialog cannot know and must not quote (pane text is not ours to show as fact). So it says that,
 * and sends the user to the node.
 */
export function keyWriteConfirmMessage(requester: string, node: string, keyList: string): string {
  return (
    `Agent "${requester}" wants to press these keys in ${node}:\n\n${keyList}\n\n` +
    "Keys answer whatever that node's screen is asking right now (a folder-trust question, an " +
    'approval, a menu). Look at the node before you allow it.'
  )
}

