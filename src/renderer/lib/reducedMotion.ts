export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

export function applyReducedMotion(root: HTMLElement, reduced: boolean): void {
  root.dataset.ntReduceMotion = reduced ? 'on' : 'off'
}
