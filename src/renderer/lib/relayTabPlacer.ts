// The placer `openRelayTab` is handed (`RelayTabDeps.placeProjects`): how one relay connection's
// projects become tabs on this desktop. Kept out of Canvas so it runs under a test against the real
// projects store, session registry and tab model (relayTabPlacer.test.ts).
//
// Both kinds of connection place their tabs through the SAME model (lib/hostedTeamTabs.ts): one tab
// per project, under the HOST's own project id, all served by one session.
//  - A hosted team (a join code): one tab per project the team shares. Its key in the model is the
//    team's host id, and its share events keep the tabs following the host while it is connected.
//  - A seat (Team Access, a pairing offer): one tab per project the host has OPEN (issue #1507).
//    It has no host id, so its key is minted from its first connection (`seatTeamId`) and carried
//    across reconnects by the tabs themselves. Nothing follows the host's tab bar while connected
//    (a desktop host sends no such event); a reconnect is what brings the set up to date.
//
// Why the model and not a plain adopt: a tab must carry the host's project id, because canvas sync,
// the board log and the rest are addressed by it and the relay api translates none. The store's
// `adoptProject` DERIVES a new id when the id is taken, and it is taken whenever the user closed
// this host's tab earlier in the same run (the closed copy stays in the store): the tab then came
// back under a derived id and cast its edits into a project the host does not know. The model
// replaces a closed relay copy instead, and skips a project whose id is this desktop's own.

import type { Project } from '@shared/types'
import type { RelayTabDeps } from '../session/relay-tab'
import { boundSessionForProject, projectIdsBoundToSession } from '../session/session'
import type { TeamTabs } from './hostedTeamTabs'
import { isOpenTab } from './hostedTeamTabStore'

/** Why a reconnect's placer refuses: every tab it was for has been closed since it began (R40). */
export const RECONNECT_TAB_CLOSED = 'The tab this reconnect was for is closed.'

export interface RelayTabPlacerOpts {
  /** The model's key for this connection's tabs: a hosted team's host id. */
  teamId: string
  /** The connection's name: what its placeholder tab is called. */
  label: string
  /** The offline session a reconnect replaces. Its tabs are the ones to reuse in place. */
  staleSessionId?: string
  /** A reconnect of tabs that exist, as opposed to a first connect. Only a reconnect can refuse. */
  reconnect: boolean
  /** Leave the user on the tab they are on (a reconnect nobody asked for). */
  keepActive: boolean
}

/**
 * Build a hosted team's placer for one mount of its connection. Called by `openRelayTab` with the
 * projects the team shares; returns the tabs that now serve them, in host order (never empty: the
 * model keeps one placeholder for a connection with nothing to show).
 *
 * A reconnect reuses the connection's greyed tabs by id — their nodes and their place in the tab
 * bar survive — opens a tab for each project that is new since, and removes the tabs of projects
 * the host no longer offers. It THROWS (`RECONNECT_TAB_CLOSED`) when every tab it could reuse was
 * closed meanwhile: a connection the user gave up on must not put its tabs back.
 */
export function relayTabPlacer(teamTabs: TeamTabs, o: RelayTabPlacerOpts): (projects: Project[]) => string[] {
  return (projects) => {
    const existing = o.staleSessionId ? projectIdsBoundToSession(o.staleSessionId) : []
    if (o.reconnect && !existing.some((id) => isOpenTab(id))) throw new Error(RECONNECT_TAB_CLOSED)
    return teamTabs.place({ hostId: o.teamId, label: o.label }, projects, existing, { keepActive: o.keepActive })
  }
}

const SEAT_TEAM_PREFIX = 'seat:'

/**
 * The model's key for a seat connection's tabs. A hosted team has a host id; a seat has only its
 * pairing, so the key is minted from the FIRST connection and every reconnect keeps the key its
 * tabs were opened under (`reconnectingTeam` = the model's `teamOf` for a tab it reuses) — that is
 * what lets a reconnect find the connection's placeholder and the tabs the user dismissed. The
 * `seat:` prefix keeps it apart from every hosted team's host id.
 */
