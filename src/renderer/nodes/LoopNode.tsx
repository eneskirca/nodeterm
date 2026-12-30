import { reportTextDelivery } from '../lib/textDelivery'
import { useEffect, useRef } from 'react'
import { IconChevronDown, IconChevronRight, IconClose, IconPlay } from '../components/icons'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { NODE_MIN_SIZES } from '../lib/nodeSizing'
import type { CanvasNode } from '../state/workspace'
import { useAgentNodes } from '../state/agentNodes'
import { applyLoopDismiss } from '../lib/loopCard'
import { useSession } from '../session/session'
import { ContentGuardHost } from './useContentGuard'

/**
 * Loop/schedule/cron node — first-class (select/drag/resize). Shows the kind, schedule, full
 * task, and (for in-session loops) per-iteration summaries. Play re-issues the task to the
 * parent terminal (manual trigger).
 */
export function LoopNode({ id, data, selected }: NodeProps<CanvasNode>) {
  // The parent terminal's core api — the manual trigger sends into ITS tmux session.
  const { api } = useSession()
  const count = (data.loopCount as number) ?? 0
  const items = (data.loopItems as string[]) ?? []
  const active = !!data.loopActive
  const schedule = (data.loopSchedule as string) || ''
  const task = (data.loopTask as string) || ''
  const kind = (data.loopKind as string) || 'loop'
  const label = kind.charAt(0).toUpperCase() + kind.slice(1)
  const expanded = !!data.ephExpanded
  const bodyRef = useRef<HTMLDivElement>(null)
  const toggle = () => useAgentNodes.getState().toggleExpanded(id)

  useEffect(() => {
    if (expanded && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [items.length, expanded])

  const trigger = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (task) void api.pty.sendText(id.replace(/^loop-/, ''), task).then(reportTextDelivery)
  }

  // Manual dismiss: cron/schedule cards persist across turns/sessions/restarts, so a job
  // removed while the app wasn't watching (or one the user just wants gone) needs an ×.
  // Dismissing only drops the CARD — it does not touch the cron job itself.
  //
  // …which is why the whole decision lives in `lib/loopCard.ts`, shared with the card's
  // right-click "Dismiss card": a cron/schedule dismiss MARKS the entry rather than clearing it,
  // because that entry is the only record that a wakeup is pending — and the guard that keeps Eco
  // mode from `/exit`ing the CLI it lives in.
  const dismiss = (e: React.MouseEvent) => {
    e.stopPropagation()
    applyLoopDismiss(id.replace(/^loop-/, ''))
  }

  // The cards are `selectable: false` in React Flow (a rubber band must not sweep a fan-out
  // into the selection), so selecting one — which is what reveals its resize frame — is ours.
  const select = () => useAgentNodes.getState().select(id)

  return (
    <>
    <div onPointerDownCapture={select} className={`loop-node${active ? ' working' : ''}`}>
      {/* Paint only: the old resize box in its old place (see .nt-resize-ghost in styles.css). */}
      <NodeResizer isVisible={selected} color="var(--state-automation)" lineClassName="nt-resize-ghost" handleClassName="nt-resize-ghost" />
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div className="loop-node__head nodrag" onClick={toggle} style={{ cursor: 'pointer' }}>
        <button
          className="loop-node__expand"
          title={expanded ? 'Collapse' : 'Open'}
          onClick={(e) => {
            e.stopPropagation()
            toggle()
          }}
        >
          {expanded ? <IconChevronDown /> : <IconChevronRight />}
        </button>
        <span className="loop-node__dot" />
        <span className="loop-node__type">{label}</span>
        {count > 0 && <span className="loop-node__count">×{count}</span>}
        {schedule && <span className="loop-node__sched">{schedule}</span>}
        {task && (
          <button className="loop-node__play" title="Run now (manual trigger)" onClick={trigger}>
            <IconPlay />
          </button>
        )}
        <button
          className="loop-node__close"
          title="Dismiss card (does not remove the job)"
          onClick={dismiss}
        >
          <IconClose />
        </button>
      </div>
      {(task || schedule) && !expanded && <div className="loop-node__task">{task || schedule}</div>}
      {expanded && (
        <ContentGuardHost>
          <div className="loop-node__items nodrag nowheel" ref={bodyRef}>
            {task ? <div className="loop-node__task-full">{task}</div> : null}
            {items.length
              ? items.map((it, i) => (
                  <div key={i} className="loop-node__item">
                    <span className="loop-node__item-n">{i + 1}.</span> {it}
                  </div>
                ))
              : !task && <span className="loop-node__empty">No activity yet.</span>}
          </div>
        </ContentGuardHost>
      )}
    </div>
    {/* Sibling of the root, not a child: under Liquid Glass the root has a backdrop-filter,
        which makes it the containing block for these absolute edges, so they were clipped and
        covered (only the top edge stayed grabbable). Out here they sit on the node wrapper.
        AFTER the root, never before it: focus mode reparents the root out of this wrapper, and
        React inserting a control "before the root" would then throw NotFoundError. */}
    <NodeResizer isVisible={selected} minWidth={NODE_MIN_SIZES.loop.width} minHeight={NODE_MIN_SIZES.loop.height} color="var(--state-automation)" />
    </>
  )
}
