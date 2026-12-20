/**
 * AN AGENT CLI STARTED INSIDE ANOTHER AGENT'S NODE DOES NOT SPEAK FOR IT (issue #1525).
 *
 * The sibling of claude-pane-origin.ts (#1112, #1153), for every route that is NOT claude. A hook
 * event names its node by `NODETERM_NODE_ID`, an ENVIRONMENT variable, so every process the node's
 * agent starts inherits it. Field report on v0.5.3: a Claude node's claude ran `codex exec` (a
 * Codex code review), codex inherited the pane's env, and its managed hook (`codex.sh`) posted to
 * `/hook/codex` under the Claude node. The node's mirror entry went from `working` + the Claude
 * session id to `done` + the Codex thread id while claude was still working, and stayed wrong for
 * hours. The claude gate never saw it: the ROUTE decides the agent, and `/hook/codex` is codex.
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
 * Known residual: a non-claude agent the user starts BY HAND in another built-in agent's pane (quit
 * claude, type `codex`) reads as nested and reports nothing — the pane still says it is a Claude
 * node, and a hook process carries no fact that tells the two apart.
 */
import { BUILTIN_AGENT_IDS } from '../../shared/agents/config'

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
