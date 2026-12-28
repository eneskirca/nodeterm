import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import WebSocket from 'ws'
import { startServer } from '../../src/server/index'
import { IPC } from '../../src/shared/ipc'
import type { ClaudeUsage } from '../../src/shared/types'

/**
 * Server Edition: the refresh button's `usage:refresh` on a headless host, end to end.
 *
 * The usage service lives in core, so the login renewal of a local linked/managed Claude account
 * (core/usage/claude-login-renewal.ts) runs on the SERVER's machine when the owner's browser
 * presses refresh. This boots the real server on a scratch data dir with a fake `claude` on the
 * login-shell PATH and pins what that means:
 *  - the owner's click starts the CLI once, in the account's own config dir, without the
 *    session/API-key variables of the server's own environment, and usage is then read with the
 *    token the CLI left behind;
 *  - boot, the background poll and a passive `usage:fetch` never start it;
 *  - nodeterm itself never writes the credentials file, and no token reaches the browser;
 *  - a socket that is not signed in cannot reach the channel at all.
 *
 * Credentials here are fixtures in a temp dir; the usage endpoint is a stub.
 */
describe('server e2e: usage:refresh renews an expired linked login through the CLI', () => {
  let tmp: string, dataDir: string, close: (() => Promise<void>) | undefined, port: number, cookie: string
  let cliLog: string
  const usageTokens: string[] = []
  const realFetch = globalThis.fetch
  const accountDir = (name: string): string => path.join(tmp, name)
  const credsFile = (name: string): string => path.join(accountDir(name), '.credentials.json')
  const writeLogin = (name: string, token: string, expiresAt: number): void => {
    fs.mkdirSync(accountDir(name), { recursive: true })
    fs.writeFileSync(credsFile(name), JSON.stringify({
      claudeAiOauth: { accessToken: token, refreshToken: `fixture-refresh-${name}`, expiresAt }
    }))
  }
  // Renewal runs only: the server's own capability probes (`claude --version` / `--help` at boot)
  // find the same fake CLI and are not what this file is about.
  const cliRuns = (): string[] =>
    fs.existsSync(cliLog)
      ? fs.readFileSync(cliLog, 'utf-8').split('\n').filter((l) => l.startsWith('run argv=[-p '))
      : []
  // Bytes and mtime through ONE descriptor, so both describe the same file: a stat by path
  // followed by a read by path is two looks at a name that could be re-pointed in between.
  const snapshot = (file: string): { bytes: string; mtimeMs: number } => {
    const fd = fs.openSync(file, 'r')
    try {
      return { bytes: fs.readFileSync(fd, 'utf-8'), mtimeMs: fs.fstatSync(fd).mtimeMs }
    } finally {
      fs.closeSync(fd)
    }
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-usage-renew-e2e-'))
    dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir)
    cliLog = path.join(tmp, 'cli.log')
    const bin = path.join(tmp, 'bin')
    fs.mkdirSync(bin)
    // The fake CLI: records how it was started, then does what Claude Code does when it renews a
    // login — rewrites ITS OWN credentials file. The account named `dead` keeps its old login, as
    // a refresh token the server refuses would.
    fs.writeFileSync(path.join(bin, 'claude'), [
      '#!/bin/sh',
      `LOG='${cliLog}'`,
      'names=$(env | sed "s/=.*//" | grep -iE "^(NODETERM_|CLAUDE|ANTHROPIC_|TMUX)" | sort | tr "\\n" " ")',
      'echo "run argv=[$*] cwd=[$(pwd -P)] cfg=[$CLAUDE_CONFIG_DIR] names=[$names]" >> "$LOG"',
      'case "$CLAUDE_CONFIG_DIR" in *dead) exit 1 ;; esac',
      'exp=$(( ($(date +%s) + 28800) * 1000 ))',
      'printf \'{"claudeAiOauth":{"accessToken":"fixture-renewed-token","refreshToken":"fixture-refresh-new","expiresAt":%s}}\' "$exp" > "$CLAUDE_CONFIG_DIR/.credentials.json"',
      'printf \'{"type":"result"}\\n\''
    ].join('\n') + '\n', { mode: 0o755 })
    // The login shell the server asks for its PATH (core/exec-path.ts): a fixture that answers
    // with the fake CLI's directory first, so the lookup is the real one.
    const shell = path.join(tmp, 'login-shell')
    fs.writeFileSync(shell, `#!/bin/sh\nprintf '__NT_PATH_START__%s__NT_PATH_END__' '${bin}:/usr/bin:/bin'\n`, { mode: 0o755 })
    vi.stubEnv('SHELL', shell)
    // The server's own environment, as when it is started inside an agent session or a canvas pane.
    vi.stubEnv('NODETERM_NODE_ID', 'node-of-the-server')
    vi.stubEnv('CLAUDECODE', '1')
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-env-token')
    vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-api-key')
    vi.stubEnv('TMUX_PANE', '%9')
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')

    const past = Date.now() - 60 * 60_000
    writeLogin('linked', 'fixture-expired-token', past)
    writeLogin('passive', 'fixture-expired-passive', past)
    writeLogin('dead', 'fixture-expired-dead', past)
    fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
      claudeAccounts: ['linked', 'passive', 'dead'].map((id) => ({
        id, label: id, createdAt: 0, configDir: accountDir(id)
      }))
    }))

    // Only the usage endpoint is stubbed; the test's own requests to the local server are real.
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      if (!url.startsWith('https://api.anthropic.com/')) return realFetch(input as RequestInfo, init)
      usageTokens.push(String((init?.headers as Record<string, string>)?.authorization))
      return new Response(JSON.stringify({ five_hour: { utilization: 12, resets_at: null } }))
    })

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      rendererDir: path.join(dataDir, 'no-renderer'),
      insecureHttp: false,
      passwordSeed: 'e2e-password-123',
      installHooks: false
    })
    port = srv.port
    close = srv.close
    const res = await realFetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'password=e2e-password-123',
      redirect: 'manual'
    })
    expect(res.status).toBe(303)
    cookie = res.headers.get('set-cookie')!.split(';')[0]
  }, 30_000)

  afterAll(async () => {
    await close?.()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const owner = async (): Promise<WebSocket> => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } })
    await new Promise<void>((res, rej) => {
      ws.on('open', () => res())
      ws.on('error', rej)
    })
    return ws
  }
  let nextId = 1
  const request = (ws: WebSocket, method: string, args: unknown[]): Promise<{ raw: string; result: ClaudeUsage }> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const onMessage = (d: WebSocket.RawData, isBinary: boolean): void => {
        if (isBinary) return
        const raw = d.toString()
        const m = JSON.parse(raw)
        if (m.t !== 'res' || m.id !== id) return
        ws.off('message', onMessage)
        if (!m.ok) reject(new Error(`${method} rejected: ${JSON.stringify(m.error)}`))
        else resolve({ raw, result: m.result as ClaudeUsage })
      }
      ws.on('message', onMessage)
      ws.send(JSON.stringify({ t: 'req', id, method, args }))
      setTimeout(() => reject(new Error(`${method} timed out`)), 20_000)
    })

  it('boot, the background poll and a passive usage:fetch start no CLI and send no expired token', async () => {
    const ws = await owner()
    // The server polls every local account at boot, ungated: this first answer comes from that
    // sweep (or joins it).
    expect((await request(ws, IPC.usageFetch, ['passive'])).result).toMatchObject({ loginExpired: 'renewable' })
    // A login that changed on disk makes the next `usage:fetch` a real read instead of a cached
    // answer — the path the popover takes when it opens. It must still not renew.
    fs.writeFileSync(path.join(accountDir('passive'), '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'passive@example.test' } }))
    const passive = await request(ws, IPC.usageFetch, ['passive'])
    expect(passive.result).toMatchObject({ status: 'error', loginExpired: 'renewable', limits: [] })
    expect(cliRuns()).toEqual([])
    expect(usageTokens).toEqual([])
    ws.close()
  }, 30_000)

  it('the owner’s refresh starts the CLI once in the account dir and reads usage with the renewed login', async () => {
    const ws = await owner()
    const { raw, result } = await request(ws, IPC.usageRefresh, ['linked'])
    const runs = cliRuns()
    expect(runs).toHaveLength(1)
    const dir = fs.realpathSync(accountDir('linked'))
    expect(runs[0]).toContain('argv=[-p /usage --output-format json]')
    expect(runs[0]).toContain(`cwd=[${dir}]`)
    expect(runs[0]).toContain(`cfg=[${accountDir('linked')}]`)
    // Nothing of the server's own session, account or API key reaches the CLI.
    expect(runs[0]).toContain('names=[CLAUDE_CONFIG_DIR ]')
    expect(result.status).toBe('ok')
    expect(result.loginExpired).toBeUndefined()
    expect(usageTokens).toEqual(['Bearer fixture-renewed-token'])
    // The browser gets numbers, never a credential.
    expect(raw).not.toMatch(/fixture-(renewed|expired|refresh|env|api)/)
    ws.close()
  }, 30_000)

  it('the system account’s refresh never starts the CLI', async () => {
    const before = cliRuns().length
    const ws = await owner()
    await request(ws, IPC.usageRefresh, [])
    expect(cliRuns()).toHaveLength(before)
    ws.close()
  }, 30_000)

  it('a renewal that does not work leaves the credentials file exactly as the CLI left it', async () => {
    const file = credsFile('dead')
    const before = snapshot(file)
    const ws = await owner()
    const { raw, result } = await request(ws, IPC.usageRefresh, ['dead'])
    expect(result).toMatchObject({ status: 'error', loginExpired: 'sign-in', limits: [] })
    expect(cliRuns().filter((l) => l.includes('dead'))).toHaveLength(1)
    expect(snapshot(file)).toEqual(before)
    expect(usageTokens).not.toContain('Bearer fixture-expired-dead')
    expect(raw).not.toMatch(/fixture-/)
    // Pressing again starts the CLI again: there is no backoff, each click is one attempt.
    await request(ws, IPC.usageRefresh, ['dead'])
    expect(cliRuns().filter((l) => l.includes('dead'))).toHaveLength(2)
    ws.close()
  }, 30_000)

  it('a socket that is not signed in never reaches the channel', async () => {
    const before = cliRuns().length
    writeLogin('passive', 'fixture-expired-passive', Date.now() - 60 * 60_000)
    const status = await new Promise<number | string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'req', id: 1, method: IPC.usageRefresh, args: ['passive'] }))
        setTimeout(() => resolve('opened'), 1500)
      })
      ws.on('error', () => {})
    })
    expect(status).toBe(401)
    expect(cliRuns()).toHaveLength(before)
  }, 30_000)
})
