import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWatchingNode } from './watchingNode'

const canvas = { focused: true, boardCovered: false, openCardId: null, activeId: 'a' }

describe('isWatchingNode', () => {
  it('on the canvas: the active terminal of a focused window', () => {
    expect(isWatchingNode('a', canvas)).toBe(true)
    expect(isWatchingNode('b', canvas)).toBe(false)
    expect(isWatchingNode('a', { ...canvas, focused: false })).toBe(false)
  })

  it('under a board: the open card, never the terminal selected on the hidden canvas', () => {
    const board = { ...canvas, boardCovered: true }
    expect(isWatchingNode('a', board)).toBe(false)
    expect(isWatchingNode('b', { ...board, openCardId: 'b' })).toBe(true)
    expect(isWatchingNode('b', { ...board, openCardId: 'b', focused: false })).toBe(false)
  })

  it('is what Canvas asks before it marks a finished turn unread', () => {
    const src = readFileSync(join(__dirname, '../canvas/Canvas.tsx'), 'utf8')
    expect(src).toMatch(/const watching = isWatchingNode\(e\.nodeId, \{[^}]*boardCovered: isGlobalKanbanOpen\(\)[^}]*openCardId: kanbanModalNodeRef\.current/)
  })
})
