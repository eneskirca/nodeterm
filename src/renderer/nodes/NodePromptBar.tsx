import { useEffect, useRef, useState } from 'react'
import { promptsOf, type NodePrompt } from '@shared/node-prompts'
import { chatPaneRefusal } from '../lib/chatPaneGate'
import { resendPrompt } from '../lib/resendPrompt'
import { useAgentStatus } from '../state/agentStatus'
import { useNodePrompts } from '../state/nodePrompts'
import { useSettings } from '../state/settings'

const NO_PROMPTS: readonly NodePrompt[] = []
const SENT_FLASH_MS = 1500

/**
 * A pointer click on the bar must not take the keyboard. A row button that kept focus after its
 * click re-sent its prompt on the next Enter the person typed, meaning it for the terminal
 * (measured in a real browser: one click, one Enter, two deliveries). Cancelling the press keeps
 * focus where it was; a keyboard user still reaches every button with Tab and activates it on purpose.
 */
const keepKeyboard = (e: React.MouseEvent): void => e.preventDefault()

const toastError = (message: string): void => {
  window.dispatchEvent(new CustomEvent('nodeterm:toast', { detail: { kind: 'error', message } }))
}

/**
 * The prompts the person typed into this agent node, under its header, so a canvas of many sessions
 * still says what each one is for.
 *
 * COMPACT BY DEFAULT: one row, the LATEST prompt — what the node is doing now — with a `+N` toggle
 * when there are older ones. A bar that stacked every prompt cost a tmux redraw per new prompt
 * (each row resized the terminal) and up to five rows of terminal on EVERY node of a busy canvas;
 * one row costs one resize, on the first prompt, and never again. The toggle opens the full stack
 * (oldest first, capped at five rows then scrolling to the newest) for the node, in the node header
 * and the kanban card modal alike (`useNodePrompts.expanded`, transient — every boot starts compact).
 *
 * Each row is one line (the full text is its tooltip). Clicking it sends that prompt to the session
 * again (`resendPrompt` refuses, with a toast saying why, whenever the keystrokes would not reach the
 * agent's input — the chat composer's own gates, not a copy of them). The × beside it is always shown — a control that only appears on hover does not
 * exist on a touch screen — and removing is the point: drop "proceed" and "yes". Nothing is hidden
 * for the person: `rememberPrompt` only keeps out what a CLI or nodeterm injected, never what they
 * wrote.
 *
 * Renders nothing until the node has a prompt, so a plain terminal and a session that predates the
 * feature carry no empty strip.
 *
 * LOCAL SESSIONS ONLY, and the caller decides (`relayStatusGates(...).promptBar`): the store is this
 * machine's and the resend goes to this machine's core. A team tab shows its HOST's nodes, whose ids
 * are the same as this machine's when both opened the same git-shared project, so a bar there would
 * list this machine's prompts under the host's node and type a click into the local session.
 *
 * `agentId` is the agent the node was created with (the resend's kernel check needs a name to look
 * for); without it the hook-reported agent is used.
 */
export function NodePromptBar({ nodeId, agentId }: { nodeId: string; agentId?: string }): React.JSX.Element | null {
  const prompts = useNodePrompts((s) => promptsOf(s.byId, nodeId)) ?? NO_PROMPTS
  const expanded = useNodePrompts((s) => Object.hasOwn(s.expanded, nodeId) && s.expanded[nodeId] === true)
  const remove = useNodePrompts((s) => s.remove)
  const setExpanded = useNodePrompts((s) => s.setExpanded)
  const stack = useRef<HTMLOListElement>(null)
  const sending = useRef(false)
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [sentId, setSentId] = useState<string | null>(null)
  const count = prompts.length

  useEffect(() => () => clearTimeout(flashTimer.current), [])

  const resend = async (prompt: NodePrompt): Promise<void> => {
    if (sending.current) return
    sending.current = true
    try {
      const { pty } = window.nodeTerminal
      const outcome = await resendPrompt(
        nodeId,
        prompt,
        {
          // Read at SEND time: a permission request that landed since the last render must refuse.
          status: (id) => {
            const { byId } = useAgentStatus.getState()
            return Object.hasOwn(byId, id) ? byId[id] : undefined
          },
          paneRefusal: (id, agent) =>
            chatPaneRefusal(agent, id, {
              paneOwner: (n) => pty.paneOwner(n),
              customAgents: useSettings.getState().settings.customAgents
            }),
          sendPrompt: (id, text, agent) => pty.sendChatPrompt(id, text, agent)
        },
        agentId
      )
      if (!outcome.ok) return toastError(outcome.reason)
      setSentId(prompt.id)
      clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setSentId(null), SENT_FLASH_MS)
    } catch (err) {
      console.warn('[prompts] could not resend a prompt:', err)
      toastError('Could not send the prompt to this node.')
    } finally {
      sending.current = false
    }
  }

  // Past the cap the newest prompt is the one that matters; keep it in view as the stack grows.
  useEffect(() => {
    const el = stack.current
    if (el && expanded) el.scrollTop = el.scrollHeight
  }, [count, expanded])

  if (count === 0) return null

  const shown = expanded ? prompts : prompts.slice(-1)
  const newest = prompts[count - 1]

  return (
    <div className={`prompt-bar nodrag${expanded ? ' prompt-bar--expanded' : ''}`}>
      <ol ref={stack} className="prompt-bar__stack nowheel" aria-label="Your prompts">
        {shown.map((p) => (
          <li key={p.id} className="prompt-bar__item">
            <button
              type="button"
              className={`prompt-bar__send${p.partial ? ' prompt-bar__send--partial' : ''}`}
              title={`${p.partial ? 'Too long to send again' : 'Click to send this prompt again'}\n\n${p.text}\n${new Date(p.at).toLocaleString()}`}
              onMouseDown={keepKeyboard}
              onClick={() => void resend(p)}
            >
              {p.text}
            </button>
            {sentId === p.id && (
              <span className="prompt-bar__sent" role="status">
                Sent
              </span>
            )}
            {p === newest && count > 1 && (
              <button
                type="button"
                className="prompt-bar__toggle"
                aria-expanded={expanded}
                title={expanded ? 'Show only the latest prompt' : `Show all ${count} prompts`}
                onMouseDown={keepKeyboard}
                onClick={() => setExpanded(nodeId, !expanded)}
              >
                {expanded ? '▴' : `+${count - 1}`}
              </button>
            )}
            <button
              type="button"
              className="prompt-bar__remove"
              aria-label={`Remove prompt: ${p.text.slice(0, 60)}`}
              title="Remove this prompt"
              onMouseDown={keepKeyboard}
              onClick={() => remove(nodeId, p.id)}
            >
              ×
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}
