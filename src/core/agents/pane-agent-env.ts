/**
 * THE PANE-AGENT VARS COME FROM THE NODE, NEVER FROM A SEEDED TMUX SERVER (Codex review of #1525).
 *
 * `NODETERM_AGENT_ID`, `NODETERM_CANVAS_CONTROL` and `NODETERM_PERM_WAIT_SECS` are facts about ONE
 * node, and buildPtyEnv / remoteHookEnvArgs leave them OUT for a node that has none (a plain
 * terminal carries no agent label and no grant; only a claude node gets the wait). Absent on `-e`
 * is not absent in the pane, though: a tmux session starts from the server's GLOBAL env, which is
 * the env of whichever client STARTED the server, and the local client carries the hook env. A
 * server started by a Claude node's client therefore handed `NODETERM_AGENT_ID=claude` (and the
 * canvas-control grant, and the wait) to every later plain terminal — measured in
 * pane-agent-env.realtmux.test.ts. A codex typed into such a terminal posted its own node id with
 * the stale `claude` label, and nested-agent-origin.ts dropped hooks that used to arrive.
 *
 * So every session we create names all three on `-e`, EMPTY when the node has none — the way
 * `NODETERM_NODE_ID` has always been named for every session. Empty and unset read the same to
 * every consumer: the shims and the managed script test `-z` / `-n` / `${VAR-}`, the hook server
 * reads an empty label as "no label", the codex launcher's empty `agentId` writes a pre-agent
 * record. `-e` rather than update-environment: it holds on a server started by an older build (no
 * conf reread), on the remote conf (which must not list per-node names, see
 * `tmuxUpdateEnvironmentLine`), and on the host socket an SSH project shares with a nodeterm
 * running on that host.
 */
export const PANE_AGENT_SCOPED_ENV: readonly string[] = [
  'NODETERM_AGENT_ID',
  'NODETERM_CANVAS_CONTROL',
  'NODETERM_PERM_WAIT_SECS'
]

/** `pairs` (tmux `-e NAME=VALUE` args) plus an empty `-e NAME=` for each scoped var it does not set. */
export function withClearedPaneAgentEnv(pairs: readonly string[]): string[] {
  const named = new Set<string>()
  for (let i = 0; i < pairs.length - 1; i++) {
    if (pairs[i] !== '-e') continue
    const eq = pairs[i + 1].indexOf('=')
    if (eq > 0) named.add(pairs[i + 1].slice(0, eq))
  }
  const clears = PANE_AGENT_SCOPED_ENV.filter((n) => !named.has(n)).flatMap((n) => ['-e', `${n}=`])
  return [...pairs, ...clears]
}
