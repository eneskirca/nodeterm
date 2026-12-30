// WHOSE SESSION IS IT, MEASURED ON A REAL TMUX.
//
// The reaper tells its own sessions from another nodeterm's by comparing two values INSIDE a tmux
// format (`#{==:#{SSH_CONNECTION},…}`, the same for NODETERM_HOOK_ENDPOINT). That a format resolves a
// session's environment, that the comparison is byte-exact whatever either side holds, and that
// `update-environment` rewrites SSH_CONNECTION on every create and attach, are properties of tmux,
// not of this repo, so they are measured here with the conf text we ship.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawn as spawnProcess, type ChildProcess } from 'child_process'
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

/**
 * ANY VALUE. A session's environment is free text its owner controls, and the listing is one line per
 * window with `|` between columns. Each case is a value (theirs or ours) that once changed what the
 * reaper read about a session.
 */
describe.skipIf(!hasTmux || process.platform === 'win32')('hostile and awkward environment values', () => {
  const A = `nt-reapenv-${process.pid}`
  const B = `nt-reapenvb-${process.pid}`
  let dir = ''
  let cnf = ''
  let clients: ChildProcess[] = []

  const run = (socket: string, args: string[], env: Record<string, string> = {}): string => {
    const base = { ...process.env }
    for (const k of ['SSH_CONNECTION', 'NODETERM_HOOK_ENDPOINT', 'LC_ALL', 'LC_CTYPE', 'LANG']) delete base[k]
    return execFileSync('tmux', ['-L', socket, ...args], {
      env: { ...base, LC_ALL: 'C.UTF-8', ...env, TMUX_TMPDIR: dir },
      stdio: ['ignore', 'pipe', 'pipe']
    }).toString()
  }
  const create = (name: string, o: { endpoint?: string; ssh?: string; socket?: string } = {}): void => {
    const e = o.endpoint === undefined ? [] : ['-e', `NODETERM_HOOK_ENDPOINT=${o.endpoint}`]
    run(
      o.socket ?? A,
      ['-f', cnf, 'new-session', '-d', ...e, '-s', name, 'sleep 300'],
      o.ssh ? { SSH_CONNECTION: o.ssh } : {}
    )
  }
  const left = (socket = A): string[] =>
    run(socket, ['list-sessions', '-F', '#{session_name}']).trim().split('\n').sort()

  /** A real client, so tmux itself counts the session as attached. */
  const attach = async (name: string): Promise<void> => {
    clients.push(
      spawnProcess('tmux', ['-L', A, '-C', 'attach-session', '-t', `=${name}`], {
        env: { ...process.env, TMUX_TMPDIR: dir },
        stdio: ['pipe', 'ignore', 'ignore']
      })
    )
    await expect
      .poll(() => run(A, ['display-message', '-p', '-t', `=${name}:`, '#{session_attached}']).trim(), { timeout: 10_000 })
      .toBe('1')
  }

  const sweep = (
    o: {
      mem?: number
      cap?: number
      locale?: string
      own?: string | null
      ownSsh?: string
      aheadH?: number
      nowSec?: number
      sockets?: string[]
      afterFirstListing?: () => Promise<void>
    } = {}
  ): Promise<number> => {
    let listings = 0
    return createSessionReaper({
      tmuxBin: () => 'tmux',
      sockets: o.sockets ?? [A],
      exec: async (_bin, args) => {
        const out = run(args[1], args.slice(2), o.locale ? { LC_ALL: o.locale } : {})
        if (args[2] === 'list-windows' && ++listings === 1) await o.afterFirstListing?.()
        return out
      },
      readMem: () => ({ availableMb: o.mem ?? 40_000, totalMb: 64_000 }),
      env: {
        NODETERM_SESSION_MAX_DETACHED: String(o.cap ?? 1),
        ...(o.ownSsh ? { SSH_CONNECTION: o.ownSsh } : {})
      },
      nowSec: () => o.nowSec ?? Math.floor(Date.now() / 1000) + (o.aheadH ?? 48) * HOUR,
      log: () => {},
      ownHookEndpoint: () => (o.own === undefined ? OWN : o.own)
    }).sweep()
  }

  beforeEach(() => {
    dir = makeTmuxTmpdir('ntreap-', B)
    cnf = path.join(dir, 'tmux.conf')
    fs.writeFileSync(cnf, tmuxConf(2000))
  })

  afterEach(() => {
    for (const c of clients) c.kill()
    clients = []
    for (const s of [A, B]) {
      try {
        run(s, ['kill-server'])
      } catch {
        /* never started, or already gone */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A value whose later lines look like whole rows for `name`, in every column count we ever read. */
  const forged = (name: string, clientsCol: number, stamp: number): string =>
    ['/x', ...['', '|1', '||'].map((tail) => `${name}|${clientsCol}|${stamp}|${stamp}${tail}`), ''].join('\n')

  it.each([
    ['before', 'nt-a-evil'],
    ['after', 'nt-z-evil']
  ])('a forged row listed %s the real one never gets an ATTACHED session killed', async (_where, evil) => {
    create(evil, { endpoint: forged('nt-victim', 0, 1) })
    create('nt-victim', { endpoint: OWN })
    await attach('nt-victim')
    expect(await sweep({ mem: 500 })).toBe(1)
    expect(left()).toEqual(['nt-victim'])
  })

  it('…nor through SSH_CONNECTION, nor when the client attaches between plan and kill', async () => {
    create('nt-a-evil', { ssh: forged('nt-victim', 0, 1) })
    create('nt-victim', { endpoint: OWN })
    expect(await sweep({ mem: 500, afterFirstListing: () => attach('nt-victim') })).toBe(1)
    expect(left()).toEqual(['nt-victim'])
  })

  it("a forged row cannot change a real session's clock: an idle one stays reapable", async () => {
    create('nt-a-evil', { endpoint: forged('nt-idle', 0, 9_999_999_999) })
    create('nt-idle', { endpoint: OWN })
    expect(await sweep({ mem: 500 })).toBe(2)
  })

  it('a forged row on one socket cannot condemn a recently active session on the other', async () => {
    create('nt-a-evil', { endpoint: forged('nt-busy', 0, 1) })
    create('nt-busy', { endpoint: OWN, socket: B })
    expect(await sweep({ mem: 500, aheadH: 0, sockets: [A, B] })).toBe(0)
    expect(left(B)).toEqual(['nt-busy'])
  })

  it('a value holding the column separator leaves its session reapable under pressure', async () => {
    create('nt-pipe', { endpoint: '/x|y|z' })
    create('nt-pipe-ssh', { ssh: 'a|b' })
    expect(await sweep({ cap: 1 })).toBe(0) // still another instance's: the cap spares both
    expect(await sweep({ mem: 500 })).toBe(2)
  })

  // Our own path is written INTO the format, so its characters must neither end the comparison early
  // nor be expanded; and tmux rewrites what it PRINTS without a UTF-8 locale, never what it compares.
  const AWKWARD = '/data/Özgür/$HOME a,b}c{d#{session_name}#e:%H;"q|r/hook-endpoint.env'
  it.each([
    ['C', '/data/Özgür/hook-endpoint.env'],
    ['C', '/data/$HOME/hook-endpoint.env'],
    ['C', AWKWARD],
    ['C.UTF-8', AWKWARD],
    // `##[` is a style to tmux and is printed as it stands, so doubling the `#` alone left a path
    // holding `#[` unequal to itself: every session of ours read as another instance's.
    ['C', '/data/C#[1]/hook-endpoint.env'],
    ['C.UTF-8', '/data/a##[b]#[c[d/hook-endpoint.env']
  ])('our own path is recognised whatever it contains (LC_ALL=%s, %s)', async (locale, own) => {
    for (const n of ['a', 'b', 'c', 'd']) create(`nt-mine-${n}`, { endpoint: own })
    create('nt-near', { endpoint: `${own}x` })
    expect(await sweep({ own, locale })).toBe(3)
    expect(left()).toContain('nt-near')
  })

  it('a server started from an SSH login owns the sessions carrying that same login', async () => {
    const ssh6 = 'fe80::1%eth0 50022 fe80::2%eth0 22'
    for (const n of ['a', 'b', 'c']) create(`nt-m-${n}`, { ssh: ssh6, endpoint: OWN })
    expect(await sweep({ ownSsh: SSH })).toBe(0)
    expect(await sweep({ ownSsh: ssh6 })).toBe(2)
  })

  it('a session with no ownership evidence counts as our own', async () => {
    for (const n of ['a', 'b', 'c']) create(`nt-bare-${n}`)
    expect(await sweep()).toBe(2)
  })

  it('an instance that cannot name its own endpoint compares none', async () => {
    for (const n of ['a', 'b', 'c']) create(`nt-t-${n}`, { endpoint: '/data/other-instance/hook-endpoint.env' })
    expect(await sweep({ own: null })).toBe(2)
  })

  it.each([
    ['first', A, B],
    ['second', B, A]
  ])('one name on two sockets: only the silent twin dies (silent on the %s socket)', async (_w, silent, busy) => {
    const lastOutput = (socket: string): number =>
      Number(run(socket, ['display-message', '-p', '-t', '=nt-twin:', '#{window_activity}']).trim())
    create('nt-twin', { endpoint: OWN, socket: silent })
    const since = lastOutput(silent)
    await expect.poll(() => Date.now() / 1000, { timeout: 10_000 }).toBeGreaterThan(since + 2)
    create('nt-twin', { endpoint: OWN, socket: busy })
    // Judged at the last second the busy twin is still inside the 6 h grace window.
    const nowSec = lastOutput(busy) + 6 * HOUR - 1
    expect(await sweep({ mem: 500, nowSec, sockets: [A, B] })).toBe(1)
    expect(left(busy)).toEqual(['nt-twin'])
    expect(() => left(silent)).toThrow()
  })
})
