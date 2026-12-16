import { useMemo, useState } from 'react'
import { useAgentNodes } from '../state/agentNodes'
import { subagentFoldKey, useSubagentFold } from '../state/subagentFold'
import { requestOpenSubagent, subagentRowsFor, subagentRowsSig, type SubagentRow } from '../lib/subagentRows'
import { IconChevronDown, IconChevronRight, IconCircleCheck } from './icons'

export interface SubagentRowsProps {
  /** The agent node whose subagents these are. */
  parentNodeId: string
  /**
   * `sidebar`: indented rows under the node's session row (type · task, a working dot or a done mark).
   * `list`: the kanban card modal's compact list, under a heading, with the state in words.
   *
   * Neither grows with the fan-out (issue #1479): past a few rows the list scrolls inside a capped
   * height, and a row above it folds it away. See `SubagentRows` for each surface's default.
   */
  variant?: 'sidebar' | 'list'
  /** Runs before the canvas is asked to open the card (the card modal closes and leaves the board). */
  onBeforeOpen?: () => void
}

function rowTitle(r: SubagentRow): string {
  return `${r.type}${r.label ? ` — ${r.label}` : ''} (${r.state}). Open its card on the canvas.`
}

function countLabel(rows: SubagentRow[]): string {
  const working = rows.filter((r) => r.state === 'working').length
  const done = rows.length - working
  return [working && `${working} working`, done && `${done} done`].filter(Boolean).join(' · ')
}

/**
 * The sidebar draws up to this many rows exactly as before (they cannot crowd anything out); a
 * longer list gets the summary row that folds it and the capped, scrolling list under it.
 */
export const SIDEBAR_FOLD_ABOVE = 5

/**
 * A capped list opens at its first working row: in start order the running ones sit at the END,
 * under the few rows the cap shows, and they are what the list is opened for. A ref callback with a
 * stable identity, so it runs when the list element mounts (the list opening) and never again: a
 * row finishing or starting must not move a list the person is scrolling.
 *
 * Moves the LIST's own scroll offset only. `scrollIntoView` would also scroll every scrolling
 * ancestor, which for the sidebar rows is the whole sidebar. From LAYOUT offsets, never
 * `getBoundingClientRect`: the card modal mounts mid pop-in (`kanban-pop` scales it), and a
 * transformed rect put the list 21px short of the row at thirty rows.
 */
function openAtFirstWorking(list: HTMLDivElement | null): void {
  const row = list?.querySelector<HTMLElement>('.subagent-row--working')
  if (!list || !row) return
  // Both offsets are from the same offset parent, unless the list is that parent itself.
  list.scrollTop = row.offsetParent === list ? row.offsetTop : row.offsetTop - list.offsetTop
}

/** The cards "Clear finished" would take: finished and not open (an open card is pinned). */
function clearableFinished(
  s: { byId: Record<string, { parentNodeId: string; state: string }>; expanded: Record<string, boolean> },
  parentNodeId: string
): number {
  let n = 0
  for (const id in s.byId) {
    const v = s.byId[id]
    if (v.parentNodeId === parentNodeId && v.state === 'done' && !s.expanded[id]) n++
  }
  return n
}

/**
 * The subagents of one agent node, one row per card the canvas draws for it (`useAgentNodes`, the
 * DEFAULT store: a relay tab's nodes have no cards there, so they get no rows). A click asks the
 * canvas to go to the parent node and open the card (`nodeterm:open-subagent`). Renders nothing for
 * a node with no cards, so a session row's height is untouched.
 *
 * Subscribes through `subagentRowsSig`, a primitive, never the store's whole `byId`: a chunk of
 * another subagent's output, or another node's card finishing, re-renders nothing here.
 *
 * **Bounded on both surfaces (issue #1479).** An orchestrator's list grew by a row per call until
 * the card modal's terminal had no height left, and until one session's rows pushed every other
 * session out of the sidebar. The rows now sit in a list with a capped height and its own scroll
 * (CSS), under a row that folds it:
 * - `list` (card modal): always under the "Subagents" heading. Folded or open is decided ONCE, when
 *   the card opens: folded unless a subagent is working at that moment. It does not follow the
 *   state afterwards, on purpose: every change of this section's height resizes the live terminal
 *   under it (and the agent's TUI redraws), so only the person's click moves it.
 * - `sidebar`: up to `SIDEBAR_FOLD_ABOVE` rows are drawn as they always were. A longer list gets a
 *   summary row and follows the state live: open while something is working, folded once nothing
 *   is (nothing resizes there, and a finished fan-out is one line instead of thirty).
 * On both, a click on the fold row is the person's choice for that node and wins from then on
 * (`useSubagentFold`, this app run).
 */
