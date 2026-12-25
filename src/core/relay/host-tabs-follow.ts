// The HOST half of "a seat follows the host's tab bar" (issue #1507, docs/remote-sessions.md).
//
// A seat (Team Access) connection opens one tab per project the host has open, decided once, from
// the workspace it loads at connect. For those tabs to follow the host afterwards, the host has to
// say when the answer changed. It says only THAT it changed: the event is a bare nudge with no
// payload, and the peer answers it by loading the workspace again — the same request, through the
// same scoping, that built its tabs in the first place. So a follow can never show a seat anything
// a fresh connect would not, and the event itself has nothing in it to leak.
//
// It is still ADDRESSED, never broadcast: only peers served the whole workspace hear it
// (whole-workspace-peers.ts). A project-scoped guest must not learn even the timing of the host's
// other tabs, and a hosted team has its own event for its own shared set.
//
// What is watched is the host's OWN saves (workspace-store `saveFromRenderer`): opening, closing,
// reopening and deleting a project all write the workspace. The question asked of each save is the
// joiner's own rule (`hostProjectsToOpen`), compared as a SET — a reorder, a tab switch or a moved
// node changes nothing a seat would open or close, and saves are far too frequent to nudge on each.

import { hostProjectsToOpen, type HostWorkspace } from '../../shared/host-open-projects'

export interface HostTabsFollowDeps {
  /** ClientIds of the peers served this core's whole workspace, right now. */
  peers(): number[]
  /** Send one peer the nudge. May throw (a dying socket): contained per peer. */
  tell(clientId: number): void
}

export interface HostTabsFollow {
  /** The host's renderer saved `ws`. Never throws: a nudge is not worth a failed save. */
  saved(ws: HostWorkspace): void
}

/** Which projects a seat would have a tab for, as a comparable value: the set, order ignored. */
function openSet(ws: HostWorkspace): string {
  const ids = hostProjectsToOpen(ws)
    .map((p) => p.id)
    .filter((id): id is string => typeof id === 'string')
  return JSON.stringify([...new Set(ids)].sort())
}

export function createHostTabsFollow(deps: HostTabsFollowDeps): HostTabsFollow {
  // What the last save answered. Unknown until the first one: that save tells, because what a peer
  // loaded before it cannot be compared against. (The host's renderer saves once right after its
  // boot load, before anyone can have paired, so in practice that first tell reaches nobody.)
  let last: string | null = null
  return {
    saved(ws) {
      try {
        const now = openSet(ws)
        if (now === last) return
        // Tracked whether or not anyone is connected: a peer that pairs later loaded the workspace
        // as it is then, and must hear only what changes after.
        last = now
        for (const id of deps.peers()) {
          try {
            deps.tell(id)
          } catch (err) {
            console.warn(`[relay] could not tell peer ${id} the host's tabs changed: ${String(err)}`)
          }
        }
      } catch (err) {
        console.warn(`[relay] host tab follow skipped a save: ${String(err)}`)
      }
    }
  }
}