export function seatTeamId(connectionId: string, reconnectingTeam: string | undefined): string {
  return reconnectingTeam ?? `${SEAT_TEAM_PREFIX}${connectionId}`
}

/** A seat connection's tab that is open and has no LIVE connection behind it: greyed after a drop
 *  (bound to an offline relay session), or unbound. Never a hosted team's tab — that team
 *  reconnects itself, from its bookmark — and never a tab a live connection is serving. */
function isGreyedSeatTab(teamTabs: TeamTabs, projectId: string): boolean {
  if (!isOpenTab(projectId)) return false
  if (!teamTabs.teamOf(projectId)?.startsWith(SEAT_TEAM_PREFIX)) return false
  const bound = boundSessionForProject(projectId)
  return !bound || (bound.source === 'relay' && bound.status === 'offline')
}

export interface SeatMount {
  /** What a seat connection adds to `openRelayTab`'s deps: its placer, and on a reconnect the tab
   *  that takes the screen (the greyed one the user clicked, when the host still has it open). */
  deps: Pick<RelayTabDeps, 'placeProjects' | 'focusProjectId'>
  /** The offline sessions whose tabs this mount took over. Known once the placer has run; for the
   *  caller to dispose AFTER the mount stands (a failed mount must leave them bound, or the greyed
   *  tabs could not be reconnected again) and a sign that the tabs it reused need un-greying. */
  replacedSessions(): string[]
}

/**
 * One mount of a seat (Team Access) connection.
 *
 * - The reconnect of a greyed tab (`reconnectProjectId`, with the offline session it is bound to)
 *   reuses that session's tabs and the clicked tab itself — it is open by definition and may have
 *   lost its binding (an earlier reconnect that failed after rebinding it) — and takes the screen:
 *   the user asked for it.
 * - A NEW pairing reuses nothing — unless the host it reaches is one this desktop still holds
 *   greyed tabs for (a project it offers IS such a tab: project ids are minted per machine, so the
 *   same id is the same host project). That is a reconnect the user made by pasting the new code
 *   into Connect instead of clicking the greyed tab, and it is treated as one: the tabs come back
 *   in place, with what the user had dismissed still dismissed. Left alone, each greyed tab would
 *   hold its project's id, nothing could be opened, and the user would get a placeholder beside
 *   dead tabs.
 */
export function seatMount(
  teamTabs: TeamTabs,
  o: { connectionId: string; label: string; reconnectProjectId?: string; staleSessionId?: string }
): SeatMount {
  const reconnecting = o.reconnectProjectId
  let replaced: string[] = []
  return {
    deps: {
      placeProjects: (projects) => {
        const reuse = reconnecting
          ? [reconnecting]
          : projects.map((p) => p.id).filter((id) => isGreyedSeatTab(teamTabs, id))
        const stale = new Set<string>(o.staleSessionId ? [o.staleSessionId] : [])
        if (!reconnecting) {
          for (const id of reuse) {
            const bound = boundSessionForProject(id)
            if (bound) stale.add(bound.id)
          }
        }
        // Everything the replaced sessions served (so a tab whose project the host closed leaves
        // with it), and the tabs being reused even when nothing is bound to them any more.
        const existing = [...new Set([...[...stale].flatMap((id) => projectIdsBoundToSession(id)), ...reuse])]
        if (reconnecting && !existing.some((id) => isOpenTab(id))) throw new Error(RECONNECT_TAB_CLOSED)
        const teamId = seatTeamId(o.connectionId, reuse.length > 0 ? teamTabs.teamOf(reuse[0]) : undefined)
        const ids = teamTabs.place({ hostId: teamId, label: o.label }, projects, existing, { keepActive: false })
        replaced = [...stale]
        return ids
      },
      ...(reconnecting ? { focusProjectId: reconnecting } : {})
    },
    replacedSessions: () => replaced
  }
}
