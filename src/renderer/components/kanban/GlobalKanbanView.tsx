import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { BridgeLink, CanvasNodeState, ProjectKanban } from '@shared/types'
import { AGENT_CONFIG, BUILTIN_AGENT_IDS, type AgentId } from '@shared/agents/config'
import { useProjects } from '../../state/projects'
import { useSettings } from '../../state/settings'
import { useBoardWallpaperStyle } from '../../state/wallpaper'
import { AerialWallpaper } from '../AerialWallpaper'
import {
  addColumn, assignNodes, assignedTo, boardLabels, cardMatchesLabelFilter, cardMeta, columnForNode,
  compareSwimlanePriority, deleteColumn, labelsForCard, moveColumn,
  nextColumnColor, pruneAssignments, recolorColumn, renameColumn, swimlanePriorityTier, unassigned, defaultKanban, AT_COLUMN_END
} from '../../lib/kanban'
import { KanbanColumn, type KanbanLane } from './KanbanColumn'
import { SessionCard } from './SessionCard'
import { toKanbanSessionState } from '../../canvas/toKanbanSessionState'
import { createAgentNode, createBrowserNode, createStickyNode, createTerminalNode, flowToNodeStates, resolveNewNodeAccount } from '../../state/workspace'
import { markCanvasCovered } from '../../lib/canvasCovered'
import { showCanvas, useViewMode } from '../../state/viewMode'
import { KanbanScopeSwitch } from './KanbanScopeSwitch'
import { agentStatusForProject, sessionForProject, useSessionRegistryVersion } from '../../session/session'
import { ProjectSessionScope } from '../../session/owning-project'
import { isHostedReadOnly } from '../../state/hostedTeams'
import { activePermissionMode } from '../../state/permissionMode'
import { CardModal } from './CardModal'
import { ContextMenu, type MenuItem } from '../ContextMenu'
import { IconAgent, IconNote, IconTerminal, IconWeb } from '../icons'
import { buildBulkCardMenuItems, buildCardMenuItems, bulkMoveTargets } from './cardMenu'
import { CardSelectionBar } from './CardSelectionBar'
import { useCardSelection } from './useCardSelection'
import { dragGroup, inBoardOrder } from '../../lib/cardSelection'
import { useBoardLog } from '../../state/boardLog'
import { boardLogEvents } from '../../lib/boardLogDiff'
import { markWorkspaceDirty } from '../../state/workspaceDirty'
import type { KanbanCreateChoice, KanbanSession } from './KanbanView'
import type { NodeIcon } from '@shared/node-icon'
import { columnCategory } from '@shared/kanban-category'
import { NO_STATIONS, stationsByOpener, type TeamStation } from '../../lib/teamProgress'
import { stationNodeFromState } from '../../state/teamStations'

/**
 * Global (Omni) Kanban overview — one swimlane per open project.
 *
 * Three surfaces:
 * - Desktop: full (pure renderer + workspace.save; same stack as per-project KanbanView).
 * - Server Edition: works as-is (same renderer bundle via bridge, no Electron-specific code).
 * - Mobile (nodeterm-ios, private repo): N/A — no canvas/kanban there (separate transport protocol).
 *
 * Closed projects (`p.closed`) are filtered out — an open board that showed closed lanes would
 * surface parked sessions the user deliberately hid. Board writes (column/boardLog) go to the
 * owning project's `.nodeterm/project.json` (`useProjects.setProjectKanban` → `markWorkspaceDirty` →
 * debounced `workspace.save`), so a cross-project drag is a write in that project's repo — intentional
 * (the board file travels with the repo, like per-project kanban already does). A card modal for a
 * non-active SSH project co-attaches via `ModalTerminal`'s transport — if its ControlMaster is down,
 * core refuses with `PtyCreateResult.unavailable` (`requireRemote` rule) and the modal shows no
 * session rather than a local shell fallback; verified by the `create`/`join` contract in
 * `src/core/pty-manager.ts` (`requireRemote` refuses, never falls through to local tmux).
 */

