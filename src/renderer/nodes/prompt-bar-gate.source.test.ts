import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { relayStatusGates } from '../terminal/relay-status-gates'

/**
 * The node prompt bar lists THIS machine's prompt store and resends through this machine's core, so
 * it is mounted only under a local session — never on a team tab or a remote-server tab, whose node
 * ids equal this machine's whenever both opened the same git-shared project (the bar would then
 * show local prompts under the host's node and type a click into the local session of that id).
 * Source pins: TerminalNode and CardModal cannot be mounted here.
 */
const read = (rel: string): string => readFileSync(resolve(__dirname, rel), 'utf8').replace(/\r\n/g, '\n')
const mounts = (src: string): string[] => src.split('\n').filter((l) => l.includes('<NodePromptBar '))

describe('the node prompt bar is mounted for local sessions only', () => {
  it('the gate is off for every session whose core is elsewhere', () => {
    expect(relayStatusGates('local').promptBar).toBe(true)
    expect(relayStatusGates('relay').promptBar).toBe(false)
    expect(relayStatusGates('server').promptBar).toBe(false)
  })

  it('the canvas node ANDs the gate into its one mount, and names its agent', () => {
    const src = read('./TerminalNode.tsx')
    expect(src).toMatch(/const gates = relayStatusGates\(session\.source\)/)
    expect(mounts(src).map((l) => l.trim())).toEqual([
      '{!collapsed && gates.promptBar && <NodePromptBar nodeId={id} agentId={agentId} />}'
    ])
  })

  it('the card modal gates its one mount on the session the card runs under', () => {
    const src = read('../components/kanban/CardModal.tsx')
    expect(src).toMatch(/const \{ api, source: coreSource \} = useSession\(\)/)
    expect(mounts(src)).toHaveLength(1)
    expect(src).toMatch(
      /\{session\.kind === 'terminal' && relayStatusGates\(coreSource\)\.promptBar && \(\n\s*<NodePromptBar nodeId=\{session\.id\} agentId=\{[^\n]+\} \/>\n\s*\)\}/
    )
  })

  it('the canvas feeds the store only from its own (local) hook listener', () => {
    const canvas = read('../canvas/Canvas.tsx')
    expect(canvas.split('\n').filter((l) => l.includes('recordSubmittedPrompt(')).map((l) => l.trim())).toEqual([
      'recordSubmittedPrompt(e)'
    ])
    expect(read('../session/relay-agent-status.ts')).not.toContain('recordSubmittedPrompt')
  })
})
