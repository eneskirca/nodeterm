import type { AgentState } from '@shared/agents/normalize'
import { isChatPromptBlocked, TEXT_NOT_SUBMITTED, type ChatPromptResult } from '@shared/text-delivery'
import { resendText, type NodePrompt } from '@shared/node-prompts'
import { canQueue, chatSendMode, chatSendRefusal } from './chatSendGate'
import type { ChatPaneRefusal } from './chatPaneGate'

/** The slice of a node's agent status the resend reads (`AgentNodeStatus` fits it). */
export interface ResendStatus {
  state?: AgentState
  agentId?: string
  /** A plan / question / permission request the app is holding for this node. */
  held?: unknown
  hibernated?: boolean
  paused?: boolean
  dropped?: boolean
  sessionEnded?: boolean
}

export interface ResendDeps {
  /** The node's agent status as the store holds it NOW (read at send time, never a render-time copy). */
  status(nodeId: string): ResendStatus | undefined
  /** The kernel's answer to "is this agent really in the pane?" (`chatPaneRefusal`, chatPaneGate.ts). */
  paneRefusal(nodeId: string, agentId: string): Promise<ChatPaneRefusal>
  /** Core's chat-prompt path (`pty.sendChatPrompt`): refuses BEFORE writing when the agent's own
   *  dialog owns the keyboard. `'pasted-not-submitted'` means the text may already be in the pane
   *  with no confirmation it was submitted — never retried, never "sent". */
  sendPrompt(nodeId: string, text: string, agentId: string): Promise<ChatPromptResult>
}

export type ResendOutcome = { ok: true } | { ok: false; reason: string }

const refuse = (reason: string): ResendOutcome => ({ ok: false, reason })

/**
 * Send a prompt this node was already given again.
 *
 * Typing into a session is the one thing here that can do damage if aimed wrong, and the row is one
 * click with no confirm, so this asks the SAME three questions the chat composer and the phone ask
 * before they type (`chatSendGate.ts`, `chatPaneGate.ts`, `pty.sendChatPrompt`) rather than keeping a
 * weaker copy of them:
 *  - the agent's STATE: `waiting` and `blocked` both mean a dialog is up, and text + Enter ANSWERS
 *    it (Enter confirms the highlighted option). `working` is allowed only for an agent measured to
 *    queue a prompt typed mid-turn, and only for a plain prompt. A held request refuses too;
 *  - the KERNEL: the agent's own process must own the pane. A shell, or any other program a quit
 *    agent left behind, would run or swallow the text, and an unreadable pane is not "safe";
 *  - the SCREEN, where it can be read: a dialog that fires no hook is refused by core before a byte
 *    is written.
 * A refusal says why, so the click is never silent. `agentId` is the agent the node was created
 * with; the hook-reported one is the fallback, and with neither nothing is sent.
 */
export async function resendPrompt(
  nodeId: string,
  prompt: NodePrompt,
  deps: ResendDeps,
  agentId?: string
): Promise<ResendOutcome> {
  const text = resendText(prompt)
  if (text === null) return refuse('That prompt was too long to keep, so it cannot be sent again.')
  const st = deps.status(nodeId) ?? {}
  const agent = agentId || st.agentId || ''
  if (!agent) return refuse('Could not tell which agent runs in this node, so nothing was sent.')
  const refusal = chatSendRefusal(agent, st)
  if (refusal === 'dialog' || st.held) {
    return refuse('This session is waiting for an answer in its terminal — answer that first.')
  }
  if (refusal === 'working') {
    if (chatSendMode(agent, st) !== 'queue' || !canQueue(text)) {
      return refuse('The agent is still working — send it again once the reply finishes.')
    }
  } else if (refusal !== null) {
    return refuse('The agent is not running in this node — resume or restart it first.')
  }
  // Last before the write, because it is the one gate that costs a round trip (ssh for a remote pane).
  let pane: ChatPaneRefusal
  try {
    pane = await deps.paneRefusal(nodeId, agent)
  } catch {
    pane = 'unverified'
  }
  if (pane === 'exited') return refuse('The agent is not running in this node — restart it first.')
  if (pane !== null) return refuse('Could not confirm the agent is running in this node, so nothing was sent.')
  const delivered = await deps.sendPrompt(nodeId, text, agent)
  if (isChatPromptBlocked(delivered)) {
    return refuse('The agent is showing a dialog in its terminal — answer that first.')
  }
  if (delivered === true) return { ok: true }
  if (delivered === 'pasted-not-submitted') return refuse(TEXT_NOT_SUBMITTED)
  return refuse('Could not send the prompt to this node.')
}
