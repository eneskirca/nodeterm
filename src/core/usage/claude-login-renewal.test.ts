import { EventEmitter } from 'events'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeAccount } from '../../shared/types'
import { registerClaudeAccountsSource, resetClaudeAccountsSourceForTests } from '../claude-config-dir'
import { initPlatform, resetPlatformForTests } from '../platform'
import { fakePlatform } from '../platform-fake'
import {
  claudeRenewalEnv,
  loginExpired,
  renewableConfigDir,
  renewClaudeLogin,
  type RenewalDeps
} from './claude-login-renewal'

describe('loginExpired', () => {
  it('needs a known expiry; the lead applies only when asked for', () => {
    expect(loginExpired(null, 1000)).toBe(false)
    expect(loginExpired(1000, 1000)).toBe(true)
    expect(loginExpired(1001, 1000)).toBe(false)
    expect(loginExpired(1001, 1000, 60_000)).toBe(true)
  })
})

describe('claudeRenewalEnv', () => {
  it('drops node, session, account and API-key variables and sets only CLAUDE_CONFIG_DIR', () => {
    const base = {
      HOME: '/h', PATH: '/usr/bin', NODETERM_NODE_ID: 'n', NODETERM_HOOK_PORT: '1', CLAUDECODE: '1',
      CLAUDE_CONFIG_DIR: '/other', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', anthropic_auth_token: 'l', TMUX: 'x', TMUX_PANE: '%1'
    }
    expect(claudeRenewalEnv(base, '/meter', '/opt/bin:/usr/bin')).toEqual({
      HOME: '/h', PATH: '/opt/bin:/usr/bin', CLAUDE_CONFIG_DIR: '/meter'
    })
    expect(base.CLAUDE_CONFIG_DIR).toBe('/other')
  })
  it('keeps the inherited PATH when the login shell gave none', () => {
    expect(claudeRenewalEnv({ PATH: '/usr/bin' }, '/meter', null).PATH).toBe('/usr/bin')
  })
})

