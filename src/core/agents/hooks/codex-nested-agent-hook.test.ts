// Issue #1525, end to end: the REAL generated codex hook script under /bin/sh, the REAL curl and
// the REAL hook server. A Claude node's claude ran `codex exec`; codex inherited the pane's env
// (NODETERM_NODE_ID = the Claude node, NODETERM_AGENT_ID = claude) and its hooks took the Claude
// node over: the mirror went `done` with codex's thread id while claude was still working. The
// script now reports the pane's own agent, and the server drops a built-in agent's event posted
// under another built-in agent's node (nested-agent-origin.ts). The shared app-server rebind and a
// custom agent on the codex harness must keep reporting exactly as before.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildManagedScript } from './managed-script'
import { hookServer } from '../hook-server'
import { nodeAuthToken } from '../node-auth-token'
import { initPlatform, resetPlatformForTests } from '../../platform'
import { fakePlatform } from '../../platform-fake'
import { testTmpDir } from '../../test-tmp'

const SECRET = Buffer.alloc(32, 7)
const EXEC_THREAD = '019b0000-aaaa-7bbb-8ccc-000000001525'
const NODE_THREAD = '019b0000-aaaa-7bbb-8ccc-000000000002'
const sh = spawnSync('sh', ['-c', 'exit 0'])
const shAvailable = sh.status === 0 && !sh.error

let dir = ''
let root = ''
let endpoint = ''
let codexScript = ''
let raws: { agentId: string; nodeId: string }[] = []

beforeAll(async () => {
  dir = testTmpDir('nt-codex-nested-hook-')
  resetPlatformForTests()
  initPlatform(fakePlatform({ userDataDir: join(dir, 'userData') }))
  await hookServer.start()
  hookServer.setNodeAuthSecret(SECRET)
  hookServer.setRawListener((agentId, nodeId) => {
    raws.push({ agentId, nodeId })
  })
  root = join(dir, 'codex-thread-nodes')
  mkdirSync(root, { recursive: true })
  const tokens = join(dir, 'node-tokens')
  mkdirSync(tokens, { recursive: true })
  for (const id of ['claude-node', 'codex-node', 'custom-node']) {
    writeFileSync(join(tokens, id), `${nodeAuthToken(SECRET, id)}\n`, { mode: 0o600 })
  }
  endpoint = join(dir, 'hook-endpoint.env')
  writeFileSync(
    endpoint,
    `NODETERM_HOOK_PORT=${hookServer.getPort()}\nNODETERM_HOOK_TOKEN=${hookServer.getToken()}\n` +
      `NODETERM_HOOK_VERSION=2\nNODETERM_NODE_TOKEN_DIR=${tokens}\n`
  )
  codexScript = join(dir, 'codex.sh')
  writeFileSync(codexScript, buildManagedScript('codex', root), { mode: 0o755 })
})

afterAll(() => {
  hookServer.clearNodeAuthSecretForTests()
  hookServer.stop()
})

beforeEach(() => {
  raws = []
})

function payload(threadId: string, event = 'Stop'): string {
  return `{"session_id":"${threadId}","turn_id":"t1","cwd":"/w","hook_event_name":"${event}","model":"m"}`
}

async function runHook(env: Record<string, string>, stdin: string, expectEvents: number): Promise<typeof raws> {
  await new Promise<void>((resolve) => {
    const child = spawn('sh', [codexScript], {
      env: { PATH: process.env.PATH ?? '', HOME: join(dir, 'home'), NODETERM_HOOK_ENDPOINT: endpoint, ...env },
      stdio: ['pipe', 'ignore', 'ignore']
    })
    child.stdin.end(stdin)
    child.on('close', () => resolve())
  })
  const deadline = Date.now() + (expectEvents ? 5000 : 800)
  while (Date.now() < deadline && raws.length < Math.max(expectEvents, 1)) {
    await new Promise((r) => setTimeout(r, 25))
  }
  return raws
}

describe.skipIf(!shAvailable)('a codex started from inside another agent\'s node (#1525)', () => {
  it('`codex exec` run by a Claude node\'s claude does not report as the Claude node', async () => {
    const got = await runHook(
      { NODETERM_NODE_ID: 'claude-node', NODETERM_AGENT_ID: 'claude' },
      payload(EXEC_THREAD),
      0
    )
    expect(got).toEqual([])
  })

  it('a real Codex node still reports as itself', async () => {
    const got = await runHook({ NODETERM_NODE_ID: 'codex-node', NODETERM_AGENT_ID: 'codex' }, payload(NODE_THREAD), 1)
    expect(got).toEqual([{ agentId: 'codex', nodeId: 'codex-node' }])
  })

  it('a custom agent on the codex harness still reports as itself', async () => {
    const got = await runHook(
      { NODETERM_NODE_ID: 'custom-node', NODETERM_AGENT_ID: 'custom:5b0e1d2c-aaaa-bbbb-cccc-0123456789ab' },
      payload(NODE_THREAD),
      1
    )
    expect(got).toEqual([{ agentId: 'codex', nodeId: 'custom-node' }])
  })

  it('a pane env with no agent id (an older pane) behaves exactly as before', async () => {
    const got = await runHook({ NODETERM_NODE_ID: 'claude-node' }, payload(EXEC_THREAD), 1)
    expect(got).toEqual([{ agentId: 'codex', nodeId: 'claude-node' }])
  })

  it('the shared app-server rebind reports the RECORD\'s agent, not the daemon\'s inherited one', async () => {
    // A daemon started from a Claude node keeps that pane's env; a real Codex node's thread has a
    // record, so the hook is rebound to that node AND to the agent the record names.
    writeFileSync(
      join(root, NODE_THREAD),
      `accountId=\nnodeId=codex-node\nendpoint=${endpoint}\nagentId=codex\ncanvasControl=1\nsignature=x\n`
    )
    const got = await runHook(
      { NODETERM_NODE_ID: 'claude-node', NODETERM_AGENT_ID: 'claude', NODETERM_HOOK_PORT: '1' },
      payload(NODE_THREAD),
      1
    )
    expect(got).toEqual([{ agentId: 'codex', nodeId: 'codex-node' }])
  })
})

describe('the node-agent label', () => {
  it('rides every non-claude managed script and never claude\'s (claude has its own origin gate)', () => {
    for (const agent of ['codex', 'gemini', 'grok', 'copilot', 'cursor', 'antigravity']) {
      expect(buildManagedScript(agent, null), agent).toContain('nodeterm_agent_id=${NODETERM_AGENT_ID-}')
    }
    expect(buildManagedScript('claude', null)).not.toContain('nodeterm_agent_id')
  })
})
