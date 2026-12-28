// The /hook route drops an event from an agent CLI that was merely STARTED INSIDE another agent's
// node (issue #1525): a Claude node's claude runs `codex exec`, codex inherits the pane's
// NODETERM_NODE_ID, and its hooks posted as the Claude node — the mirror went `done` with codex's
// thread id while claude was still working. The managed script reports the pane's own agent
// (`NODETERM_AGENT_ID`, which the child inherits unchanged) as `nodeterm_agent_id`; the rule is
// nested-agent-origin.ts. This pins the wiring: the drop happens before EITHER listener.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { hookServer } from './hook-server'
import { initPlatform, resetPlatformForTests } from '../platform'
import { fakePlatform } from '../platform-fake'
import { testTmpDir } from '../test-tmp'
import type { NormalizedAgentEvent } from '@shared/agents/normalize'

let events: NormalizedAgentEvent[] = []
let raws: { agent: string; node: string }[] = []

function post(agent: string, fields: Record<string, string>): Promise<Response> {
  return fetch(`http://127.0.0.1:${hookServer.getPort()}/hook/${agent}`, {
    method: 'POST',
    headers: {
      'X-Nodeterm-Hook-Token': hookServer.getToken(),
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams(fields).toString()
  })
}

const stop = (sessionId: string) => JSON.stringify({ hook_event_name: 'Stop', session_id: sessionId })

beforeAll(async () => {
  resetPlatformForTests()
  initPlatform(fakePlatform({ userDataDir: testTmpDir('hooksrv-nested-') }))
  await hookServer.start()
  hookServer.setListener((e) => { events.push(e) })
  hookServer.setRawListener((agent, node) => { raws.push({ agent, node }) })
})

afterAll(() => {
  hookServer.stop()
})

beforeEach(() => {
  events = []
  raws = []
})

describe('an agent CLI started inside another agent\'s node (#1525)', () => {
  it('a codex started by a Claude node\'s claude reaches no listener', async () => {
    const res = await post('codex', { nodeId: 'claude-node', nodeterm_agent_id: 'claude', payload: stop('codex-thread') })
    expect(res.status).toBe(204)
    // Give an async listener path (the codex gate) a moment to misbehave.
    await new Promise((r) => setTimeout(r, 50))
    expect(raws).toHaveLength(0)
    expect(events).toHaveLength(0)
  })

  it('the same holds for every other built-in agent nested in a built-in node', async () => {
    for (const [route, node] of [
      ['gemini', 'claude'],
      ['grok', 'claude'],
      ['copilot', 'claude'],
      ['cursor', 'claude'],
      ['antigravity', 'claude'],
      ['codex', 'gemini'],
      ['gemini', 'codex']
    ]) {
      await post(route, { nodeId: 'n1', nodeterm_agent_id: node, payload: stop('s') })
      expect(raws, `${route} in a ${node} node`).toHaveLength(0)
    }
  })

  it('a real Codex node (its own agent) is delivered', async () => {
    await post('codex', { nodeId: 'codex-node', nodeterm_agent_id: 'codex', payload: stop('own-thread') })
    expect(raws).toEqual([{ agent: 'codex', node: 'codex-node' }])
  })

  it('no label (an older script, a plain terminal node, a pane env without it) behaves exactly as before', async () => {
    await post('codex', { nodeId: 'legacy-node', payload: stop('t1') })
    await post('codex', { nodeId: 'terminal-node', nodeterm_agent_id: '', payload: stop('t2') })
    expect(raws).toHaveLength(2)
  })

  it('a custom agent node (custom:<uuid>, possibly on the codex harness) is never judged by the label', async () => {
    await post('codex', { nodeId: 'custom-node', nodeterm_agent_id: 'custom:5b0e1d2c-aaaa-bbbb-cccc-0123456789ab', payload: stop('t') })
    expect(raws).toHaveLength(1)
  })

  it('a label that is not a well-formed agent id is ignored, not trusted', async () => {
    for (const bad of ['claude;id', 'Claude', ' claude', 'x'.repeat(200)]) {
      await post('codex', { nodeId: 'n2', nodeterm_agent_id: bad, payload: stop('t') })
    }
    expect(raws).toHaveLength(4)
  })

  it('claude events are left to the pane-origin gate (Cursor runs claude.sh in its own node)', async () => {
    await post('claude', { nodeId: 'cursor-node', nodeterm_agent_id: 'cursor', payload: stop('t') })
    expect(raws).toEqual([{ agent: 'claude', node: 'cursor-node' }])
  })
})
