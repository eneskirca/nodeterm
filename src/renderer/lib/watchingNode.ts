/**
 * Is the user looking at this node right now? Decides whether a finished turn is already read or
 * gets the unread mark.
 *
 * Under a board the canvas selection is stale: it names whichever terminal was active when the
 * board came up, which nobody can see. There the open card is what the user looks at.
 */
export function isWatchingNode(
  nodeId: string,
  view: { focused: boolean; boardCovered: boolean; openCardId: string | null; activeId: string | null }
): boolean {
  return view.focused && (view.boardCovered ? view.openCardId : view.activeId) === nodeId
}
