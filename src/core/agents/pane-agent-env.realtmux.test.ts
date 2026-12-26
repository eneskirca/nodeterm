// THE PANE'S AGENT LABEL MUST NOT LEAK FROM A SEEDED TMUX SERVER (Codex review of #1525), proven
// against a real tmux.
//
// The shared tmux server keeps the environment of the client that STARTED it as its global env,
// and a session created without a `-e` for a name inherits the global value. The local tmux client
// carries the hook env (buildPtyEnv's map is merged into its process env), so a server started by a
// Claude node's client holds `NODETERM_AGENT_ID=claude` — and a later PLAIN terminal, for which
// buildPtyEnv sets no label, inherited it. A codex typed into that plain terminal then posted its
// own node id with the stale `claude` label, and the #1525 gate dropped hooks that used to arrive.
// The same holds for the canvas-control grant and the permission wait. Every session we create
// therefore names all three, empty when the node has none (`withClearedPaneAgentEnv`): what
// `NODETERM_NODE_ID` has always done. The remote builder is run through the same helper here,
// because an SSH project shares this socket with a nodeterm running ON the host.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { tmuxConf } from '../pty-manager'
import { remoteHookEnvArgs } from '../remote-ssh/control-master'
import { makeTmuxTmpdir } from '../tmux-test-socket'
import { withClearedPaneAgentEnv } from './pane-agent-env'

const SOCKET = `nt-agentenv-${process.pid}`
let tmp = ''
let conf = ''
let tmuxOk = false

function tmux(args: string[], clientEnv: Record<string, string | undefined> = {}): void {
  const env: Record<string, string | undefined> = { ...process.env, ...clientEnv, TMUX_TMPDIR: tmp }
  for (const k of ['NODETERM_AGENT_ID', 'NODETERM_CANVAS_CONTROL', 'NODETERM_PERM_WAIT_SECS']) {
    if (!(k in clientEnv)) delete env[k]
  }
  execFileSync('tmux', ['-L', SOCKET, ...args], { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] })
}

const PRINT = 'echo "A=[$NODETERM_AGENT_ID] C=[$NODETERM_CANVAS_CONTROL] W=[$NODETERM_PERM_WAIT_SECS]"'

async function paneSays(name: string, eArgs: string[]): Promise<string> {
  const out = path.join(tmp, `${name}.out`)
  tmux(['new-session', '-d', '-s', name, ...eArgs, `${PRINT} > ${out}; sleep 5`])
  const t0 = Date.now()
  while (!fs.existsSync(out) || !fs.readFileSync(out, 'utf8').endsWith('\n')) {
    if (Date.now() - t0 > 3000) throw new Error(`timed out waiting for ${out}`)
    await new Promise((r) => setTimeout(r, 25))
  }
  return fs.readFileSync(out, 'utf8')
}

beforeAll(() => {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' })
    tmuxOk = true
  } catch {
    return
  }
  tmp = makeTmuxTmpdir('ntae-', SOCKET)
  conf = path.join(tmp, 'tmux.conf')
  fs.writeFileSync(conf, tmuxConf(2000))
  // SEED: the server is started by a Claude node's client, exactly as PtyManager's local branch
  // does it — the hook env in the client's process env AND on `-e`.
  const claudeEnv = ['-e', 'NODETERM_NODE_ID=claude-node', '-e', 'NODETERM_AGENT_ID=claude',
    '-e', 'NODETERM_CANVAS_CONTROL=1', '-e', 'NODETERM_PERM_WAIT_SECS=45']
  tmux(['-f', conf, 'new-session', '-d', '-s', 'claude-node', ...claudeEnv, 'sleep 30'], {
    NODETERM_NODE_ID: 'claude-node',
    NODETERM_AGENT_ID: 'claude',
    NODETERM_CANVAS_CONTROL: '1',
    NODETERM_PERM_WAIT_SECS: '45'
  })
})

afterAll(() => {
  if (!tmuxOk) return
  try {
    tmux(['kill-server'])
  } catch {
    /* already gone */
  }
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('a tmux server seeded by a Claude node', () => {
  it('THE LEAK: a plain session created with only a node id inherits the Claude label, grant and wait', async () => {
    if (!tmuxOk) return
    expect(await paneSays('plain-old', ['-e', 'NODETERM_NODE_ID=plain-old'])).toBe('A=[claude] C=[1] W=[45]\n')
  })

  it('a plain terminal names all three empty, so it carries none of them', async () => {
    if (!tmuxOk) return
    const args = withClearedPaneAgentEnv(['-e', 'NODETERM_NODE_ID=plain'])
    expect(await paneSays('plain', args)).toBe('A=[] C=[] W=[]\n')
  })

  it('an agent node keeps exactly what it was given, and clears only what it was not', async () => {
    if (!tmuxOk) return
    const args = withClearedPaneAgentEnv([
      '-e', 'NODETERM_NODE_ID=codex-node', '-e', 'NODETERM_AGENT_ID=codex', '-e', 'NODETERM_CANVAS_CONTROL=1'
    ])
    expect(await paneSays('codex-node', args)).toBe('A=[codex] C=[1] W=[]\n')
  })

  it('the remote builder for a plain SSH terminal, on a socket a host-local nodeterm seeded', async () => {
    if (!tmuxOk) return
    const args = withClearedPaneAgentEnv(remoteHookEnvArgs('/home/u/.nodeterm/ep.env', 'ssh-plain', '2'))
    expect(await paneSays('ssh-plain', args)).toBe('A=[] C=[] W=[]\n')
  })
})
