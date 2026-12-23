// WHOSE SESSION IS IT, MEASURED ON A REAL TMUX.
//
// The reaper tells its own sessions from another nodeterm's by two values it reads through tmux
// FORMATS (`#{SSH_CONNECTION}`, `#{NODETERM_HOOK_ENDPOINT}`). That a format resolves a session's
// environment, and that `update-environment` rewrites SSH_CONNECTION on every create and attach, are
// properties of tmux, not of this repo, so they are measured here with the conf text we ship.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { tmuxConf } from './pty-manager'
import { createSessionReaper } from './session-budget'
import { makeTmuxTmpdir } from './tmux-test-socket'

/** Private socket name in a private TMUX_TMPDIR: never a live nodeterm server. */
const SOCKET = `nt-reapown-${process.pid}`
const SSH = '192.0.2.10 50022 192.0.2.20 22'
const OWN = '/data/this-instance/hook-endpoint.env'
const HOUR = 3600

const hasTmux = ((): boolean => {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

let tmp = ''
let conf = ''

function tmux(args: string[], env: Record<string, string> = {}): string {
  const base = { ...process.env }
  delete base.SSH_CONNECTION
  delete base.NODETERM_HOOK_ENDPOINT
  return execFileSync('tmux', ['-L', SOCKET, ...args], {
    env: { ...base, ...env, TMUX_TMPDIR: tmp },
    stdio: ['ignore', 'pipe', 'pipe']
  }).toString()
}

const spawn = (name: string, o: { ssh?: boolean; endpoint?: string } = {}): void => {
  tmux(
    [
      '-f',
      conf,
      'new-session',
      '-d',
      ...(o.endpoint ? ['-e', `NODETERM_HOOK_ENDPOINT=${o.endpoint}`] : []),
      '-s',
      name,
      'sleep 300'
    ],
    o.ssh ? { SSH_CONNECTION: SSH } : {}
  )
}

const names = (): string[] => tmux(['list-sessions', '-F', '#{session_name}']).trim().split('\n').sort()

const reaper = (availableMb: number): ReturnType<typeof createSessionReaper> =>
  createSessionReaper({
    tmuxBin: () => 'tmux',
    sockets: [SOCKET],
    exec: async (_bin, args) => tmux(args.slice(2)),
    readMem: () => ({ availableMb, totalMb: 64_000 }),
    env: { NODETERM_SESSION_MAX_DETACHED: '1' },
    // Sessions created a moment ago, judged from two days later: silent past any grace window.
    nowSec: () => Math.floor(Date.now() / 1000) + 48 * HOUR,
    log: () => {},
    ownHookEndpoint: () => OWN
  })

describe.skipIf(!hasTmux || process.platform === 'win32')('session ownership on a real tmux', () => {
  beforeAll(() => {
    tmp = makeTmuxTmpdir('ntreap-', SOCKET)
    conf = path.join(tmp, 'tmux.conf')
    fs.writeFileSync(conf, tmuxConf(2000))
    spawn('nt-mine-a', { endpoint: OWN })
    spawn('nt-mine-b', { endpoint: OWN })
    spawn('nt-ssh-agent', { ssh: true, endpoint: '/remote/project.env' })
    spawn('nt-ssh-plain', { ssh: true })
    spawn('nt-other-local', { endpoint: '/data/other-instance/hook-endpoint.env' })
  })

  afterAll(() => {
    try {
      tmux(['kill-server'])
    } catch {
      /* already gone */
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('over the cap, only the excess of our OWN sessions is reaped', async () => {
    expect(await reaper(40_000).sweep()).toBe(1)
    const left = names()
    expect(left).toHaveLength(4)
    expect(left).toEqual(expect.arrayContaining(['nt-other-local', 'nt-ssh-agent', 'nt-ssh-plain']))
  })

  it('under real memory pressure every idle detached session is reapable', async () => {
    expect(await reaper(500).sweep()).toBe(4)
  })
})
