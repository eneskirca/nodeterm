// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FOCUS_MINIMAP_RECENT_MS, FocusMinimap } from './FocusMinimap'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLDivElement
const show = (nodeId: string) => act(() => root.render(<FocusMinimap nodeId={nodeId}>map</FocusMinimap>))
const recent = () => host.querySelector('.focus-minimap')!.classList.contains('is-recent')
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

it('is opaque on entering focus mode, then settles', () => {
  show('a')
  expect(recent()).toBe(true)
  wait(FOCUS_MINIMAP_RECENT_MS)
  expect(recent()).toBe(false)
})

it('turns opaque again on each new node, and restarts the clock when moves overlap', () => {
  show('a')
  wait(FOCUS_MINIMAP_RECENT_MS)
  show('b')
  expect(recent()).toBe(true)
  wait(FOCUS_MINIMAP_RECENT_MS - 1)
  show('c')
  wait(FOCUS_MINIMAP_RECENT_MS - 1)
  expect(recent()).toBe(true)
  wait(1)
  expect(recent()).toBe(false)
})

it('turns opaque when returning to the node it last settled on', () => {
  show('a')
  wait(FOCUS_MINIMAP_RECENT_MS)
  show('b')
  show('a')
  expect(recent()).toBe(true)
})

it('does not take the keyboard from the terminal when pressed', () => {
  act(() => root.render(<FocusMinimap nodeId="a"><svg /></FocusMinimap>))
  const map = host.querySelector('svg')!
  // What React Flow's minimap does through d3-zoom.
  map.addEventListener('mousedown', (e) => e.stopImmediatePropagation())
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  map.dispatchEvent(press)
  expect(press.defaultPrevented).toBe(true)
})
