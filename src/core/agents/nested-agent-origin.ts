/**
 * AN AGENT CLI STARTED INSIDE ANOTHER AGENT'S NODE DOES NOT SPEAK FOR IT (issue #1525).
 *
 * The sibling of claude-pane-origin.ts (#1112, #1153), for every route that is NOT claude. A hook
 * event names its node by `NODETERM_NODE_ID`, an ENVIRONMENT variable, so every process the node's
 * agent starts inherits it. Field report on v0.5.3: a Claude node's claude ran `codex exec` (a
 * Codex code review), codex inherited the pane's env, and its managed hook (`codex.sh`) posted to
 * `/hook/codex` under the Claude node. The node's mirror entry went from `working` + the Claude
 * session id to `done` + the Codex thread id while claude was still working, until claude's next
 * event (one field session stayed wrong for hours; why is unknown). The claude gate never saw it: the ROUTE decides the agent, and `/hook/codex` is codex.
 *
 * What the nested process inherits along with the node id is the pane's own agent label,
 * `NODETERM_AGENT_ID`, set at spawn by `hookServer.buildPtyEnv` (local) and `remoteHookEnvArgs`
 * (SSH), and re-exported from the thread record by the codex thread-identity prelude when a shared
 * app-server hook is rebound to its real node. That env lives in the tmux session, so it is the one
 * statement of "which agent this node runs" that survives an app restart (an in-memory map built at
 * spawn is empty for every pane that predates this run — see hook-server's codex-thread `agentId`
 * note). Every non-claude managed script posts it as `nodeterm_agent_id`.
 *
 * THE RULE: drop the event when the route agent and the reported node agent are BOTH built-in
 * agents and differ. Nothing else:
 *  - a custom agent node (`custom:<uuid>`) is never judged — it may legitimately run any harness's
 *    hooks (a custom agent on the codex harness posts to /hook/codex);
 *  - no label (an older script, a plain terminal node, a pane env that lost it) and a malformed
 *    label are UNKNOWN and delivered, exactly as before. A plain terminal's label is EMPTY, never
 *    inherited: a tmux server started by a Claude node's client would otherwise hand
 *    `NODETERM_AGENT_ID=claude` to every later plain terminal, and a codex typed there would be
 *    dropped here. Every session therefore names the var, empty when the node has none
 *    (pane-agent-env.ts);
 *  - the claude route is left to the pane-origin gate, which has a process fact to go on (the
 *    foreground group of the node's pane). Cursor runs `claude.sh` inside its own node (Claude
 *    settings import), and a claude typed into another agent's pane is the pane's foreground — the
 *    label alone cannot tell those from a nested one, the pane-origin gate can.
 *
 * Fail OPEN wherever the fact is missing, like the claude gate: wrongly dropping a node's OWN
 * events strands it on RUNNING, which is worse than the bug this closes. The label is a client
 * claim on an endpoint that takes any bearer holder's POST; the only thing a forged label can buy
 * is the suppression of the forger's own event.
 *
 * TYPED BY HAND (quit claude, type `codex` in the same pane) carries the same differing label, and is
 * told apart by the process: the script posts the tty and foreground flag of the agent that ran the
 * hook, and an agent in the foreground of the node's own pane is delivered (`paneAgentOrigin`, judged
 * by the pane-origin gate). A nested one has no tty (claude setsid's its tool shells) or a pty of its
 * own. Residual: where `ps` cannot answer (Git Bash, BusyBox), and for a codex hook run by a shared
 * daemon (no tty), a hand-typed agent still reads as nested.
 */
import { BUILTIN_AGENT_IDS } from '../../shared/agents/config'
import { normalizeTty, type ClaudeHookOrigin } from './claude-pane-origin'

const BUILTIN: ReadonlySet<string> = new Set(BUILTIN_AGENT_IDS)

/** The same alphabet the codex thread-identity prelude admits for an agent id, bounded. */
const SAFE_AGENT_LABEL = /^[A-Za-z0-9._:-]{1,128}$/

/**
 * The node's own agent as the managed script reported it, or undefined when absent or malformed.
 * Parsed, never trusted beyond what `isNestedAgentEvent` does with it.
 */
export function parseNodeAgentLabel(form: Record<string, string | undefined>): string | undefined {
  const raw = form.nodeterm_agent_id
  return raw && SAFE_AGENT_LABEL.test(raw) ? raw : undefined
}

/**
 * Pure. `true` = the event came from a built-in agent CLI running inside a node that belongs to a
 * DIFFERENT built-in agent, so it must reach neither listener.
 */
export function isNestedAgentEvent(routeAgent: string, nodeAgent: string | undefined): boolean {
  if (!nodeAgent || routeAgent === 'claude') return false
  if (!BUILTIN.has(routeAgent) || !BUILTIN.has(nodeAgent)) return false
  return routeAgent !== nodeAgent
}

/**
 * The terminal the posting agent is in the FOREGROUND of, or undefined: no terminal, a background
 * job, or a script/`ps` that could not say. Only a positive answer can rescue a nested-looking event.
 */
export function paneAgentOrigin(form: Record<string, string | undefined>): ClaudeHookOrigin | undefined {
  const tty = normalizeTty(form.nodeterm_agent_tty)
  return form.nodeterm_agent_fg === '1' && tty ? { foreground: true, tty } : undefined
}
