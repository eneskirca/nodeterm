// CLAUDE CODE FOLDER TRUST, read and (only with the user's answer) written.
//
// Claude Code asks whether a folder is trusted before it does anything else in it, and runs no
// hooks until the question is answered. A node an agent opened there stood at that dialog, posting
// nothing, until someone looked at its pane. The canvas therefore checks before such an open and,
// when Claude would ask, asks the USER once in its own dialog (renderer) and writes their yes into
// Claude's config here — the same entry Claude writes when the question is answered in its pane.
//
// THE RULE IS CLAUDE'S, measured in its 2.1.331 / 2.1.332 binaries (`wh`, `Rh`, `cL`):
//   - The config file is `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`.
//   - A folder is trusted when `projects[<key>].hasTrustDialogAccepted === true` for the folder
//     itself or for a parent, walking up only as far as the folder's GIT ROOT (the nearest parent
//     holding `.git`, a directory or a worktree's file). Outside a repository the walk goes to the
//     filesystem root. So a git worktree is its OWN root: a trusted folder above it does not count.
//   - A key is the absolute path with `\` turned into `/` on Windows. Nothing else is normalized,
//     so the drive letter's case matters (`C:/x` and `c:/x` are different keys to Claude).
//   - Answering the question writes the key of the git root (else the folder itself).
//   - `CLAUDE_CODE_SANDBOXED` set means trusted.
//
// AND IT MOVES. Measured again on 2.1.358, one month later: a linked git worktree is no longer its
// own root for this question. A worktree of a repository Claude trusts starts without asking, and
// in a worktree of one it does not trust the question names the MAIN repository ("Trust this
// repository? <main> / Opened from <worktree>"). An entry for the worktree's own path still counts
// (so a grant written here still ends the question), and the rest held: a repository under a
// trusted plain folder still asks, a plain subfolder of a trusted folder does not.
// So this check answers `trusted` when EITHER rule says so. The error it can then make on an older
// Claude is the cheap one (no canvas question, the node stops at Claude's own, and the dialog watch
// reports it); the other direction asked the user about every new worktree of a repository Claude
// already trusted, in a dialog no waiver covers, and held the open until somebody answered.
//
// Reading never throws: an unreadable or malformed file is `unknown`, which the caller treats as
// "do not ask, do not refuse" (the dialog watch still catches a node that stops at the question).
// Writing goes through the shared settings transaction (lock, symlink kept, mode kept, a file
// changed while we staged is not overwritten).

import { closeSync, constants as fsConstants, existsSync, fstatSync, openSync, readFileSync } from 'fs'
import { homedir } from 'os'
import path from 'path'
import { claudeConfigDirFor } from './claude-config-dir'
import { updateSettingsFile } from './agents/hooks/settings-file'

export type ClaudeTrustState = 'trusted' | 'untrusted' | 'unknown'

export interface ClaudeTrustCheck {
  state: ClaudeTrustState
  /** The folder Claude would record a yes under (the git root, else the folder). */
  folder: string
  /** The config file that holds the answer. */
  configFile: string
}

/** Claude's key for a path: absolute, `\` → `/` on Windows, nothing else changed. */
export function claudeTrustKey(p: string, platform: NodeJS.Platform = process.platform): string {
  const abs = platform === 'win32' ? path.win32.resolve(p) : path.posix.resolve(p)
  return platform === 'win32' ? abs.replaceAll('\\', '/') : abs
}

/** The nearest folder at or above `dir` holding `.git` (a directory, or a worktree's file). */
export function gitRootOf(dir: string, exists: (p: string) => boolean = existsSync): string | null {
  let cur = path.resolve(dir)
  for (;;) {
    if (exists(path.join(cur, '.git'))) return cur
    const up = path.dirname(cur)
    if (up === cur) return null
    cur = up
  }
}

/** A git pointer file is one short line; anything larger is not one, and is not read. */
const GIT_POINTER_MAX_BYTES = 4096

/**
 * ONE descriptor serves the size check and the read: a stat on the path followed by a read on the
 * path can be handed two different files by a swap in between. O_NONBLOCK keeps a FIFO planted at
 * the name from hanging the open (this runs on the main process); fstat then judges what we hold.
 * A symlink at the name is followed, as it was before.
 */
function readGitPointer(file: string): string | null {
  let fd: number
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0))
  } catch {
    return null
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > GIT_POINTER_MAX_BYTES) return null
    return readFileSync(fd, 'utf8')
  } catch {
    return null
  } finally {
    try {
      closeSync(fd)
    } catch {
      /* already closed */
    }
  }
}

