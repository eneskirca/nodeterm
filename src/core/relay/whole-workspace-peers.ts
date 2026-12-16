// The relay peers this core serves its WHOLE workspace to: open, bound to no single project, and
// under no per-session policy (core/relay/relay-host.ts decides, at the one place that knows all
// three). Today that is a desktop's Team Access seat invite and nothing else: a project-scoped
// invite is bound to its project, and every hosted-team member is served through a role policy.
//
// It exists for events about the host's OTHER projects (the tab-bar nudge, host-tabs-follow.ts).
// Such an event must be ADDRESSED to these peers, never broadcast and left to the outbound filters:
// a hosted Editor's filter passes every event (access-policy.ts `filterOutboundEvent`).
//
// A leaf with no imports, so the workspace store can read it without loading the relay stack.

const ids = new Set<number>()

export const wholeWorkspacePeers = {
  add(clientId: number): void {
    ids.add(clientId)
  },
  delete(clientId: number): void {
    ids.delete(clientId)
  },
  /** The ClientIds to address, in the order they opened. */
  ids(): number[] {
    return [...ids]
  }
}
