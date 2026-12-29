// Which of a host's projects a seat (Team Access) connection shows as tabs. Pure, and shared on
// purpose: the JOINER applies it to the workspace the host hands it (renderer/session/relay-tab.ts),
// and the HOST applies it to its own saves to know when that answer changed
// (core/relay/host-tabs-follow.ts). One rule on both ends, or the host would stay quiet about a
// change the joiner would have acted on.

import type { Project, Workspace } from './types'

export type HostWorkspace = Pick<Workspace, 'projects' | 'activeProjectId'>

/**
 * Which of the host's projects a seat (Team Access) connection opens a tab for.
 *
 * An unscoped invite (Settings → Team seats) serves the host's WHOLE workspace: every project, the
 * closed ones too, in the host's own order. The joiner mirrors the host's tab bar, so: every project
 * the host has OPEN, in that order, and never a closed one. A closed project arrives with
 * `closed: true`, which this machine's tab bar hides; opening `projects[0]` whatever it was gave
 * the joiner a live relay session bound to a tab nobody could see or close, while the host listed
 * the seat as connected (issue #1507).
 *
 * A project the host itself cannot read (`unavailable`: its folder is gone) gets no tab beside
 * ones it can read; when unreadable projects are all there is, the first one alone is opened, as
 * it was before. Empty = nothing to show.
 *
 * A project-scoped invite reaches the joiner already narrowed to its one project
 * (`scopeWorkspaceToProject` on the host), so the same rule answers that project while it is open.
 */
export function hostProjectsToOpen(ws: HostWorkspace): Project[] {
  // Another machine's wire data: an entry that is not an object is not a project.
  const open = (Array.isArray(ws.projects) ? ws.projects : []).filter(
    (p): p is Project => !!p && typeof p === 'object' && !p.closed
  )
  const readable = open.filter((p) => !p.unavailable)
  return readable.length > 0 ? readable : open.slice(0, 1)
}

/** Which of those takes the screen on a first connect: the project the host is looking at
 *  (`activeProjectId`, while it still names one that gets a tab), else the first in host order.
 *  Always one of `hostProjectsToOpen`; `undefined` = there is none. */
export function hostProjectToOpen(ws: HostWorkspace): Project | undefined {
  const tabs = hostProjectsToOpen(ws)
  return tabs.find((p) => p.id === ws.activeProjectId) ?? tabs[0]
}
