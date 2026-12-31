// The Claude folder-trust gate's pure half (Canvas's control dispatch wires the dialog and the two
// host calls): WHERE the new node will really start, and the sentences the user and the calling
// agent read.
//
// WHY "WHERE" IS ITS OWN FUNCTION. The gate runs once, before the dispatch picks one of its three
// open paths, and each path has its own rule for the new node's folder and account:
//   - `--project <other>`: the TARGET's root, and the target's default account (the caller's
//     account never crosses a project boundary);
//   - the caller is on the live canvas: `--cwd`, else the `--group` frame's folder, else the
//     CALLER's own folder, under the caller's account;
//   - the caller's project is off screen (the cold open): the same three, read off the serialized
//     nodes.
// Asked about any other folder, the user's yes trusts a place the node does not start in (and is
// written into Claude's config for it), while the node still stops at Claude's own question in the
// place it does start in. The gate first shipped asking about the PROJECT's root for every path:
// an orchestrator sitting in a worktree, the case this gate was written for, opened its nodes in
// the worktree and had the project root checked instead.
//
// No folder (a caller with none recorded and no `--cwd`) means no question: the gate does not
// guess. The dialog watch (core/agents/dialog-watch.ts) still reports a node that stops.

import { coldGroupCwd, type ColdNode } from './coldOpen'

export interface TrustGateProject {
  cwd?: string
  ssh?: unknown
  nodes: readonly ColdNode[]
}

export interface TrustGatePlace {
  /** Which open path this call takes. */
  route: 'target' | 'live' | 'cold'
  /** The folder the new node starts in, or undefined when it is not known here. */
  cwd: string | undefined
  /** The account the new node inherits from (fed to `resolveNewNodeAccount` with the project). */
  accountSeed: string | undefined
}

export function claudeTrustGatePlace(input: {
  args: { cwd?: string; group?: string }
  /** `--project` named ANOTHER project (`resolveProjectTarget` answered `target`). */
  viaProjectFlag: boolean
  /** The project the node opens in (`issueFlagScope`). */
  project: TrustGateProject
  sourceNodeId: string
  /** The caller's node on the live canvas, when it is on it. */
  liveSource?: { cwd?: string; accountId?: string }
  /** The live canvas's frame-to-folder resolver (`cwdForNewNodeIn`). */
  liveGroupCwd: (groupId: string) => string | undefined
}): TrustGatePlace {
  const { args, project } = input
  // `||`, like the open paths themselves: an empty `--cwd` falls through to the next source.
  if (input.viaProjectFlag) {
    return { route: 'target', cwd: args.cwd || project.cwd || undefined, accountSeed: undefined }
  }
  if (input.liveSource) {
    return {
      route: 'live',
      cwd: args.cwd || (args.group ? input.liveGroupCwd(args.group) : undefined) || input.liveSource.cwd || undefined,
      accountSeed: input.liveSource.accountId
    }
  }
  const stored = project.nodes.find((n) => n.id === input.sourceNodeId)
  return {
    route: 'cold',
    cwd: args.cwd || coldGroupCwd(project.nodes, args.group || undefined, !!project.ssh) || stored?.cwd || undefined,
    accountSeed: stored?.accountId
  }
}

/**
 * The folder as the dialog and the refusals print it: on ONE line, control characters shown as
 * escapes. `--cwd` is the calling agent's text and a folder name may hold a line break, which
 * inside the dialog would read as the dialog's own sentences ("…already trusted", a second,
 * harmless-looking path). The entry that is written is shown separately, JSON-quoted, by core.
 */
export function visibleFolder(folder: string): string {
  return folder.replace(
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

/**
 * The canvas dialog's text. It says what a yes MEANS, in Claude Code's own terms ("Files here can
 * run code without asking", its 2.1.358 question): the dialog stands in for Claude's question, and
 * a yes here is the same grant. Without that sentence it read as a formality in the way of the open.
 */
export function claudeTrustGateMessage(input: { requester: string; folder: string; diff: string }): string {
  return (
    `Agent "${input.requester}" wants to open a Claude Code node in:\n\n${visibleFolder(input.folder)}\n\n` +
    'Claude Code does not trust this folder yet, so the node would stop at its trust question ' +
    'before doing anything. In a trusted folder, files can run code without asking (the ' +
    "folder's own Claude settings, hooks and MCP servers apply), so say yes only if you trust " +
    'what is in it. Trust the folder now? This makes one change:\n\n' +
    input.diff
  )
}

/** What the calling agent reads when the open does not go ahead. Every sentence names the folder. */
export function claudeTrustGateRefusal(
  verb: string,
  folder: string,
  why: 'declined' | 'expired' | 'not-recorded'
): string {
  folder = visibleFolder(folder)
  if (why === 'expired') {
    return `${verb}: expired before the user answered whether Claude Code may trust ${folder}. Nothing was opened.`
  }
  if (why === 'not-recorded') {
    return (
      `${verb}: could not record the trust for ${folder} in Claude Code's config ` +
      '(it may be open in another program right now). Nothing was opened; try again.'
    )
  }
  return (
    `${verb}: refused — Claude Code does not trust ${folder} and the user declined to ` +
    'trust it, so a Claude node there would stop at its trust question. Do not retry; ' +
    'ask the user, or open the node in a folder Claude trusts.'
  )
}
