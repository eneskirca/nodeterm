// Renewing the login of a local managed/linked Claude account on an explicit refresh.
//
// An access token lives ~8 h and only Claude Code renews it, so an account no session runs in goes
// dark after that. nodeterm still never writes a credential or touches a refresh token: it runs
// the CLI once in that account's config dir and lets the CLI renew its own login. MEASURED on
// Claude Code 2.1.358: `claude -p "/usage"` renews an expired token and costs no tokens and no
// turn; `claude auth status` does not renew.
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { claudeAccountsSnapshot, claudeConfigDirFor } from '../claude-config-dir'
import { claudeSystemConfigDir } from '../agents/hooks/claude'
import { isSupportedClaudeVersion, usageCredsPaths } from '../claude-accounts-core'
import { directExecutableInvocation, envPathKey, findInLoginPath, resolveShellPath } from '../exec-path'

const RENEWAL_ARGS = ['-p', '/usage', '--output-format', 'json']
const RENEWAL_TIMEOUT_MS = 60_000
const VERSION_TIMEOUT_MS = 5_000
/** After the timeout's own kill: how long to wait for the child's pipes to close before giving up. */
const KILL_GRACE_MS = 5_000
/** Renew a token this close to its expiry too — it would lapse under the read that follows. */
export const RENEWAL_LEAD_MS = 60_000

/** False for an unknown expiry: without one nothing may be concluded about the token. */
export function loginExpired(expiresAt: number | null, now: number, leadMs = 0): boolean {
  return expiresAt !== null && expiresAt <= now + leadMs
}

/**
 * The child's environment. A PREFIX sweep, unlike `NESTED_AGENT_ENV_STRIP`: that list spares
 * `CLAUDE_CONFIG_DIR` because the app sets it on purpose, while here it is set afterwards. The
 * child must not report as a canvas node (`NODETERM_*`), believe it is nested in a session
 * (`CLAUDE*`, `TMUX*`), or bill an API key or gateway (`ANTHROPIC_*`) instead of this login. PATH
 * is the login shell's: an npm-installed `claude` needs `node` on it, and a Dock launch has neither.
 */
export function claudeRenewalEnv(
  base: NodeJS.ProcessEnv,
  configDir: string,
  shellPath: string | null
): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(base).filter(([k]) => !/^(NODETERM_|CLAUDE|ANTHROPIC_|TMUX)/i.test(k))
  )
  return {
    ...env,
    ...(shellPath ? { [envPathKey(env)]: shellPath } : {}),
    CLAUDE_CONFIG_DIR: configDir
  }
}

const realpathOr = (p: string): Promise<string> => fs.realpath(p).catch(() => path.resolve(p))

/** One file under two names that `realpath` cannot tell: a hard link. */
async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([fs.stat(a, { bigint: true }), fs.stat(b, { bigint: true })])
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino
  } catch {
    return false // one of them is not there
  }
}

/**
 * The config dir whose login may be renewed for this account, or null. Local, settled accounts
 * only. Never the system login — live sessions own it — including when a linked dir (or its
 * credentials file) is that same login under another name.
 */
export async function renewableConfigDir(accountId?: string): Promise<string | null> {
  const account = accountId ? claudeAccountsSnapshot().find((a) => a.id === accountId) : undefined
  if (!account || account.host || account.pending) return null
  const dir = claudeConfigDirFor(account.id)
  // Both the dir system sessions use now (`$CLAUDE_CONFIG_DIR` may name it) and the default one.
  for (const system of [claudeSystemConfigDir(), path.join(os.homedir(), '.claude')]) {
    if (await isSameLogin(dir, system)) return null
  }
  return dir
}

async function isSameLogin(dirA: string, dirB: string): Promise<boolean> {
  const [a, b, credsA, credsB] = await Promise.all([
    realpathOr(dirA),
    realpathOr(dirB),
    credentialStoreOf(dirA),
    credentialStoreOf(dirB)
  ])
  return a === b || credsA === credsB || isSameFile(credsA, credsB)
}

/** The credentials file behind a config dir, symlinks resolved: two linked dirs can share one, and
 *  two CLIs renewing it at once would race for the same refresh token. */
export async function credentialStoreOf(configDir: string): Promise<string> {
  const { credsFile } = usageCredsPaths(os.homedir(), await realpathOr(configDir))
  return realpathOr(credsFile)
}