export function SubagentRows({ parentNodeId, variant = 'sidebar', onBeforeOpen }: SubagentRowsProps): JSX.Element | null {
  const sig = useAgentNodes((s) => subagentRowsSig(s.byId, parentNodeId))
  // The signature carries everything a row draws, so reading the store again here is exact.
  const rows = useMemo(
    () => (sig ? subagentRowsFor(useAgentNodes.getState().byId, parentNodeId) : []),
    [sig, parentNodeId]
  )
  const working = useMemo(() => rows.filter((r) => r.state === 'working').length, [rows])
  const choice = useSubagentFold((s) => s.choice[subagentFoldKey(variant, parentNodeId)])
  // The card modal's default, fixed when this list opens for a node (see above). Re-decided when
  // the same mounted list is handed another node: the "previous prop in state" pattern, where a
  // set during render makes React render again at once and drop this pass.
  const [opened, setOpened] = useState(() => ({ id: parentNodeId, folded: working === 0 }))
  if (opened.id !== parentNodeId) setOpened({ id: parentNodeId, folded: working === 0 })
  // Only the modal's list offers "Clear finished"; a sidebar row subscribes to a constant.
  const clearable = useAgentNodes((s) => (variant === 'list' ? clearableFinished(s, parentNodeId) : 0))
  if (rows.length === 0) return null

  const collapsed = choice ?? (variant === 'list' ? opened.folded : working === 0)
  const toggle = (e: { stopPropagation(): void }): void => {
    e.stopPropagation()
    useSubagentFold.getState().setFolded(variant, parentNodeId, !collapsed)
  }

  const items = rows.map((r) => (
    <button
      key={r.id}
      type="button"
      className={`subagent-row subagent-row--${r.state}`}
      title={rowTitle(r)}
      aria-label={`${r.type}${r.label ? `: ${r.label}` : ''}, ${r.state}`}
      draggable={false}
      onClick={(e) => {
        e.stopPropagation()
        onBeforeOpen?.()
        requestOpenSubagent(parentNodeId, r.id)
      }}
    >
      {r.state === 'working' ? (
        // A STATIC mark, never a spinner: a subagent can run for many minutes, and one looping
        // animation keeps a focused window producing frames at display rate (issue #1454).
        <span className="subagent-row__working" aria-hidden="true" />
      ) : (
        <span className="subagent-row__done" aria-hidden="true">
          <IconCircleCheck />
        </span>
      )}
      <span className="subagent-row__type">{r.type}</span>
      {r.label && (
        <>
          <span className="subagent-row__sep" aria-hidden="true">
            ·
          </span>
          <span className="subagent-row__label">{r.label}</span>
        </>
      )}
      {variant === 'list' && <span className="subagent-row__state">{r.state}</span>}
    </button>
  ))

  if (variant === 'list') {
    return (
      // A long run fans out dozens of subagents: the list scrolls inside a capped height (CSS) so it
      // never pushes the card's own body off the modal, and the heading folds it away entirely.
      <section className="card-subagents" aria-label="Subagents">
        <div className="card-subagents__head">
          <button type="button" className="card-subagents__header" aria-expanded={!collapsed} onClick={toggle}>
            <span className="card-subagents__chevron" aria-hidden="true">
              {collapsed ? <IconChevronRight /> : <IconChevronDown />}
            </span>
            <span className="card-subagents__title">Subagents</span>
            <span className="card-subagents__count">{countLabel(rows)}</span>
          </button>
          {clearable > 0 && (
            // The turn boundary's own clear (`clearFinishedForParent`), on demand: the finished
            // cards go from this list, the sidebar and the canvas, exactly as they would when the
            // next turn starts, or one by one under "Hide finished subagent cards". A card the
            // person has open is pinned and stays, so it is not counted in `clearable` either.
            <button
              type="button"
              className="card-subagents__clear"
              title="Remove the finished subagents from this list and the canvas. One whose card is open stays."
              onClick={(e) => {
                e.stopPropagation()
                useAgentNodes.getState().clearFinishedForParent(parentNodeId)
              }}
            >
              Clear finished
            </button>
          )}
        </div>
        {!collapsed && (
          <div className="card-subagents__list" ref={openAtFirstWorking}>
            {items}
          </div>
        )}
      </section>
    )
  }
  if (rows.length <= SIDEBAR_FOLD_ABOVE) {
    return (
      <div className="ss-subagents" role="group" aria-label="Subagents">
        {items}
      </div>
    )
  }
  return (
    <div className="ss-subagents ss-subagents--long" role="group" aria-label="Subagents">
      <button
        type="button"
        className="ss-subagents__header"
        aria-expanded={!collapsed}
        title={collapsed ? 'Show the subagents' : 'Hide the subagents'}
        draggable={false}
        onClick={toggle}
      >
        <span className="ss-subagents__chevron" aria-hidden="true">
          {collapsed ? <IconChevronRight /> : <IconChevronDown />}
        </span>
        {/* The board chip's wording (`kanban/SubagentChip.tsx`). */}
        <span className="ss-subagents__count">
          {rows.length} subagents
          {working > 0 && (
            <>
              {' · '}
              <strong className="ss-subagents__working">{working} working</strong>
            </>
          )}
        </span>
      </button>
      {!collapsed && (
        <div className="ss-subagents__list" ref={openAtFirstWorking}>
          {items}
        </div>
      )}
    </div>
  )
}
