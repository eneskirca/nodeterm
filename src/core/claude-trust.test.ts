import { execFileSync } from 'child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { testTmpDir } from './test-tmp'
import { checkClaudeTrust, claudeTrustKey, gitRootOf, grantClaudeTrust, mainRepoOfWorktree, trustedIn } from './claude-trust'

describe('claudeTrustKey (Claude: absolute, backslash -> / on Windows, nothing else)', () => {
  it('turns either slash into / on Windows and keeps the drive letter as given', () => {
    expect(claudeTrustKey(String.raw`C:\a\b`, 'win32')).toBe('C:/a/b')
    expect(claudeTrustKey('C:/a/b', 'win32')).toBe('C:/a/b')
    expect(claudeTrustKey('c:/a/b', 'win32')).toBe('c:/a/b')
  })
  it('is the plain absolute path on POSIX', () => {
    expect(claudeTrustKey('/a/b/../c', 'linux')).toBe('/a/c')
  })
})

describe('trustedIn (the parent walk stops at the git root)', () => {
  const t = { '/r': { hasTrustDialogAccepted: true }, '/r/repo': { hasTrustDialogAccepted: false } }
  it('a trusted parent counts outside a repository', () => {
    expect(trustedIn(t, '/r/plain/sub', null, 'linux')).toBe(true)
  })
  it('a trusted parent ABOVE the git root does not count (a worktree is its own root)', () => {
    expect(trustedIn(t, '/r/wt', '/r/wt', 'linux')).toBe(false)
    expect(trustedIn(t, '/r/wt/src', '/r/wt', 'linux')).toBe(false)
  })
  it('the git root itself, or a folder between it and the cwd, counts', () => {
    expect(trustedIn({ '/r/wt': { hasTrustDialogAccepted: true } }, '/r/wt/src', '/r/wt', 'linux')).toBe(true)
  })
  it('only a literal true counts, and hostile tables read as untrusted', () => {
    expect(trustedIn({ '/x': { hasTrustDialogAccepted: 'yes' } }, '/x', null, 'linux')).toBe(false)
    expect(trustedIn(null, '/x', null, 'linux')).toBe(false)
    expect(trustedIn({ constructor: { hasTrustDialogAccepted: true } }, '/x', null, 'linux')).toBe(false)
  })
  it('Windows: either slash spelling of the cwd finds the same key', () => {
    const w = { 'C:/r': { hasTrustDialogAccepted: true } }
    expect(trustedIn(w, String.raw`C:\r\a`, null, 'win32')).toBe(true)
    expect(trustedIn(w, 'C:/r/a', null, 'win32')).toBe(true)
  })
})

describe('check and grant against a real config file', () => {
  const setup = () => {
    const root = testTmpDir('nt-trust-')
    const repo = path.join(root, 'wt')
    mkdirSync(path.join(repo, 'src'), { recursive: true })
    writeFileSync(path.join(repo, '.git'), 'gitdir: elsewhere\n') // a worktree's .git FILE
    const config = path.join(root, 'cfg')
    mkdirSync(config)
    const env = { CLAUDE_CONFIG_DIR: config } as NodeJS.ProcessEnv
    return { root, repo, config, env, file: path.join(config, '.claude.json') }
  }

  it('finds the worktree root', () => {
    const { repo } = setup()
    expect(gitRootOf(path.join(repo, 'src'))).toBe(repo)
  })

  it('untrusted under a trusted parent, then trusted after the grant, every other field kept', () => {
    const { root, repo, env, file } = setup()
    writeFileSync(
      file,
      JSON.stringify({ numStartups: 3, projects: { [claudeTrustKey(root)]: { hasTrustDialogAccepted: true }, [claudeTrustKey(repo)]: { allowedTools: ['x'] } } }, null, 2)
    )
    const cwd = path.join(repo, 'src')
    expect(checkClaudeTrust(cwd, undefined, env)).toMatchObject({ state: 'untrusted', folder: claudeTrustKey(repo), configFile: file })
    expect(grantClaudeTrust(cwd, undefined, env)).toBe(true)
    const after = JSON.parse(readFileSync(file, 'utf8'))
    expect(after.numStartups).toBe(3)
    expect(after.projects[claudeTrustKey(repo)]).toEqual({ allowedTools: ['x'], hasTrustDialogAccepted: true })
    expect(checkClaudeTrust(cwd, undefined, env).state).toBe('trusted')
  })

  it('a malformed config is unknown, and is never rewritten', () => {
    const { repo, env, file } = setup()
    writeFileSync(file, '{ not json')
    expect(checkClaudeTrust(repo, undefined, env).state).toBe('unknown')
    expect(grantClaudeTrust(repo, undefined, env)).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })

  it('CLAUDE_CODE_SANDBOXED means trusted', () => {
    const { repo, env } = setup()
    expect(checkClaudeTrust(repo, undefined, { ...env, CLAUDE_CODE_SANDBOXED: '1' }).state).toBe('trusted')
  })
})

