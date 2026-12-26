// Issue #1525 against REAL processes: the generated codex hook script under /bin/sh, in the process
// shapes measured on codex-cli 0.163.0 (the agent starts its hook in a NEW SESSION, so the hook has no
// tty of its own), a real tmux pane, the real hook server and the real status mirror.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildManagedScript } from './managed-script'
import { hookServer } from '../hook-server'
import { initPlatform, resetPlatformForTests } from '../../platform'
import { fakePlatform } from '../../platform-fake'
import { testTmpDir } from '../../test-tmp'
import { makeTmuxTmpdir } from '../../tmux-test-socket'
import { reduceEntry, type MirrorEntry } from '../../agent-status-mirror'

const SOCKET = `nt-nested-${process.pid}`
const CLAUDE = 'a27850d1-0000-4000-8000-000000000001'
const THREAD = '019b0000-aaaa-7bbb-8ccc-000000001525'
let tmuxOk = false
try {
  execFileSync('tmux', ['-V'], { stdio: 'ignore' })
  tmuxOk = process.platform !== 'win32'
} catch { /* no tmux here */ }

let dir = ''
let tmp = ''
let n = 0
let entry: MirrorEntry | undefined
let seen = 0
const paneTtys = new Map<string, string>()

const tmux = (...args: string[]): string =>
  execFileSync('tmux', ['-L', SOCKET, ...args], { env: { ...process.env, TMUX_TMPDIR: tmp }, encoding: 'utf8' }).trim()

beforeAll(async () => {
  if (!tmuxOk) return
  dir = testTmpDir('nt-nested-origin-')
  tmp = makeTmuxTmpdir('ntno-', SOCKET)
  resetPlatformForTests()
  initPlatform(fakePlatform({ userDataDir: join(dir, 'userData') }))
  await hookServer.start()
  hookServer.setListener((e) => {
    seen++
    entry = reduceEntry(entry, e, Date.now())
  })
  hookServer.setPaneTtyResolver(async (id) => paneTtys.get(id) ?? null)
  writeFileSync(
    join(dir, 'ep.env'),
    `NODETERM_HOOK_PORT=${hookServer.getPort()}\nNODETERM_HOOK_TOKEN=${hookServer.getToken()}\nNODETERM_HOOK_VERSION=2\n`
  )
  mkdirSync(join(dir, 'records'))
  mkdirSync(join(dir, 'home'))
  writeFileSync(join(dir, 'codex.sh'), buildManagedScript('codex', join(dir, 'records')), { mode: 0o755 })
  // Real executables named `codex` and `claude`, so `ps` shows the names it shows in the field.
  for (const name of ['codex', 'claude']) symlinkSync(process.execPath, join(dir, name))
  writeFileSync(
    join(dir, 'codex.js'),
    `const c=require('child_process').spawn('sh',['-c',"if [ -x '${dir}/codex.sh' ]; then /bin/sh '${dir}/codex.sh'; fi"],{detached:true,stdio:['pipe','ignore','ignore']});` +
      `c.stdin.end(JSON.stringify({session_id:'${THREAD}',turn_id:'t',cwd:'/w',hook_event_name:'Stop'}));setTimeout(()=>{},4000)`
  )
  writeFileSync(
    join(dir, 'claude.js'),
    `require('child_process').spawn('bash',['-c','${dir}/codex ${dir}/codex.js; :'],{detached:true,stdio:'ignore'});setTimeout(()=>{},5000)`
  )
})

afterAll(() => {
  if (!tmuxOk) return
  try { tmux('kill-server') } catch { /* already gone */ }
  rmSync(tmp, { recursive: true, force: true })
  hookServer.stop()
})

beforeEach(() => {
  entry = { agentId: 'claude', sessionId: CLAUDE, state: 'working', updatedAt: Date.now() }
  seen = 0
})

/** Run `cmd` in a fresh pane of a node labelled `label`; wait for `events` events (or 1.5 s for none). */
async function inPane(label: string, cmd: string, events: number, opts: { tty?: string; env?: string } = {}): Promise<void> {
  const id = `node-${++n}`
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', id,
    '-e', `NODETERM_NODE_ID=${id}`, '-e', `NODETERM_AGENT_ID=${label}`, '-e', `HOME=${dir}/home`,
    '-e', `NODETERM_HOOK_ENDPOINT=${dir}/ep.env`, '-e', 'NODETERM_HOOK_PORT=', '-e', 'NODETERM_HOOK_SOCK=',
    '-e', 'CODEX_THREAD_ID=', '-e', `NODETERM_CODEX_PLAIN=${opts.env ?? ''}`, 'bash --norc')
  paneTtys.set(id, opts.tty ?? tmux('display-message', '-p', '-t', id, '#{pane_tty}'))
  tmux('send-keys', '-t', id, cmd, 'Enter')
  const until = Date.now() + (events ? 6000 : 1500)
  while (Date.now() < until && seen < Math.max(events, 1)) await new Promise((r) => setTimeout(r, 25))
}

describe.skipIf(!tmuxOk)('codex hooks in a node of another agent, by process (#1525)', () => {
  const codex = (): string => `${dir}/codex ${dir}/codex.js`
  const claude = (): string => `${dir}/claude ${dir}/claude.js`

  it('nested under claude\'s tool shell: the Claude node keeps working and keeps its session', async () => {
    await inPane('claude', claude(), 0)
    expect(entry).toMatchObject({ agentId: 'claude', sessionId: CLAUDE, state: 'working' })
  })

  it('typed by hand in the pane after claude quit: reported', async () => {
    await inPane('claude', codex(), 1)
    expect(entry).toMatchObject({ agentId: 'codex', sessionId: THREAD, state: 'done' })
  })

  it('foreground on a pty that is not the node\'s pane (an outer agent that gives its tools a pty): dropped', async () => {
    await inPane('gemini', codex(), 0, { tty: '/dev/pts/99999' })
    expect(seen).toBe(0)
  })

  // KNOWN GAP, pinned so a change to it is deliberate: the label is the same, so nothing is judged.
  it.each([['', 'launched directly'], ['1', 'the launcher\'s plain exit']])(
    'a codex nested in a CODEX node with its own env still takes the node over (PLAIN=%s, %s)',
    async (plain) => {
      await inPane('codex', claude(), 1, { env: plain })
      expect(entry).toMatchObject({ sessionId: THREAD, state: 'done' })
    }
  )

  it('a codex nested under a MANAGED codex node (daemon tool shell: thread id, no node id) stays silent', async () => {
    await inPane('codex', `env -u NODETERM_NODE_ID -u NODETERM_AGENT_ID CODEX_THREAD_ID=parent ${claude()}`, 0)
    expect(seen).toBe(0)
  })
})
