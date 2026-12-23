import { create } from 'zustand'

/**
 * The person's own "folded / open" choice for one node's subagent list, per surface: the sessions
 * sidebar's rows and the card modal's list fold apart (`components/SubagentRows.tsx`).
 *
 * Kept for this app run only, like the cards those lists draw (`useAgentNodes` persists nothing):
 * a node with no choice follows its surface's default rule, and a choice outlives the list being
 * unmounted (the modal closing, the sidebar changing its grouping), which a component's own state
 * would not.
 */
export type SubagentFoldSurface = 'sidebar' | 'list'

interface SubagentFoldState {
  /** `true` = folded, `false` = open, keyed by `subagentFoldKey`. Absent = no choice made. */
  choice: Record<string, boolean>
  setFolded(surface: SubagentFoldSurface, parentNodeId: string, folded: boolean): void
}

export function subagentFoldKey(surface: SubagentFoldSurface, parentNodeId: string): string {
  return `${surface}:${parentNodeId}`
}

export const useSubagentFold = create<SubagentFoldState>((set) => ({
  choice: {},
  setFolded: (surface, parentNodeId, folded) =>
    set((s) => {
      const key = subagentFoldKey(surface, parentNodeId)
      return s.choice[key] === folded ? s : { choice: { ...s.choice, [key]: folded } }
    })
}))