export interface RenewalDeps {
  platform: NodeJS.Platform
  findBin: (bin: string) => Promise<string | null>
  shellPath: () => Promise<string | null>
  exec: typeof execFile
}

const defaultDeps: RenewalDeps = {
  platform: process.platform,
  findBin: findInLoginPath,
  shellPath: resolveShellPath,
  exec: execFile
}

/** 'attempted' says nothing about success: the CLI's exit code does not tell whether the token
 *  moved, so the caller re-reads the credentials. The others = nothing was renewed. */
export type RenewalOutcome = 'attempted' | 'unsupported-cli' | 'no-cli'

/** `started` false = there was no process at all; `stdout` null = it failed or was killed. */
interface CliRun {
  started: boolean
  stdout: string | null
}
const NOT_STARTED: CliRun = { started: false, stdout: null }

/** Run the CLI once. Never rejects. */
function runCli(
  { exec, platform }: Pick<RenewalDeps, 'exec' | 'platform'>,
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeout: number
): Promise<CliRun> {
  const invocation = directExecutableInvocation(bin, args)
  if (!invocation) return Promise.resolve(NOT_STARTED)
  return new Promise((resolve) => {
    let child: ReturnType<typeof execFile> | undefined
    // An npm install on Windows runs through cmd.exe: killing only that wrapper would leave the
    // CLI itself renewing after the caller has moved on.
    const kill = (signal: NodeJS.Signals): void => {
      if (platform === 'win32' && child?.pid) {
        exec('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => {}) // already gone is fine
      } else child?.kill(signal)
    }
    const stop = setTimeout(() => kill('SIGTERM'), timeout)
    // execFile's callback waits for the pipes to close, which a grandchild can hold open past
    // the kill — without this the refresh button would spin forever.
    const giveUp = setTimeout(() => {
      kill('SIGKILL')
      resolve({ started: true, stdout: null })
    }, timeout + KILL_GRACE_MS)
    const settle = (run: CliRun): void => {
      clearTimeout(stop)
      clearTimeout(giveUp)
      resolve(run)
    }
    try {
      child = exec(
        invocation.executable,
        invocation.args,
        { ...invocation.options, env, cwd, encoding: 'utf-8' },
        (err, stdout) => {
          // An errno (ENOENT, EACCES) is a spawn that failed. An exit status is a number, and Node's
          // own ERR_* codes (too much output) come from a CLI that did run.
          if (typeof err?.code === 'string' && !err.code.startsWith('ERR_')) settle(NOT_STARTED)
          else settle({ started: true, stdout: err ? null : stdout })
        }
      )
      child.stdin?.on('error', () => {}) // the child may exit before its stdin is closed
      child.stdin?.end()
    } catch {
      settle(NOT_STARTED)
    }
  })
}

/** Run the CLI once so it renews `configDir`'s login. Never rejects. It runs IN that dir: Claude
 *  Code loads project settings and hooks from its cwd, and a shared temp dir is writable by others. */
export async function renewClaudeLogin(
  configDir: string,
  deps: RenewalDeps = defaultDeps
): Promise<RenewalOutcome> {
  try {
    const found = await deps.findBin('claude')
    if (!found) return 'no-cli'
    // A PATH with a relative entry (`.`) makes the lookup answer a RELATIVE path. The child runs in
    // the account dir, so left as it is the name would be looked up again from THERE — and a file
    // called `claude` inside the account dir would run instead of the one that was found.
    const bin = path.isAbsolute(found) ? found : path.resolve(found)
    const env = claudeRenewalEnv(process.env, configDir, await deps.shellPath())
    // On macOS a CLI before 2.1 keeps ONE Keychain entry for every config dir, so running it here
    // could rotate the system login. A version we cannot read is treated the same way.
    if (deps.platform === 'darwin') {
      const { started, stdout: version } = await runCli(deps, bin, ['--version'], env, configDir, VERSION_TIMEOUT_MS)
      if (!started) return 'no-cli'
      if (!version || !isSupportedClaudeVersion(version)) return 'unsupported-cli'
    }
    const run = await runCli(deps, bin, RENEWAL_ARGS, env, configDir, RENEWAL_TIMEOUT_MS)
    return run.started ? 'attempted' : 'no-cli'
  } catch {
    return 'no-cli' // no PATH to look on
  }
}
