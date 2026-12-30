// A seat's tabs follow the host's tab bar while its connection lives (issue #1507).
//
// A seat (Team Access) connection opens one tab per project the host has open, decided at connect
// (session/relay-tab.ts + lib/relayTabPlacer.ts). Afterwards the host NUDGES its seats when that
// answer changes (core/relay/host-tabs-follow.ts): it opened, closed, reopened or deleted a
// project. The nudge carries nothing. It is answered here by loading the host's workspace again —
// the very request the connect made — and handing the tab model the projects a fresh connect would
// open now. So a follow can never show anything a reconnect would not, and what happens to the
// tabs is the hosted team's own, already-tested rule (`TeamTabs.sharedChanged`):
//
// - a project the host opened gets a tab, bound to this connection, without taking the screen;
// - a project the host closed loses its tab; the user looking at it lands on another of that
//   host's tabs and is told why, because a tab vanishing under one's hands reads as a bug;
// - a tab the user closed by hand stays closed while the host keeps that project open;
// - with nothing open, one placeholder keeps the connection visible and closable.
//
// Nudges are answered ONE AT A TIME, and those that arrive during a pass collapse into one more:
// each pass reads the host as it is when it runs, so the last one always ends at the host's latest
// state however many arrived, and a busy host costs a bounded number of loads.
//
// The subscription is held by the session, so it ends with the connection (a drop, a close of its
// last tab); the reconnect's own mount starts a fresh one. A pass caught mid-load by that end
// changes nothing when its load lands. A failed load changes nothing either — the tabs that stand
// are in the store — and the next nudge is answered as usual.
//
// An older host never nudges: the tabs then stay as the connect left them until the next reconnect,
// exactly as before this existed.

import type { NodeTerminalApi } from '@shared/types'
import { hostProjectsToOpen } from '@shared/host-open-projects'
import { useProjects } from '../state/projects'
import { holdSessionTeardown } from '../session/session'
import { sanitizeRelayProject } from '../session/relay-ssh'
import type { TeamTabs } from './hostedTeamTabs'

/** Told to the user when the host closed the project they were looking at. */
export const hostClosedTabNotice = (name: string): string =>
  `The host closed “${name}”, so its tab was closed here too.`

export interface SeatFollowOpts {
  /** One of the connection's tabs as the mount left it: it names the team the tabs were placed
   *  under (`TeamTabs.teamOf`). No team = nothing to follow. */
  projectId: string
  sessionId: string
  /** The connection's label: the name of its placeholder tab when the host has nothing open. */
  label: string
  /** The session's own api: the nudge, and the workspace load that answers it. */
  api: Pick<NodeTerminalApi, 'seat'> & { workspace: Pick<NodeTerminalApi['workspace'], 'load'> }
  notice(text: string): void
}

/** Start following. Returns nothing: the session holds the subscription and ends it. */
export function followSeatTabs(teamTabs: TeamTabs, o: SeatFollowOpts): void {
  const seat = o.api.seat
  const teamId = teamTabs.teamOf(o.projectId)
  if (!seat || !teamId) return

  let stopped = false
  let running = false
  let again = false

  const pass = async (): Promise<void> => {
    const ws = await o.api.workspace.load()
    if (stopped) return
    // Another machine's answer. One that is not a workspace is not "the host has nothing open":
    // acting on it would close every tab of a host that closed none. It changes nothing.
    if (!ws || !Array.isArray(ws.projects)) return
    // Exactly what a connect offers its placer: the projects the host has open, sanitized.
    const offered = hostProjectsToOpen(ws).map(sanitizeRelayProject)
    // The tab the user is looking at, read BEFORE the change: once its tab is closed the store no
    // longer knows its name.
    const store = useProjects.getState()
    const onScreen = store.getProject(store.activeProjectId)
    const { closed } = await teamTabs.sharedChanged(
      { hostId: teamId, label: o.label, sessionId: o.sessionId },
      offered.map((p) => p.id),
      async () => offered,
      { keepActive: true }
    )
    // `closed` names the host's projects that lost their tab. The connection's placeholder being
    // replaced by a real tab is not among them: nothing was closed on the host, and the user is
    // simply moved onto the tab that replaced it. (A change that REJECTS says nothing here: the
    // only way it can is the session going away mid-change, i.e. the connection ending.)
    if (onScreen && closed.includes(onScreen.id)) o.notice(hostClosedTabNotice(onScreen.name))
  }

  const run = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        // A failed pass (the load, or a session gone mid-change) is not the user's error, and must
        // not cost the pass a later nudge already asked for.
        await pass().catch(() => {})
      } while (again && !stopped)
    } finally {
      running = false
    }
  }

  const unsubscribe = seat.onTabsChanged(() => {
    if (!stopped) void run()
  })
  const off = (): void => {
    stopped = true
    unsubscribe()
  }
  try {
    holdSessionTeardown(o.sessionId, off)
  } catch {
    off() // the session is already gone: nothing to follow
  }
}
