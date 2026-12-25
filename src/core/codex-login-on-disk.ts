import { promises as fs } from 'fs'
import path from 'path'
import { readCodexAuthEmail } from './codex-accounts-core'
import { readRegularFileNoFollow } from './read-regular-file'

/**
 * The login a Codex home holds NOW, from its files alone. An app-server cannot say: it keeps the
 * login it started with in memory, answers `account/read` from there, and outlives nodeterm, so
 * after a `codex login` as someone else it names the previous account, even across our restarts.
 *
 * `{ email }` names the login; `{ email: null }` is a definite "no email here" (signed out, or an
 * API key). `null` = the files cannot tell: a credential without a readable email, a link or an
 * unreadable file, or a login kept outside the file (`cli_auth_credentials_store`). The caller then
 * asks the app-server, whose answer may be old but is the only one there is.
 */
export async function readCodexLoginOnDisk(home: string): Promise<{ email: string | null } | null> {
  const file = path.join(home, 'auth.json')
  const text = await readRegularFileNoFollow(file)
  if (text !== null) {
    const email = readCodexAuthEmail(text)
    return email || isApiKeyLogin(text) ? { email } : null
  }
  if (!(await isMissing(file))) return null
  return (await credentialsLiveInTheFile(home)) ? { email: null } : null
}

function isApiKeyLogin(authJson: string): boolean {
  try {
    const auth = JSON.parse(authJson) as { OPENAI_API_KEY?: unknown; tokens?: unknown } | null
    return typeof auth?.OPENAI_API_KEY === 'string' && !!auth.OPENAI_API_KEY && !auth.tokens
  } catch {
    return false
  }
}

const isMissing = (file: string): Promise<boolean> =>
  fs.lstat(file).then(
    () => false,
    (e: NodeJS.ErrnoException) => e.code === 'ENOENT'
  )

/** The file is the CLI's default store. Any other setting keeps the login where we do not look. */
async function credentialsLiveInTheFile(home: string): Promise<boolean> {
  try {
    const config = await fs.readFile(path.join(home, 'config.toml'), 'utf8')
    const store = /^\s*cli_auth_credentials_store\s*=\s*["'](\w+)["']/m.exec(config)?.[1]
    return !store || store === 'file'
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT'
  }
}
