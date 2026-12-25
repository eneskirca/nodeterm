import { useEffect } from 'react'

/**
 * The body classes behind focus mode's chrome (styles.css `body.focus-mode`). Keyed on whether focus
 * mode is ON, never on which node is focused: dropping and re-adding `focus-mode` on a swap between
 * nodes flashed the dock at full opacity until its fade ran, and un-hid the canvas under it.
 */
export function useFocusModeBody(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const { classList } = document.body
    classList.add('focus-mode')
    // Proximity reveal instead of an invisible hover band: a band over the terminal's bottom
    // edge would eat clicks on the very row a shell keeps its prompt on.
    const onMove = (e: MouseEvent): void => {
      classList.toggle('focus-reveal-bottom', window.innerHeight - e.clientY < 90)
    }
    window.addEventListener('mousemove', onMove)
    return () => {
      window.removeEventListener('mousemove', onMove)
      classList.remove('focus-mode', 'focus-reveal-bottom')
    }
  }, [active])
}
