import type { Project } from '@shared/types'
import {
  closedTranscriptTarget,
  groupClosedHistory,
  mergeClosedHistory,
  type ClosedHistoryGroup,
  type ClosedHistoryRow
} from '../lib/closedHistory'
import { sessionStateAgeLabel } from '../lib/sessionList'
import { ProjectGlyph } from './ProjectGlyph'

export type ClosedHistoryMode = 'project' | 'time'

export interface ClosedHistorySectionProps {
  projects: readonly Project[]
  nowMs: number
  collapsed: boolean
  onToggleCollapse(): void
  onReopenProject(id: string): void
  onDeleteProject(id: string): void
  onReopenSession(projectId: string, entryId: string): void
  onDiscardSession(projectId: string, entryId: string): void
  /** Open the closed session's transcript (issue #531). */
  onOpenTranscript(projectId: string, entryId: string): void
  /** 'project' groups rows under their project; 'time' (the default here, the historical list) is
   *  flat by recency. The sidebar passes the persisted `settings.sidebarClosedGrouping`. */
  mode?: ClosedHistoryMode
  onModeChange?(mode: ClosedHistoryMode): void
  /** The sidebar's filter text: closed rows are searched too, so a session whose name you forgot
   *  can be found by its project's name. */
  query?: string
  isGroupCollapsed?(projectId: string): boolean
  onToggleGroup?(projectId: string, currentlyCollapsed: boolean): void
}

type SessionRow = Extract<ClosedHistoryRow, { kind: 'session' }>
type ProjectRow = Extract<ClosedHistoryRow, { kind: 'project' }>

const activate = (fn: () => void) => (e: React.KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') fn()
}

function matchesQuery(row: ClosedHistoryRow, needle: string): boolean {
  if (!needle) return true
  const project = row.kind === 'project' ? row.project : undefined
  const hay =
    row.kind === 'project'
      ? `${project!.name} ${project!.cwd ?? ''}`
      : `${row.entry.node.title} ${row.entry.node.kind} ${row.entry.node.cwd ?? ''}`
  return hay.toLowerCase().includes(needle)
}

/** Sidebar section listing recently closed projects (tabs) and recently closed sessions
 *  (terminal/agent/… nodes deleted from a still-open project), either grouped by project or merged
 *  by recency. Renders nothing when there's no history at all — an empty "Recently closed" header
 *  would be dead chrome on every fresh install. */