describe('renewClaudeLogin', () => {
  const child = () => Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    kill: vi.fn()
  })
  const deps = (
    exec: unknown,
    bin: string | null = '/opt/bin/claude',
    platform: NodeJS.Platform = 'linux'
  ): RenewalDeps => ({
    platform,
    findBin: async () => bin,
    shellPath: async () => '/opt/bin',
    exec: exec as RenewalDeps['exec']
  })
  afterEach(() => vi.useRealTimers())

  it('runs the resolved CLI without a shell, in the account dir, with stdin closed', async () => {
    const c = child()
    const exec = vi.fn((_bin, _args, _opts, cb) => { queueMicrotask(() => cb(null, '', '')); return c })
    await renewClaudeLogin('/meter', deps(exec))
    const [bin, args, opts] = exec.mock.calls[0]
    expect(bin).toBe('/opt/bin/claude')
    expect(args).toEqual(['-p', '/usage', '--output-format', 'json'])
    expect(opts).toMatchObject({ cwd: '/meter' })
    expect(opts.shell).toBeUndefined()
    expect(opts.env.CLAUDE_CONFIG_DIR).toBe('/meter')
    expect(c.stdin.end).toHaveBeenCalledWith()
  })

  it('runs a relative hit from where it was found, never from the account dir', async () => {
    // `.` on PATH: the lookup answers `claude` (relative to the app's cwd). Handed on unchanged,
    // the child — whose cwd is the account dir — would resolve it against that dir instead.
    const exec = vi.fn((_bin, _args, _opts, cb) => { queueMicrotask(() => cb(null, '', '')); return child() })
    await renewClaudeLogin('/meter', { ...deps(exec), findBin: async () => 'claude' })
    expect(exec.mock.calls[0][0]).toBe(path.resolve('claude'))
    expect(path.isAbsolute(exec.mock.calls[0][0])).toBe(true)
    expect(exec.mock.calls[0][2]).toMatchObject({ cwd: '/meter' })
  })

  it('never throws: no binary, a failing CLI, a throwing spawn', async () => {
    const exec = vi.fn((_b, _a, _o, cb) => { queueMicrotask(() => cb(new Error('exit 1'))); return child() })
    await expect(renewClaudeLogin('/meter', deps(exec, null))).resolves.toBe('no-cli')
    expect(exec).not.toHaveBeenCalled()
    await expect(renewClaudeLogin('/meter', deps(exec))).resolves.toBe('attempted')
    await expect(renewClaudeLogin('/meter', deps(() => { throw new Error('EACCES') }))).resolves.toBe('no-cli')
  })

  it.each(['linux', 'darwin'] as const)('tells a CLI that did not start from one that failed (%s)', async (platform) => {
    const enoent = Object.assign(new Error('spawn'), { code: 'ENOENT' })
    const exec = vi.fn((_b, _a, _o, cb) => { queueMicrotask(() => cb(enoent, '', '')); return child() })
    expect(await renewClaudeLogin('/meter', deps(exec, '/opt/bin/claude', platform))).toBe('no-cli')
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('does not call a CLI that printed too much one that did not start', async () => {
    const tooMuch = Object.assign(new Error('maxBuffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
    const exec = vi.fn((_b, _a, _o, cb) => { queueMicrotask(() => cb(tooMuch, '', '')); return child() })
    expect(await renewClaudeLogin('/meter', deps(exec))).toBe('attempted')
  })

  describe('on macOS, where a CLI before 2.1 shares one Keychain entry between accounts', () => {
    const answering = (version: string | Error) => vi.fn((_bin, args, _opts, cb) => {
      queueMicrotask(() => args[0] === '--version' && version instanceof Error
        ? cb(version, '', '')
        : cb(null, args[0] === '--version' ? version : '{}', ''))
      return child()
    })
    const argsOf = (exec: ReturnType<typeof answering>) => exec.mock.calls.map(([bin, args]) => [bin, args[0]])

    it('checks the version of the very executable it then runs', async () => {
      const exec = answering('2.1.358 (Claude Code)\n')
      expect(await renewClaudeLogin('/meter', deps(exec, '/opt/bin/claude', 'darwin'))).toBe('attempted')
      expect(argsOf(exec)).toEqual([['/opt/bin/claude', '--version'], ['/opt/bin/claude', '-p']])
      expect(exec.mock.calls[0][2].env.CLAUDE_CONFIG_DIR).toBe('/meter')
    })
    it.each([['2.0.14 (Claude Code)'], ['garbage'], [''], [new Error('exit 1')]])(
      'renews nothing when the version is %s', async (version) => {
        const exec = answering(version)
        expect(await renewClaudeLogin('/meter', deps(exec, '/opt/bin/claude', 'darwin'))).toBe('unsupported-cli')
        expect(argsOf(exec)).toEqual([['/opt/bin/claude', '--version']])
      })
    it('is not asked elsewhere: credentials are files inside each config dir there', async () => {
      const exec = answering('2.0.14')
      expect(await renewClaudeLogin('/meter', deps(exec))).toBe('attempted')
      expect(argsOf(exec)).toEqual([['/opt/bin/claude', '-p']])
    })
  })

  it('settles even when the killed child never closes its pipes', async () => {
    vi.useFakeTimers()
    const c = child()
    const done = vi.fn()
    void renewClaudeLogin('/meter', deps(() => c)).then(done)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(c.kill.mock.calls).toEqual([['SIGTERM']])
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(c.kill).toHaveBeenCalledWith('SIGKILL')
    expect(done).toHaveBeenCalled()
  })
})

describe('a renewal that hangs on Windows', () => {
  afterEach(() => vi.useRealTimers())
  it('ends the whole process tree, not just the cmd.exe wrapper', async () => {
    vi.useFakeTimers()
    const c = Object.assign(new EventEmitter(), {
      pid: 42, stdin: Object.assign(new EventEmitter(), { end: vi.fn() }), kill: vi.fn()
    })
    const exec = vi.fn((_b: string, _a: string[]) => c)
    const done = vi.fn()
    void renewClaudeLogin('/meter', {
      platform: 'win32', findBin: async () => 'C:\\bin\\claude.exe', shellPath: async () => null,
      exec: exec as unknown as RenewalDeps['exec']
    }).then(done)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(exec.mock.calls[1].slice(0, 2)).toEqual(['taskkill', ['/pid', '42', '/t', '/f']])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(done).toHaveBeenCalledWith('attempted')
    expect(c.kill).not.toHaveBeenCalled()
  })
})

describe('renewableConfigDir', () => {
  let home: string
  let accounts: ClaudeAccount[]
  const acct = (id: string, extra: Partial<ClaudeAccount> = {}): ClaudeAccount =>
    ({ id, label: id, createdAt: 0, ...extra })

  beforeEach(async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-renew-'))
    await fs.mkdir(path.join(home, '.claude'))
    await fs.writeFile(path.join(home, '.claude', '.credentials.json'), '{}')
    await fs.mkdir(path.join(home, '.meter'))
    vi.spyOn(os, 'homedir').mockReturnValue(home)
    initPlatform(fakePlatform({ userDataDir: path.join(home, 'data') }))
    accounts = []
    registerClaudeAccountsSource(() => accounts)
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    resetClaudeAccountsSourceForTests()
    resetPlatformForTests()
    await fs.rm(home, { recursive: true, force: true })
  })

  it('answers local managed and linked accounts', async () => {
    accounts = [acct('m'), acct('l', { configDir: path.join(home, '.meter') })]
    expect(await renewableConfigDir('m')).toBe(path.join(home, 'data', 'claude-accounts', 'm'))
    expect(await renewableConfigDir('l')).toBe(path.join(home, '.meter'))
  })
  it('refuses the system account, SSH, pending and unknown accounts', async () => {
    accounts = [acct('ssh', { host: 'me@box' }), acct('wait', { pending: true })]
    for (const id of [undefined, '', 'ssh', 'wait', 'nope']) expect(await renewableConfigDir(id)).toBeNull()
  })
  it('refuses a linked dir that is the system login under another name', async () => {
    await fs.symlink(path.join(home, '.claude'), path.join(home, '.alias'), 'junction')
    await fs.link(path.join(home, '.claude', '.credentials.json'), path.join(home, '.meter', '.credentials.json'))
    accounts = [
      acct('same', { configDir: path.join(home, '.claude') }),
      acct('alias', { configDir: path.join(home, '.alias') }),
      acct('hardlink', { configDir: path.join(home, '.meter') })
    ]
    for (const a of accounts) expect(await renewableConfigDir(a.id)).toBeNull()
  })
  it('refuses the dir $CLAUDE_CONFIG_DIR makes the system one', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, '.meter'))
    accounts = [acct('l', { configDir: path.join(home, '.meter') }), acct('m')]
    expect(await renewableConfigDir('l')).toBeNull()
    expect(await renewableConfigDir('m')).not.toBeNull()
  })
  // A file symlink needs a privilege a stock Windows account does not have.
  it.skipIf(process.platform === 'win32')('refuses a credentials file symlinked to the system one', async () => {
    await fs.symlink(path.join(home, '.claude', '.credentials.json'), path.join(home, '.meter', '.credentials.json'))
    accounts = [acct('shared', { configDir: path.join(home, '.meter') })]
    expect(await renewableConfigDir('shared')).toBeNull()
  })
})
