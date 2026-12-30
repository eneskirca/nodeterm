// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFocusModeBody } from './useFocusModeBody'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
function Probe({ focusedId }: { focusedId: string | null }) {
  useFocusModeBody(!!focusedId)
  return null
}
const focus = (focusedId: string | null) => act(() => root.render(<Probe focusedId={focusedId} />))
const has = (name: string) => document.body.classList.contains(name)
const moveTo = (clientY: number) => window.dispatchEvent(new MouseEvent('mousemove', { clientY }))

beforeEach(() => { root = createRoot(document.createElement('div')) })
afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
})

it('never drops the class while swapping between nodes', () => {
  focus('a')
  moveTo(window.innerHeight - 10)
  const remove = vi.spyOn(document.body.classList, 'remove')
  focus('b')
  expect(remove).not.toHaveBeenCalled()
  expect(has('focus-mode')).toBe(true)
  expect(has('focus-reveal-bottom')).toBe(true)
})

it('clears both classes on leaving focus mode', () => {
  focus('a')
  moveTo(window.innerHeight - 10)
  focus(null)
  expect(document.body.className).toBe('')
  moveTo(window.innerHeight - 10)
  expect(document.body.className).toBe('')
})