// One swimlane = one project's board
interface SwimlaneProps {
  projectId: string
  projectName: string
  projectIndex: number
  projectColor?: string
  board: ProjectKanban
  sessions: KanbanSession[]
  /** The project's persisted ropes and nodes — the source of each card's team-progress ring
   *  (lib/teamProgress). The ropes are hand-editable input; the reader tolerates anything. */
  ropes?: BridgeLink[]
  nodes: CanvasNodeState[]
  onChangeBoard: (projectId: string, next: ProjectKanban) => void
  onOpenNode: (nodeId: string, projectId: string) => void
  onCreateNode: (projectId: string, choice: KanbanCreateChoice, columnId: string | null) => void
  onDeleteNode: (projectId: string, nodeId: string) => void
  /** Delete several of this lane's cards at once (multi-select) — one confirm for all of them. */
  onDeleteNodes: (projectId: string, nodeIds: string[]) => void
  /** The lane that holds the overview's ONE multi-selection (null = none). Cards of different
   *  projects cannot be moved together (their columns are different boards), so picking a card in
   *  another lane starts over there: a lane that is not the owner drops its selection. */
  selectionOwner: string | null
  onSelectionOwner: (projectId: string) => void
  onRenameNode: (projectId: string, nodeId: string, title: string) => void
  onEditSticky: (projectId: string, nodeId: string, text: string) => void
  onBrowserNav: (projectId: string, nodeId: string, patch: { url?: string; title?: string }) => void
  onSetIcon: (projectId: string, nodeId: string, icon: NodeIcon | undefined) => void
  /** This lane's open card modal (null = none). Owned by the overview, not the lane: the modal is
   *  ONE app-wide fact (Canvas's `setKanbanModalNode`), and N lanes each reporting their own
   *  `null` would clobber whichever lane actually has one open. */
  modalNodeId: string | null
  onModalChange: (projectId: string, nodeId: string | null, view?: 'md') => void
  /** This lane's open card modal should start on its ⌘M view (the card menu's row asked for it). */
  modalView?: 'md'
  /** Team progress computed by the caller from LIVE canvas ropes — set for the active project's
   *  lane only; other lanes derive it from their persisted ropes. */
  liveTeams?: ReadonlyMap<string, readonly TeamStation[]>
  highlight?: boolean
  /** Canvas's node rows for a card (lib/nodeActionItems, BOARD_NODE_ACTION_IDS), asked for THIS
   *  lane's project: a background lane gets its stored nodes, its own session source and its own
   *  write router, so nothing acts on the canvas of another project. */
  nodeActionItems?: (nodeId: string, projectId: string) => MenuItem[]
  /** The card modal's ⋯ session rows (BOARD_MODAL_ACTION_IDS), asked for this lane's project. */
  sessionActionItems?: (nodeId: string, projectId: string) => MenuItem[]
  /** "Name with AI" on a card of this lane. */
  onAiName?: (projectId: string, nodeId: string) => void
  /** Set a card's node color (the card modal's Color button), routed by the lane's project. */
  onSetColor?: (projectId: string, nodeId: string, color: string) => void
  /** Start a card's held launch now (its QUEUED chip's ▶) — Canvas's `run` path, headless for a
   *  background lane. */
  onRunQueued?: (projectId: string, nodeId: string) => void
}

const EMPTY_SWIMLANE_COLLAPSE_MS = 2 * 60 * 1000
const NO_CARDS: KanbanSession[] = []
const NO_LABELS: ReturnType<typeof labelsForCard> = []
const defaultBoards = new Map<string, ProjectKanban>()
const storedSessionsCache = new WeakMap<readonly CanvasNodeState[], KanbanSession[]>()

function defaultBoardFor(projectId: string): ProjectKanban {
  let b = defaultBoards.get(projectId)
  if (!b) {
    b = defaultKanban(projectId)
    defaultBoards.set(projectId, b)
  }
  return b
}

function storedSessionsFor(nodes: readonly CanvasNodeState[]): KanbanSession[] {
  let cached = storedSessionsCache.get(nodes)
  if (!cached) {
    cached = nodes.map((n) => toKanbanSessionState(n as never)).filter((s): s is KanbanSession => s !== null)
    storedSessionsCache.set(nodes, cached)
  }
  return cached
}

const projectActivityAt: Record<string, number> = {}
const prevProjectBoardSig = new Map<string, string>()

function boardActivitySig(board: ProjectKanban | undefined): string {
  return board?.assignments.map((a) => `${a.nodeId}:${a.columnId}`).join('|') ?? ''
}

function touchProjectActivity(projectId: string, at = Date.now()): number {
  projectActivityAt[projectId] = at
  return at
}

function syncProjectBoardActivity(projects: readonly { id: string; kanban?: ProjectKanban }[]): void {
  for (const p of projects) {
    const sig = boardActivitySig(p.kanban)
    const prev = prevProjectBoardSig.get(p.id)
    if (prev === undefined) {
      prevProjectBoardSig.set(p.id, sig)
    } else if (prev !== sig) {
      prevProjectBoardSig.set(p.id, sig)
      touchProjectActivity(p.id)
    }
  }
}

syncProjectBoardActivity(useProjects.getState().projects)
useProjects.subscribe((state) => {
  syncProjectBoardActivity(state.projects)
})

