import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { checkClaudeTrust, claudeTrustKey, gitRootOf, grantClaudeTrust, trustedIn } from './claude-trust'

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
    const root = mkdtempSync(path.join(tmpdir(), 'nt-trust-'))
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
