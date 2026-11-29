// `approve --node <id>` / `deny --node <id>`: an agent answers the permission request a node it
// works with is holding, instead of telling the user to go and click the node.
//
// WHAT IT CAN ANSWER. Only a request a managed hook is HOLDING open for an answer file — the same
// ticket the node header's ✓ Approve / ✕ Deny and the phone answer (docs/hook-reply-approvals.md,
// today Claude's PermissionRequest). The ticket is looked up HERE, in the shell's control handler,
// from the status mirror's newest unresolved approval card for that node: the caller never supplies
// a ticket id, so it cannot aim an answer at a request it was not shown. A node with no such ticket
// (a Codex prompt, a question picker, a hold that timed out) is refused with what to do instead.
//
// WHO MAY ASK. A verified caller (hook-server `requiresVerified`) about a node in its OWN project.
// `approve` is confirmed by the user in a dialog that shows the request, waivable per project like
// `write` (@shared/control-confirm, off by default); `deny` only ever refuses a tool, so it is not
// confirmed. Every answer is written to the node's card on the board (`permission-answered`).
//
// The answer itself goes through the renderer's `answerPermission`, the header buttons' path, so the
// decision JSON is built by core from the held request and nothing else.

export const APPROVE_VERBS: ReadonlySet<string> = new Set(['approve', 'deny'])

/** The mirror's open approval for a node: its ticket and what the card says it is for. */
export interface OpenApproval {
  pendingId: string
  title: string
  detail?: string
}

export const APPROVE_UNVERIFIED_REFUSAL =
  'approve/deny refused: the calling session could not be verified as a nodeterm node.'

export function noTicketRefusal(verb: string, node: string): string {
  return (
    `${verb}-no-request: node ${node} is not holding a permission request nodeterm can answer. ` +
    'That covers a node that is not waiting, a question picker (the user answers it), ' +
    "a Codex or other CLI's own prompt (read the pane with get-linked-context, then `write --node " +
    `${node} --key …\`), and a hold that already timed out. Do not retry blindly; read the node first.`
  )
}

/**
 * Decide in the shell, before anything is forwarded. Returns the refusal, or the args the renderer
 * gets: the caller's `--node`, plus the ticket and summary taken from the mirror (any `pendingId` or
 * `summary` the caller sent is overwritten, never trusted).
 */
export function resolveApproveRequest(input: {
  verb: string
  verified: boolean
  args: Record<string, string>
  callerProjectId: string | undefined
  targetProjectId: string | undefined
  openApproval: OpenApproval | undefined
}): { refuse: string } | { args: Record<string, string> } {
  const { verb, args } = input
  if (!input.verified) return { refuse: APPROVE_UNVERIFIED_REFUSAL }
  const node = args.node
  if (!node) return { refuse: `${verb} requires --node <id>` }
  if (!input.callerProjectId || input.targetProjectId !== input.callerProjectId) {
    return { refuse: `${verb}-not-in-project: node ${node} is not in this agent's project.` }
  }
  const open = input.openApproval
  if (!open) return { refuse: noTicketRefusal(verb, node) }
  const summary = [open.title, open.detail].filter((s) => s && s.trim()).join('\n')
  return { args: { node, pendingId: open.pendingId, summary } }
}

/** Agent-facing docs, rendered into both generated bodies. */
export function approveDocLines(): string[] {
  return [
    '`approve --node <id>` / `deny --node <id>`: answer the permission request a node in your',
    "project is holding (the one its NEEDS YOU badge shows). The user confirms an `approve` in a",
    'dialog that shows the request, unless they let agents in this project approve without asking',
    '(project tab menu → "Agents may, without asking"). `deny` is not confirmed. Each answer is',
    "written to the node's card on the board. Only a request nodeterm's hook is holding can be",
    "answered this way; a Codex prompt or a question is not one — read the node's pane first."
  ]
}