const Swimlane = memo(function Swimlane({
  projectId, projectName, projectIndex, projectColor, board, sessions, ropes, nodes, onChangeBoard, onOpenNode, onCreateNode, onDeleteNode, onDeleteNodes, selectionOwner, onSelectionOwner, onRenameNode, onEditSticky, onBrowserNav, onSetIcon, modalNodeId, modalView, onModalChange, liveTeams, highlight, nodeActionItems, sessionActionItems, onAiName, onSetColor, onRunQueued
}: SwimlaneProps) {
  const dragRef = useRef<{ kind: 'column'; id: string } | { kind: 'card'; id: string } | null>(null)
  const setModalNodeId = useCallback(
    (nodeId: string | null, view?: 'md') => onModalChange(projectId, nodeId, view),
    [onModalChange, projectId]
  )
  const [cardMenu, setCardMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null)
  const [labelFilter, setLabelFilter] = useState<string[]>([])
  const [collapsed, setCollapsed] = useState(() => sessions.length === 0)
  const prevSessionCountRef = useRef(sessions.length)
  useEffect(() => {
    const prev = prevSessionCountRef.current
    prevSessionCountRef.current = sessions.length
    if (sessions.length === 0 && prev > 0) {
      setCollapsed(true)
    } else if (sessions.length > 0 && prev === 0) {
      setCollapsed(false)
    }
  }, [sessions.length])
  useEffect(() => {
    if (sessions.length > 0 || collapsed) return
    const timer = setTimeout(() => setCollapsed(true), EMPTY_SWIMLANE_COLLAPSE_MS)
    return () => clearTimeout(timer)
  }, [sessions.length, collapsed])
  const activePortsProjectId = useProjects((s) => s.activeProjectId)
  // The card face's Ports chip, for the active project's lane only: the dev-port scanner covers the
  // project on the canvas and nothing else, so a background lane would show a stale or empty list.
  const portsRemote = useProjects((s) => !!s.getProject(projectId)?.ssh)
  // A relay / team lane's cards show no subagent chip (SessionCard's `relayProject`). A lane is a
  // project the store holds, where this is `isRemoteProjectId`'s answer.
  const relayProject = useProjects((s) => !!s.getProject(projectId)?.remote)
  const cardPorts = useMemo(
    () => (projectId === activePortsProjectId ? { projectId, remote: portsRemote } : undefined),
    [projectId, activePortsProjectId, portsRemote]
  )
  const openPort = useCallback(
    (nodeId: string, url: string) => {
      window.dispatchEvent(new CustomEvent('nodeterm:open-url-node', { detail: { url, sourceNodeId: nodeId } }))
      onOpenNode(nodeId, projectId)
    },
    [onOpenNode, projectId]
  )
  // Stable per lane, because SessionCard is memoized.
  const runQueued = useMemo(
    () => (onRunQueued ? (nodeId: string) => onRunQueued(projectId, nodeId) : undefined),
    [onRunQueued, projectId]
  )
  const customAgents = useSettings((s) => s.settings.customAgents)
  const disabledAgents = useSettings((s) => s.settings.disabledAgents)

  const requestedCardNodeId = useViewMode((s) => s.requestedCardNodeId)
  const kanbanLayout = useViewMode((s) => s.kanbanLayout)
  useEffect(() => {
    if (!requestedCardNodeId) return
    if (sessions.some(s => s.id === requestedCardNodeId)) {
      setModalNodeId(requestedCardNodeId)
      useViewMode.getState().clearCardRequest()
    }
  }, [requestedCardNodeId, sessions, setModalNodeId])

  const byId = useMemo(() => new Map(sessions.map(s => [s.id, s])), [sessions])
  // Team progress per opener. The previous map is threaded back in so an unchanged team keeps its
  // array identity and the memoized card does not re-render.
  const teamsRef = useRef<ReadonlyMap<string, readonly TeamStation[]>>()
  const teams = useMemo(() => {
    if (liveTeams) return liveTeams
    teamsRef.current = stationsByOpener(ropes, Array.isArray(nodes) ? nodes.map(stationNodeFromState) : [], teamsRef.current)
    return teamsRef.current
  }, [liveTeams, ropes, nodes])
  const travel = useCallback((nodeId: string) => onOpenNode(nodeId, projectId), [onOpenNode, projectId])
  // The agent-status store of the session this LANE's project belongs to — a lane is not the
  // active project, and a team lane's cards read its relay session's store (they share node ids
  // with the handed-off SSH project, whose entries are the default store's).
  const registryVersion = useSessionRegistryVersion()
  const statusStore = useMemo(
    () => agentStatusForProject(projectId).store,
    // `registryVersion`: a reconnect swaps the project's session (and its store) under the same id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, registryVersion]
  )
  const sessionIds = useMemo(() => sessions.map(s => s.id), [sessions])

  const paletteLabels = useMemo(() => boardLabels(board), [board])
  const localFilterKeys = useMemo(() => new Set(paletteLabels.map(l => `local:${l.id}`)), [paletteLabels])
  const activeLocalFilter = useMemo(() => labelFilter.filter(id => localFilterKeys.has(id)).map(k => k.slice(6)), [labelFilter, localFilterKeys])

  const labelsByCard = useMemo(() => {
    const m = new Map<string, ReturnType<typeof labelsForCard>>()
    if (Array.isArray(board.meta)) {
      for (const entry of board.meta) {
        if (!entry?.nodeId) continue
        const l = labelsForCard(board, entry.nodeId)
        if (l.length) m.set(entry.nodeId, l)
      }
    }
    return m
  }, [board])

  const commit = useCallback((next: ProjectKanban) => {
    onChangeBoard(projectId, pruneAssignments(next, sessionIds))
  }, [onChangeBoard, projectId, sessionIds])

  const createOptions = useMemo(() => [
    ...BUILTIN_AGENT_IDS.filter(id => !disabledAgents.includes(id)).map(id => ({
      key: id, label: AGENT_CONFIG[id].label, choice: { kind: 'agent', agentId: id } as KanbanCreateChoice, icon: <IconAgent />
    })),
    ...customAgents.filter(a => !disabledAgents.includes(a.id)).map(a => ({
      key: a.id, label: a.label, choice: { kind: 'agent', agentId: a.id } as KanbanCreateChoice, icon: <IconAgent />
    })),
    { key: 'terminal', label: 'Terminal', choice: { kind: 'terminal' } as KanbanCreateChoice, icon: <IconTerminal /> },
    { key: 'browser', label: 'Browser', choice: { kind: 'browser' } as KanbanCreateChoice, icon: <IconWeb /> },
    { key: 'sticky', label: 'Sticky note', choice: { kind: 'sticky' } as KanbanCreateChoice, icon: <IconNote /> }
  ], [customAgents, disabledAgents])

  const columnCards = useMemo(() => {
    const vis = (ids: string[]) => activeLocalFilter.length ? ids.filter(id => cardMatchesLabelFilter(board, id, activeLocalFilter)) : ids
    const toCards = (ids: string[]) => {
      const cards = ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : [])
      return cards.length ? cards : NO_CARDS
    }
    return {
      ungrouped: toCards(vis(unassigned(board, sessionIds))),
      byColumn: new Map(board.columns.map(c => [c.id, toCards(vis(assignedTo(board, c.id)))]))
    }
  }, [board, byId, sessionIds, activeLocalFilter])

  // Multi-select over this lane's cards, in the order the lane shows them (a collapsed lane shows
  // none, so collapsing drops its selection — a bulk action never reaches a card out of sight).
  const boardOrder = useMemo(
    () => collapsed
      ? []
      : [...columnCards.ungrouped, ...board.columns.flatMap(c => columnCards.byColumn.get(c.id) ?? [])].map(c => c.id),
    [collapsed, columnCards, board.columns]
  )
  const selection = useCardSelection(boardOrder)
  const selectedInOrder = useMemo(() => inBoardOrder(boardOrder, selection.ids), [boardOrder, selection.ids])
  const selectedRef = useRef<{ ids: readonly string[]; order: readonly string[] }>({ ids: [], order: [] })
  selectedRef.current = { ids: selection.ids, order: boardOrder }
  const selecting = selection.ids.length > 0
  const clearSelection = selection.clear
  useEffect(() => {
    if (selecting) onSelectionOwner(projectId)
  }, [selecting, projectId, onSelectionOwner])
  useEffect(() => {
    if (selectionOwner !== projectId) clearSelection()
  }, [selectionOwner, projectId, clearSelection])

  const handleCardDragStart = useCallback((id: string) => { dragRef.current = { kind: 'card', id } }, [])
  const handleColumnDragStart = useCallback((id: string) => { dragRef.current = { kind: 'column', id } }, [])
  const handleDragEnd = useCallback(() => { dragRef.current = null }, [])
  const handleCardContext = useCallback((id: string, x: number, y: number) => setCardMenu({ nodeId: id, x, y }), [])
  const handleCreate = useCallback(
    (choice: KanbanCreateChoice, colId: string | null) => onCreateNode(projectId, choice, colId),
    [onCreateNode, projectId]
  )
  const handleRenameColumn = useCallback((id: string, t: string) => commit(renameColumn(board, id, t)), [board, commit])
  const handleRecolorColumn = useCallback((id: string, c: string) => commit(recolorColumn(board, id, c)), [board, commit])
  const handleDeleteColumn = useCallback((id: string) => commit(deleteColumn(board, id)), [board, commit])

  const dropOnColumn = useCallback((columnId: string | null) => {
    const drag = dragRef.current; dragRef.current = null; if (!drag) return
    if (drag.kind === 'column') {
      if (columnId !== null) commit(moveColumn(board, drag.id, columnId))
    } else {
      // Dragging one of several selected cards carries the whole selection.
      commit(assignNodes(board, dragGroup(selectedRef.current.order, selectedRef.current.ids, drag.id), columnId, AT_COLUMN_END))
    }
  }, [board, commit])

  const dropAtCard = useCallback((columnId: string | null, targetNodeId: string, side: 'before' | 'after') => {
    const drag = dragRef.current; dragRef.current = null; if (!drag) return
    if (drag.kind === 'column') {
      if (columnId !== null) commit(moveColumn(board, drag.id, columnId))
      return
    }
    const ids = columnId === null ? unassigned(board, sessionIds) : assignedTo(board, columnId)
    let beforeId: string | typeof AT_COLUMN_END = targetNodeId
    if (side === 'after') {
      const i = ids.indexOf(targetNodeId)
      beforeId = i >= 0 && i + 1 < ids.length ? ids[i+1] : AT_COLUMN_END
    }
    commit(assignNodes(board, dragGroup(selectedRef.current.order, selectedRef.current.ids, drag.id), columnId, beforeId))
  }, [board, commit, sessionIds])

  const dropAtCardFor = useMemo(() => {
    const cache = new Map<string, (nodeId: string, side: 'before' | 'after') => void>()
    return (columnId: string | null) => {
      const key = columnId ?? '\u0000ungrouped'
      let bound = cache.get(key)
      if (!bound) { bound = (nodeId, side) => dropAtCard(columnId, nodeId, side); cache.set(key, bound) }
      return bound
    }
  }, [dropAtCard])

  const lanesByColumn = useMemo(() => {
    const buildLane = (columnId: string | null): KanbanLane[] => {
      const cards = columnId === null ? columnCards.ungrouped : columnCards.byColumn.get(columnId) ?? NO_CARDS
      const onDropAt = dropAtCardFor(columnId)
      const category = columnId === null ? undefined : columnCategory(board.columns.find(c => c.id === columnId))
      return [{
        sourceId: 'sessions' as const,
        count: cards.length,
        cards: cards.map(s => (
          <SessionCard
            key={s.id}
            session={s}
            meta={cardMeta(board, s.id)}
            labels={labelsByCard.get(s.id) ?? NO_LABELS}
            onOpen={setModalNodeId}
            selected={selection.set.has(s.id)}
            onSelectClick={selection.onSelectClick}
            onContext={handleCardContext}
            onDragStart={handleCardDragStart}
            onDragEnd={handleDragEnd}
            onDropAt={onDropAt}
            team={teams.get(s.id) ?? NO_STATIONS}
            onTravel={travel}
            columnCategory={category}
            ports={cardPorts}
            onOpenPort={openPort}
            onRunQueued={runQueued}
            statusStore={statusStore}
            relayProject={relayProject}
          />
        ))
      }]
    }
    const map = new Map<string | null, KanbanLane[]>()
    map.set(null, buildLane(null))
    for (const col of board.columns) {
      map.set(col.id, buildLane(col.id))
    }
    return map
  }, [
    board,
    columnCards,
    dropAtCardFor,
    labelsByCard,
    setModalNodeId,
    handleCardContext,
    handleCardDragStart,
    handleDragEnd,
    teams,
    travel,
    cardPorts,
    openPort,
    runQueued,
    statusStore,
    selection.set,
    selection.onSelectClick,
    relayProject
  ])
  const lanesFor = (columnId: string | null): KanbanLane[] => lanesByColumn.get(columnId) ?? []

  // The card menu both boards share (cardMenu.tsx), asked for THIS lane's project.
  const cardMenuItems = (nodeId: string): MenuItem[] => {
    const card = byId.get(nodeId)
    if (!card) return []
    // Same rule as the per-project board: a card inside a multi-card selection speaks for all.
    if (selectedInOrder.length > 1 && selection.set.has(nodeId)) {
      return buildBulkCardMenuItems({
        ids: selectedInOrder,
        board,
        commit,
        clear: selection.clear,
        remove: (ids) => onDeleteNodes(projectId, ids)
      })
    }
    return buildCardMenuItems({
      card,
      board,
      hidden: useSettings.getState().settings.hiddenNodeMenuItems,
      commit,
      openCard: setModalNodeId,
      openOnCanvas: (id) => onOpenNode(id, projectId),
      rename: (id, title) => onRenameNode(projectId, id, title),
      aiName: onAiName ? (id) => onAiName(projectId, id) : undefined,
      nodeActions: nodeActionItems ? (id) => nodeActionItems(id, projectId) : undefined,
      remove: (id) => onDeleteNode(projectId, id),
      select: { selected: selection.set.has(nodeId), toggle: selection.toggle }
    })
  }

  const toggleCollapsed = () => {
    document.getElementById(`swimlane-${projectId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    useViewMode.getState().setHighlightedSwimlaneId(projectId)
    setCollapsed((value) => !value)
  }
  return (
    <div
      id={`swimlane-${projectId}`}
      className={`kanban-swimlane${highlight ? ' kanban-swimlane--highlight' : ''}${collapsed ? ' kanban-swimlane--collapsed' : ''}`}
      style={{ ['--swimlane-color' as string]: projectColor || 'rgba(128,128,128,0.3)' }}
    >
      <div
        className="kanban-swimlane__header"
        role="button"
        tabIndex={0}
        aria-expanded={!collapsed}
        onClick={toggleCollapsed}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggleCollapsed()
        }}
        title={collapsed ? 'Expand swimlane' : 'Collapse swimlane'}
      >
        <span className="kanban-swimlane__toggle" aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        <span className="kanban-header__dot" style={{ background: projectColor || '#444' }} />
        <span className="kanban-header__name">{projectIndex}. {projectName}</span>
        <span className="kanban-swimlane__count">{sessions.length} sessions</span>
      </div>
      {!collapsed && (
        <div className={`kanban-board kanban-swimlane__board${kanbanLayout === 'vertical' ? ' kanban-board--vertical' : ''}`}>
          <div className="kanban-board__columns">
            <KanbanColumn
              column={null}
              lanes={lanesFor(null)}
              createOptions={createOptions}
              onCreate={handleCreate}
              onDragEnd={handleDragEnd}
              onDropOnColumn={dropOnColumn}
            />
            {board.columns.map(col => (
              <KanbanColumn
                key={col.id}
                column={col}
                lanes={lanesFor(col.id)}
                onRename={handleRenameColumn}
                onRecolor={handleRecolorColumn}
                onDelete={handleDeleteColumn}
                createOptions={createOptions}
                onCreate={handleCreate}
                onColumnDragStart={handleColumnDragStart}
                onDragEnd={handleDragEnd}
                onDropOnColumn={dropOnColumn}
              />
            ))}
            <button className="kanban-add-col" onClick={() => commit(addColumn(board, 'New column', nextColumnColor(board)))}>+ Add column</button>
          </div>
        </div>
      )}
      {selectedInOrder.length > 0 && (
        <CardSelectionBar
          count={selectedInOrder.length}
          moveTargets={bulkMoveTargets(board, selectedInOrder, commit)}
          onDelete={() => onDeleteNodes(projectId, selectedInOrder)}
          onClear={selection.clear}
        />
      )}
      {cardMenu && byId.has(cardMenu.nodeId) && (
        <ContextMenu x={cardMenu.x} y={cardMenu.y} zIndex={60} items={cardMenuItems(cardMenu.nodeId)} onClose={() => setCardMenu(null)} />
      )}
      {modalNodeId && byId.has(modalNodeId) && (
        // The overview renders under App's LOCAL provider: the modal runs under THIS lane's
        // project's session, so a team lane's terminal attaches to the host's core.
        <ProjectSessionScope projectId={projectId}>
        <CardModal
          projectName={projectName}
          projectColor={projectColor}
          session={byId.get(modalNodeId)!}
          projectId={projectId}
          columnTitle={columnForNode(board, modalNodeId)?.title ?? null}
          board={board}
          onChangeBoard={commit}
          onClose={() => setModalNodeId(null)}
          initialView={modalView}
          portsProjectId={projectId === activePortsProjectId ? projectId : undefined}
          onOpenCanvas={() => { setModalNodeId(null); onOpenNode(modalNodeId, projectId) }}
          onRename={(t) => onRenameNode(projectId, modalNodeId, t)}
          onEditSticky={(t) => onEditSticky(projectId, modalNodeId, t)}
          onBrowserNav={(patch) => onBrowserNav(projectId, modalNodeId, patch)}
          onSetIcon={(icon) => onSetIcon(projectId, modalNodeId, icon)}
          onSetColor={onSetColor ? (color) => onSetColor(projectId, modalNodeId, color) : undefined}
          sessionActions={sessionActionItems ? () => sessionActionItems(modalNodeId, projectId) : undefined}
          onRunQueued={runQueued ? () => runQueued(modalNodeId) : undefined}
          onDelete={() => onDeleteNode(projectId, modalNodeId)}
          onAiName={onAiName ? () => onAiName(projectId, modalNodeId) : undefined}
          team={teams.get(modalNodeId) ?? NO_STATIONS}
          onTravel={(nodeId) => { setModalNodeId(null); travel(nodeId) }}
        />
        </ProjectSessionScope>
      )}
    </div>
  )
})

/**
 * The ACTIVE project's lane, read from the live canvas rather than the store. React Flow is the
 * source of truth for the active project, and its edits (a sticky keystroke, a rename, a node the
 * board just created) reach `p.nodes` only at the next `commitActiveToStore` — ~800 ms later on
 * the autosave. A lane fed from the store therefore reverted the card modal's controlled sticky
 * textarea on every keystroke, and pruned the assignment of a card created a moment earlier.
 */
export interface GlobalKanbanLive {
  projectId: string
  sessions: KanbanSession[]
  teams: ReadonlyMap<string, readonly TeamStation[]>
}

export interface GlobalKanbanViewProps {
  live?: GlobalKanbanLive | null
  /** Canvas's node rows for a card (`boardNodeActionItems`), asked per lane's project.
   *  Optional: an overview with no canvas behind it offers none. */
  nodeActionItems?: (nodeId: string, projectId: string) => MenuItem[]
  /** Canvas's card-modal ⋯ session rows (`boardSessionActionItems`), asked per lane's project.
   *  Optional: no ⋯ button without it. */
  sessionActionItems?: (nodeId: string, projectId: string) => MenuItem[]
  /** Canvas's "Name with AI" for a card of any lane (`aiNameFromKanban`). Optional. */
  onAiName?: (projectId: string, nodeId: string) => void
  /** Canvas's color write for a card of any lane (`setCardColor`, routed per project). Optional. */
  onSetColor?: (projectId: string, nodeId: string, color: string) => void
  /** Start a card's held launch now (its QUEUED chip's ▶) — Canvas's `run` path, headless for a
   *  background lane. */
  onRunQueued?: (projectId: string, nodeId: string) => void
  /** Canvas's `setKanbanModalNode` — the same hook the per-project board reports to. It is what
   *  makes an open card "watched" (Eco must not hibernate it), wakes a hibernated agent on open,
   *  and points the dictation shortcut at the card instead of the selected canvas node. */
  onModalNodeChange?: (nodeId: string | null) => void
}

export const GlobalKanbanView = memo(function GlobalKanbanView({ live = null, onModalNodeChange, nodeActionItems, sessionActionItems, onAiName, onSetColor, onRunQueued }: GlobalKanbanViewProps) {
  // Same rule as the per-project board: the canvas is covered but mounted underneath.
  useEffect(() => markCanvasCovered(document.documentElement), [])
  const boardStyle = useBoardWallpaperStyle()
  const allProjects = useProjects(s => s.projects)
  const openProjects = useMemo(() => allProjects.filter(p => !p.closed), [allProjects])
  const [autoSort, setAutoSort] = useState(true)
  const kanbanLayout = useViewMode((s) => s.kanbanLayout)
  const baseEntries = useMemo(() => {
    syncProjectBoardActivity(openProjects)
    return openProjects.map((p, originalIdx) => {
      const board = p.kanban ?? defaultBoardFor(p.id)
      const isLive = live !== null && live.projectId === p.id
      const sessions = isLive ? live.sessions : storedSessionsFor(p.nodes)
      return { project: p, board, isLive, sessions, originalIdx }
    })
  }, [openProjects, live])
  const registryVersion = useSessionRegistryVersion()
  const computeSortOrderSig = useCallback(() => {
    if (!autoSort) return ''
    return baseEntries
      .map((e) => ({
        originalIdx: e.originalIdx,
        priority: swimlanePriorityTier(
          e.board,
          e.sessions,
          agentStatusForProject(e.project.id).store.getState().byId,
          projectActivityAt[e.project.id] ?? 0
        )
      }))
      .sort(compareSwimlanePriority)
      .map((x) => x.originalIdx)
      .join(',')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSort, baseEntries, registryVersion])
  const subscribeSortOrder = useCallback(
    (onStoreChange: () => void) => {
      if (!autoSort) return () => {}
      const stores = new Set(baseEntries.map((e) => agentStatusForProject(e.project.id).store))
      const unsubs = [...stores].map((store) => store.subscribe(onStoreChange))
      return () => {
        for (const u of unsubs) u()
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [autoSort, baseEntries, registryVersion]
  )
  const sortOrderSig = useSyncExternalStore(subscribeSortOrder, computeSortOrderSig)
  const laneEntries = useMemo(() => {
    if (!autoSort || !sortOrderSig) return baseEntries
    return sortOrderSig.split(',').map((idx) => baseEntries[Number(idx)]).filter(Boolean)
  }, [baseEntries, autoSort, sortOrderSig])
  const liveRef = useRef(live)
  liveRef.current = live
  const [modal, setModal] = useState<{ projectId: string; nodeId: string; view?: 'md' } | null>(null)
  const onModalChange = useCallback((projectId: string, nodeId: string | null, view?: 'md') => {
    setModal(nodeId ? { projectId, nodeId, view } : null)
  }, [])
  const modalNodeId = modal?.nodeId ?? null
  const modalProjectId = modal?.projectId ?? null
  // Same rule as the per-project board: opening a card marks its completion read — on the store of
  // the card's OWN lane project, so a team lane's read stays on this desktop and never clears the
  // handed-off SSH project's entry under the same node id.
  useEffect(() => {
    onModalNodeChange?.(modalNodeId)
    if (modalNodeId) agentStatusForProject(modalProjectId).store.getState().clearUnread(modalNodeId)
  }, [modalNodeId, modalProjectId, onModalNodeChange])
  // Closing the overview with a card open must not leave the node "watched" forever.
  const onModalNodeChangeRef = useRef(onModalNodeChange)
  onModalNodeChangeRef.current = onModalNodeChange
  useEffect(() => () => onModalNodeChangeRef.current?.(null), [])
  const highlightId = useViewMode(s => s.highlightedSwimlaneId)
  const setHighlightId = useViewMode(s => s.setHighlightedSwimlaneId)
  const containerRef = useRef<HTMLDivElement>(null)
  const mod = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl'

  const jumpTo = useCallback((projectId: string) => {
    document.getElementById(`swimlane-${projectId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setHighlightId(projectId)
  }, [setHighlightId])

  // Expose scroll-to-swimlane for Cmd+1..9
  useEffect(() => {
    const handler = (e: CustomEvent<{ projectId: string }>) => jumpTo(e.detail.projectId)
    window.addEventListener('nodeterm:swimlane-jump' as never, handler as never)
    return () => window.removeEventListener('nodeterm:swimlane-jump' as never, handler as never)
  }, [jumpTo])

  const onChangeBoard = useCallback((projectId: string, next: ProjectKanban) => {
    // Each lane belongs to ITS project's session — a relay/hosted tab's board is not the active
    // session's. Same rule as the per-project board: a hosted Viewer/Commenter's board is the
    // host's to change, and a move here would only diverge.
    const session = sessionForProject(projectId)
    if (isHostedReadOnly(session.id)) return
    touchProjectActivity(projectId)
    const prev = useProjects.getState().getProject(projectId)?.kanban ?? defaultKanban(projectId)
    useProjects.getState().setProjectKanban(projectId, next)
    markWorkspaceDirty()
    const lv = liveRef.current
    const cardTitle = (nodeId: string) => {
      // The active lane's cards are live; a card created a moment ago is not in the store yet,
      // and '' would read as "pruned removal" in the diff.
      if (lv && lv.projectId === projectId) {
        const card = lv.sessions.find(x => x.id === nodeId)
        return card ? card.title || 'Untitled' : ''
      }
      const proj = useProjects.getState().getProject(projectId)
      const n = proj?.nodes.find(x => x.id === nodeId)
      if (!n) return ''
      const s = toKanbanSessionState(n as never)
      return s ? s.title || 'Untitled' : ''
    }
    for (const { nodeId, event } of boardLogEvents(prev, next, cardTitle)) {
      useBoardLog.getState().append(session.api, projectId, { kind: 'event', nodeId, event })
    }
  }, [])

  const onCreateNode = useCallback((projectId: string, choice: KanbanCreateChoice, columnId: string | null) => {
    touchProjectActivity(projectId)
    // Delegate to Canvas's createNodeInColumn which correctly mounts the TerminalNode
    // and starts the tmux session (via transport.create). Direct store manipulation
    // would leave the tmux session unstarted for non-active projects, causing the
    // card's modal to open a fresh empty session that immediately closes.
    window.dispatchEvent(new CustomEvent('nodeterm:create-node', { detail: { projectId, choice, columnId } }))
  }, [])

  const onDeleteNode = useCallback((projectId: string, nodeId: string) => {
    // Delegate to Canvas — it shows ConfirmDialog, handles agent-status teardown, and routes
    // SSH kills via lib/sessionKill (local pty.destroy only touches local sockets).
    window.dispatchEvent(new CustomEvent('nodeterm:global-delete', { detail: { projectId, nodeId } }))
  }, [])

  const onDeleteNodes = useCallback((projectId: string, nodeIds: string[]) => {
    // Same delegate as the single delete, naming several cards: Canvas asks ONCE for all of them.
    window.dispatchEvent(new CustomEvent('nodeterm:global-delete', { detail: { projectId, nodeIds } }))
  }, [])
  // The one lane whose cards are selected (see SwimlaneProps.selectionOwner).
  const [selectionOwner, setSelectionOwner] = useState<string | null>(null)

  const onRenameNode = useCallback((projectId: string, nodeId: string, title: string) => {
    // The LANE's project, like every sibling here: it is known, and looking the node up in the
    // STORED projects instead dropped a rename of a live-lane node created since the last autosave
    // (not in the store yet) without a word — and could pick the wrong owner for a reused node id.
    window.dispatchEvent(new CustomEvent('nodeterm:global-rename', { detail: { projectId, nodeId, title } }))
  }, [])

  const onEditSticky = useCallback((projectId: string, nodeId: string, text: string) => {
    window.dispatchEvent(new CustomEvent('nodeterm:global-edit-sticky', { detail: { projectId, nodeId, text } }))
  }, [])

  const onBrowserNav = useCallback((projectId: string, nodeId: string, patch: { url?: string; title?: string }) => {
    window.dispatchEvent(new CustomEvent('nodeterm:global-browser-nav', { detail: { projectId, nodeId, patch } }))
  }, [])

  const onSetIcon = useCallback((projectId: string, nodeId: string, icon: NodeIcon | undefined) => {
    window.dispatchEvent(new CustomEvent('nodeterm:global-set-icon', { detail: { projectId, nodeId, icon } }))
  }, [])

  const onOpenNode = useCallback((nodeId: string, projectId: string) => {
    // "Open on canvas" leaves the board for the OWNING project's canvas. Only clearing the scope
    // would land on that project's own board whenever its view is the board, and focusNodeById
    // then opens the card again instead of framing the node.
    showCanvas(projectId)
    // Let Canvas's focusNodeById handle project switching and canvas framing
    setTimeout(() => window.dispatchEvent(new CustomEvent('nodeterm:focus-node', { detail: { nodeId } })), 50)
  }, [])

  if (openProjects.length === 0) {
    return (
      <div className="kanban-overlay global-kanban" style={boardStyle}>
        {boardStyle && <AerialWallpaper board />}
        <div className="kanban-header"><span className="kanban-header__name">All Projects</span><KanbanScopeSwitch scope="all" /></div>
        <div className="kanban-empty">No projects yet. Create a project to see its swimlane.</div>
      </div>
    )
  }

  return (
    <div className="kanban-overlay global-kanban" ref={containerRef} style={boardStyle}>
      {boardStyle && <AerialWallpaper board />}
      <div className="kanban-header">
        <span className="kanban-header__name">All Projects</span>
        <KanbanScopeSwitch scope="all" />
        <button
          type="button"
          className={`kanban-status-chip${autoSort ? ' kanban-status-chip--active' : ''}`}
          onClick={() => setAutoSort((v) => !v)}
          title="Sort projects by priority: Needs you / unread first, then running agents, then idle, then empty"
        >
          {autoSort ? 'Sort: Priority' : 'Sort: Tab order'}
        </button>
        <button
          type="button"
          className={`kanban-status-chip${kanbanLayout === 'vertical' ? ' kanban-status-chip--active' : ''}`}
          onClick={() => useViewMode.getState().toggleKanbanLayout()}
          title="Switch column layout between Vertical (fits window width, no horizontal scroll) and Horizontal"
        >
          {kanbanLayout === 'vertical' ? 'Layout: Vertical' : 'Layout: Horizontal'}
        </button>
        <span className="kanban-swimlane__hint">{openProjects.length} projects — {mod}+1..{Math.min(9, openProjects.length)} to jump</span>
      </div>
      <div className="global-kanban__scroll">
        {laneEntries.map(({ project: p, board, isLive, sessions }, idx) => {
          return (
            <Swimlane
              key={p.id}
              projectId={p.id}
              projectName={p.name}
              projectIndex={idx + 1}
              projectColor={p.color}
              board={board}
              sessions={sessions}
              ropes={p.ropes}
              nodes={p.nodes}
              onChangeBoard={onChangeBoard}
              onOpenNode={onOpenNode}
              onCreateNode={onCreateNode}
              onDeleteNode={onDeleteNode}
              onDeleteNodes={onDeleteNodes}
              selectionOwner={selectionOwner}
              onSelectionOwner={setSelectionOwner}
              onRenameNode={onRenameNode}
              onEditSticky={onEditSticky}
              onBrowserNav={onBrowserNav}
              onSetIcon={onSetIcon}
              modalNodeId={modal?.projectId === p.id ? modal.nodeId : null}
              modalView={modal?.projectId === p.id ? modal.view : undefined}
              onModalChange={onModalChange}
              liveTeams={isLive && live ? live.teams : undefined}
              highlight={highlightId === p.id}
              nodeActionItems={nodeActionItems}
              sessionActionItems={sessionActionItems}
              onAiName={onAiName}
              onSetColor={onSetColor}
              onRunQueued={onRunQueued}
            />
          )
        })}
      </div>
    </div>
  )
})