export function ClosedHistorySection(props: ClosedHistorySectionProps): JSX.Element | null {
  const allRows = mergeClosedHistory(props.projects)
  if (!allRows.length) return null
  const mode = props.mode ?? 'time'
  const needle = props.query?.trim().toLowerCase() ?? ''
  const projectNames = new Map(props.projects.map((p) => [p.id, p.name]))

  const groups = mode === 'project' ? groupClosedHistory(props.projects, { query: needle }) : []
  // Flat mode: a session also matches by its project's name, the same rule the grouped view uses.
  const rows =
    mode === 'time'
      ? allRows.filter(
          (r) =>
            matchesQuery(r, needle) ||
            (r.kind === 'session' &&
              (projectNames.get(r.projectId) ?? '').toLowerCase().includes(needle))
        )
      : []
  const shown = mode === 'project' ? groups.reduce((n, g) => n + g.count, 0) : rows.length

  const ageOf = (at: number): string =>
    sessionStateAgeLabel(at >= 0 ? at : undefined, props.nowMs) ?? ''

  const glyph = (p: Project): JSX.Element => (
    // Same className the sidebar's own project rows pass (SessionsSidebar's ss-group__head).
    // ProjectGlyph carries no box CSS of its own, so without it the monogram fallback renders as a
    // bare colored span instead of the 18px circular badge every other project row shows. `size`
    // is not the substitute: it only sets the EMOJI font-size.
    <ProjectGlyph icon={p.icon} color={p.color} name={p.name} variant="monogram" className="ss-group__monogram" />
  )

  const deleteProjectButton = (projectId: string): JSX.Element => (
    <button
      className="sessions-sidebar__history-del"
      aria-label="Discard"
      title="Delete permanently (ends its sessions)"
      onClick={(e) => {
        e.stopPropagation()
        props.onDeleteProject(projectId)
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      ×
    </button>
  )

  const projectRow = (row: ProjectRow): JSX.Element => (
    <div
      key={`project:${row.projectId}`}
      className="sessions-sidebar__history-item"
      role="button"
      tabIndex={0}
      title={row.project.cwd || row.project.name}
      onClick={() => props.onReopenProject(row.projectId)}
      onKeyDown={activate(() => props.onReopenProject(row.projectId))}
    >
      {glyph(row.project)}
      <span className="sessions-sidebar__history-name">{row.project.name}</span>
      <span className="sessions-sidebar__history-age">{ageOf(row.closedAt)}</span>
      {deleteProjectButton(row.projectId)}
    </div>
  )

  const sessionRow = (row: SessionRow, opts: { nested?: boolean; projectName?: string }): JSX.Element => {
    const reopen = (): void => props.onReopenSession(row.projectId, row.entry.id)
    // Issue #531: a closed agent session's conversation is still on disk, and this is the way back
    // to it. Rendered DISABLED with the reason when it cannot be read rather than omitted — a
    // missing control teaches nothing. Absent only for a node that never had a transcript.
    const t = closedTranscriptTarget(row.entry)
    return (
      <div
        key={`session:${row.entry.id}`}
        className={`sessions-sidebar__history-item${opts.nested ? ' sessions-sidebar__history-item--nested' : ''}`}
        role="button"
        tabIndex={0}
        title={row.entry.node.cwd || row.entry.node.title}
        onClick={reopen}
        onKeyDown={activate(reopen)}
      >
        <span className="sessions-sidebar__history-name">{row.entry.node.title || row.entry.node.kind}</span>
        {opts.projectName && (
          <span className="sessions-sidebar__history-project">{opts.projectName}</span>
        )}
        <span className="sessions-sidebar__history-age">{ageOf(row.closedAt)}</span>
        {!(!t.ok && t.kind === 'no-agent') && (
          <button
            className="sessions-sidebar__history-transcript"
            aria-label="Read transcript"
            title={t.ok ? 'Read this session’s transcript' : t.reason}
            disabled={!t.ok}
            onClick={(e) => {
              e.stopPropagation()
              if (t.ok) props.onOpenTranscript(row.projectId, row.entry.id)
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            💬
          </button>
        )}
        <button
          className="sessions-sidebar__history-del"
          aria-label="Discard"
          onClick={(e) => {
            e.stopPropagation()
            props.onDiscardSession(row.projectId, row.entry.id)
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          ×
        </button>
      </div>
    )
  }

  const group = (g: ClosedHistoryGroup): JSX.Element => {
    // A search shows every match: a collapsed group would hide exactly what was searched for.
    const collapsed = !needle && (props.isGroupCollapsed?.(g.projectId) ?? false)
    const toggle = (): void => props.onToggleGroup?.(g.projectId, collapsed)
    return (
      <div key={`group:${g.projectId}`} className="sessions-sidebar__history-group">
        <div
          className="sessions-sidebar__history-ghead"
          role="button"
          tabIndex={0}
          aria-expanded={!collapsed}
          title={g.project.cwd || g.project.name}
          onClick={toggle}
          onKeyDown={activate(toggle)}
        >
          <span className="sessions-sidebar__chevron" aria-hidden="true">
            {collapsed ? '▶' : '▼'}
          </span>
          {glyph(g.project)}
          <span className="sessions-sidebar__history-name sessions-sidebar__history-gname">{g.project.name}</span>
          {g.sessions.length > 0 && <span className="sessions-sidebar__count">{g.sessions.length}</span>}
          {g.projectClosed ? (
            <>
              <button
                className="sessions-sidebar__history-reopen"
                title="This project’s tab is closed. Reopen it"
                onClick={(e) => {
                  e.stopPropagation()
                  props.onReopenProject(g.projectId)
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                Reopen
              </button>
              {deleteProjectButton(g.projectId)}
            </>
          ) : (
            <span className="sessions-sidebar__history-age">{ageOf(g.latestAt)}</span>
          )}
        </div>
        {!collapsed && g.sessions.map((s) => sessionRow(s, { nested: true }))}
      </div>
    )
  }

  const modeButton = (m: ClosedHistoryMode, label: string): JSX.Element => (
    <button
      className={`sessions-sidebar__history-mode${mode === m ? ' is-on' : ''}`}
      aria-pressed={mode === m}
      onClick={(e) => {
        e.stopPropagation()
        props.onModeChange?.(m)
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {label}
    </button>
  )

  return (
    <div className="sessions-sidebar__history">
      <div
        className="sessions-sidebar__history-head"
        role="button"
        tabIndex={0}
        onClick={props.onToggleCollapse}
        onKeyDown={activate(props.onToggleCollapse)}
      >
        <span className="sessions-sidebar__chevron" aria-hidden="true">
          {props.collapsed ? '▶' : '▼'}
        </span>
        <span className="sessions-sidebar__history-title">Recently closed</span>
        <span className="sessions-sidebar__count">{needle ? `${shown}/${allRows.length}` : allRows.length}</span>
        {props.onModeChange && !props.collapsed && (
          <span className="sessions-sidebar__history-modes" role="group" aria-label="Group closed items">
            {modeButton('time', 'By time')}
            {modeButton('project', 'By project')}
          </span>
        )}
      </div>
      {!props.collapsed && (
        <div className="sessions-sidebar__history-list">
          {shown === 0 && <div className="sessions-sidebar__history-empty">Nothing closed matches “{props.query?.trim()}”.</div>}
          {mode === 'project'
            ? groups.map(group)
            : rows.map((row) =>
                row.kind === 'project'
                  ? projectRow(row)
                  : sessionRow(row, { projectName: projectNames.get(row.projectId) })
              )}
        </div>
      )}
    </div>
  )
}