// MEASURED on Claude Code 2.1.358 with real `git worktree add` trees: a worktree of a repository
// Claude trusts starts without the question (a sibling worktree and one inside the repository
// alike), and a worktree of an untrusted repository asks about the MAIN repository.
describe('a linked worktree of a repository Claude trusts (2.1.358)', () => {
  /** Git's own layout, written by hand: `main/.git/worktrees/<name>/commondir` and the worktree's `.git` file. */
  const setup = () => {
    const root = testTmpDir('nt-trust-wt-')
    const main = path.join(root, 'main')
    const admin = path.join(main, '.git', 'worktrees', 'wt1')
    mkdirSync(admin, { recursive: true })
    writeFileSync(path.join(admin, 'commondir'), '../..\n')
    const wt = path.join(root, 'wt1')
    mkdirSync(path.join(wt, 'src'), { recursive: true })
    writeFileSync(path.join(wt, '.git'), `gitdir: ${admin}\n`)
    const config = path.join(root, 'cfg')
    mkdirSync(config)
    const file = path.join(config, '.claude.json')
    return { root, main, wt, file, env: { CLAUDE_CONFIG_DIR: config } as NodeJS.ProcessEnv }
  }
  const trust = (file: string, ...folders: string[]) =>
    writeFileSync(file, JSON.stringify({ projects: Object.fromEntries(folders.map((f) => [claudeTrustKey(f), { hasTrustDialogAccepted: true }])) }))

  it('finds the main repository through the .git file and commondir', () => {
    const { main, wt } = setup()
    expect(mainRepoOfWorktree(wt)).toBe(main)
    expect(mainRepoOfWorktree(main)).toBeNull() // an ordinary repository: `.git` is a directory
  })

  it('is trusted when the main repository is, from the worktree root and from below it', () => {
    const { main, wt, file, env } = setup()
    trust(file, main)
    expect(checkClaudeTrust(wt, undefined, env).state).toBe('trusted')
    expect(checkClaudeTrust(path.join(wt, 'src'), undefined, env).state).toBe('trusted')
  })

  it('is untrusted when only a folder ABOVE the main repository is trusted', () => {
    const { root, wt, file, env } = setup()
    trust(file, root)
    expect(checkClaudeTrust(wt, undefined, env)).toMatchObject({ state: 'untrusted', folder: claudeTrustKey(wt) })
  })

  it('a submodule (a .git file whose git dir has no commondir) is not taken for a worktree', () => {
    const { root, main, file, env } = setup()
    const sub = path.join(main, 'vendor', 'lib')
    mkdirSync(path.join(main, '.git', 'modules', 'lib'), { recursive: true })
    mkdirSync(sub, { recursive: true })
    writeFileSync(path.join(sub, '.git'), 'gitdir: ../../.git/modules/lib\n')
    trust(file, main)
    expect(mainRepoOfWorktree(sub)).toBeNull()
    expect(checkClaudeTrust(sub, undefined, env).state).toBe('untrusted')
    expect(root).toBeTruthy()
  })

  it('an oversized or pointerless .git file is not followed', () => {
    const { wt } = setup()
    writeFileSync(path.join(wt, '.git'), 'gitdir: ' + 'x'.repeat(5000))
    expect(mainRepoOfWorktree(wt)).toBeNull()
    writeFileSync(path.join(wt, '.git'), 'not a pointer\n')
    expect(mainRepoOfWorktree(wt)).toBeNull()
  })

  // Windows has no mkfifo. Opening a FIFO for reading blocks until a writer appears, and this
  // check runs on the main process: a pipe planted at `.git` must be refused, not waited on.
  it.skipIf(process.platform === 'win32')('a FIFO planted at .git is refused without hanging', () => {
    const { wt } = setup()
    rmSync(path.join(wt, '.git'))
    execFileSync('mkfifo', [path.join(wt, '.git')])
    expect(mainRepoOfWorktree(wt)).toBeNull()
  })
})