/**
 * The MAIN repository of a linked git worktree rooted at `gitRoot`, or null when it is not one (an
 * ordinary repository, a submodule, a bare repository, anything unreadable).
 *
 * Git's own layout: the worktree's `.git` is a FILE holding `gitdir: <main>/.git/worktrees/<name>`,
 * and that folder's `commondir` file names the main repository's git dir (`../..`). A submodule's
 * `.git` is a file too, but its git dir has no `commondir`, so it is not taken for a worktree.
 */
export function mainRepoOfWorktree(gitRoot: string): string | null {
  const pointer = readGitPointer(path.join(gitRoot, '.git'))
  const m = pointer === null ? null : /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(pointer)
  if (!m) return null
  const gitDir = path.resolve(gitRoot, m[1])
  const common = readGitPointer(path.join(gitDir, 'commondir'))
  if (common === null || common.trim() === '') return null
  const commonDir = path.resolve(gitDir, common.trim())
  return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null
}

/** Claude's global config file for an account (absent = the system login). */
export function claudeGlobalConfigFile(accountId?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (accountId) return path.join(claudeConfigDirFor(accountId), '.claude.json')
  const dir = env.CLAUDE_CONFIG_DIR
  return dir && path.isAbsolute(dir) ? path.join(dir, '.claude.json') : path.join(homedir(), '.claude.json')
}

/** Pure: is `cwd` trusted by this `projects` table? Mirrors Claude's walk (see the header). */
export function trustedIn(
  projects: unknown,
  cwd: string,
  gitRoot: string | null,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!projects || typeof projects !== 'object') return false
  const table = projects as Record<string, unknown>
  const p = platform === 'win32' ? path.win32 : path.posix
  const stop = gitRoot === null ? null : claudeTrustKey(gitRoot, platform)
  let cur = p.resolve(cwd)
  for (;;) {
    const key = claudeTrustKey(cur, platform)
    if (stop !== null && key !== stop && !key.startsWith(stop.endsWith('/') ? stop : `${stop}/`)) return false
    const entry = Object.hasOwn(table, key) ? table[key] : undefined
    if (entry && typeof entry === 'object' && (entry as { hasTrustDialogAccepted?: unknown }).hasTrustDialogAccepted === true)
      return true
    if (stop !== null && key === stop) return false
    const up = p.dirname(cur)
    if (up === cur) return false
    cur = up
  }
}

export function checkClaudeTrust(cwd: string, accountId?: string, env: NodeJS.ProcessEnv = process.env): ClaudeTrustCheck {
  const configFile = claudeGlobalConfigFile(accountId, env)
  const root = gitRootOf(cwd)
  const folder = claudeTrustKey(root ?? cwd)
  if (env.CLAUDE_CODE_SANDBOXED) return { state: 'trusted', folder, configFile }
  let raw: string
  try {
    raw = readFileSync(configFile, 'utf8')
  } catch (e) {
    // No config file yet: Claude has never run here, so it WILL ask.
    return { state: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'untrusted' : 'unknown', folder, configFile }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { state: 'unknown', folder, configFile }
  }
  const projects = parsed && typeof parsed === 'object' ? (parsed as { projects?: unknown }).projects : undefined
  if (trustedIn(projects, cwd, root)) return { state: 'trusted', folder, configFile }
  // A linked worktree of a repository Claude trusts (2.1.358, see the header): the main
  // repository's own entry counts, and only that entry, not a folder above it.
  const main = root === null ? null : mainRepoOfWorktree(root)
  const viaMain = main !== null && trustedIn(projects, main, main)
  return { state: viaMain ? 'trusted' : 'untrusted', folder, configFile }
}

/** The exact change a grant makes, for the user's dialog: one key under `projects`. */
export function claudeTrustDiff(check: Pick<ClaudeTrustCheck, 'folder' | 'configFile'>): string {
  return `${check.configFile}\n+ "projects": { ${JSON.stringify(check.folder)}: { "hasTrustDialogAccepted": true } }`
}

/**
 * Write the user's yes: `projects[<folder>].hasTrustDialogAccepted = true`, every other field of
 * that entry and of the file kept. Called only after the user answered the canvas dialog.
 */
export function grantClaudeTrust(cwd: string, accountId?: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const { folder, configFile } = checkClaudeTrust(cwd, accountId, env)
  return updateSettingsFile(configFile, (config) => {
    const projects =
      config.projects && typeof config.projects === 'object' && !Array.isArray(config.projects)
        ? (config.projects as Record<string, unknown>)
        : {}
    const entry =
      projects[folder] && typeof projects[folder] === 'object' && !Array.isArray(projects[folder])
        ? (projects[folder] as Record<string, unknown>)
        : {}
    return { ...config, projects: { ...projects, [folder]: { ...entry, hasTrustDialogAccepted: true } } }
  })
}
