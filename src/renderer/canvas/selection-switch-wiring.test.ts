// Source pins for the multi-selection account move's wiring in Canvas. The rules themselves are
// tested where they live (`claude-account-switch.test.ts`); Canvas is not mountable in a unit test,
// so what is pinned here is that its handler still goes THROUGH them.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const canvas = readFileSync('src/renderer/canvas/Canvas.tsx', 'utf8').replace(/\r\n/g, '\n')
const handler = canvas.match(/const switchClaudeAccountNodes = useCallback\([\s\S]*?\n {2}\)\n/)?.[0] ?? ''

describe('multi-selection account move wiring', () => {
  it('the node menu reaches the one Canvas handler', () => {
    expect(handler).not.toBe('')
    expect(canvas).toMatch(/switchClaudeAccountNodes: \(ids, to, label\) => switchClaudeAccountNodes\(ids, to, label\)/)
  })
  it('the latch is taken by bulkMoveAfterAsking, never by the handler across its own confirm', () => {
    // A latch set here and released in a `finally` around the confirm is the one that never came
    // back when the dialog was replaced unanswered.
    expect(handler).toMatch(/bulkMoveAfterAsking\(\s*bulkSwitchRunning,/)
    expect(handler).not.toContain('bulkSwitchRunning.current =')
  })
  it('asks once, and re-plans after the answer on the canvas that was planned', () => {
    expect(handler.match(/confirmBulk\(/g)?.length).toBe(1)
    expect(handler).toContain('activeProjectId !== projectAtPlan')
    expect(handler.match(/planNow\(\)/g)?.length).toBe(2)
  })
  it('each move is the ordinary single switch, started together', () => {
    expect(handler).toMatch(/startBulkSwitch\(plan\.move, \(id\) => runClaudeAccountSwitch\(id, to\)\)/)
  })
})
