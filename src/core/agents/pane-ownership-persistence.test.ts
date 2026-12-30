import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, createHmac } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fakePlatform } from '../platform-fake'
import { initPlatform, resetPlatformForTests } from '../platform'
import { nodeAuthToken } from './node-auth-token'
import {
  SESSION_HOST_OWNER_BINDING,
  claimPaneOwnerRecord,
  forgetPersistedPaneOwner,
  localTmuxOwnerBinding,
  paneOwnerProject,
  paneOwnershipSettled,
  parseTmuxGeneration,
  persistPaneOwner,
  recordFreshSpawnOwner,
  resetPaneOwnershipForTests,
  restorePaneOwner,
  sshOwnerBinding
} from './pane-ownership'

const SECRET = Buffer.alloc(32, 7)
const OTHER_INSTALLATION = Buffer.alloc(32, 8)
const TMUX = localTmuxOwnerBinding('101|$1|1700000000')
const TMUX_REPLACED = localTmuxOwnerBinding('101|$2|1700000000')
const SSH = sshOwnerBinding({ host: 'build.example', user: 'dev', port: 22 })
let dir = ''

const recordDir = (): string => path.join(dir, 'pane-owners')
const recordFiles = (): string[] => (fs.existsSync(recordDir()) ? fs.readdirSync(recordDir()) : [])
const onlyRecord = (): string => path.join(recordDir(), recordFiles()[0])
const readRecord = (): Record<string, unknown> => JSON.parse(fs.readFileSync(onlyRecord(), 'utf8'))
/** A restart: the in-memory ledger is gone, the files are not. */
const restart = (): void => resetPaneOwnershipForTests()

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodeterm-pane-owner-'))
  resetPlatformForTests()
  initPlatform(fakePlatform({ userDataDir: dir }))
  resetPaneOwnershipForTests()
})

afterEach(async () => {
  await paneOwnershipSettled()
  resetPaneOwnershipForTests()
  resetPlatformForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('restart-stable pane ownership: the signed record', () => {
  it('restores a signed owner after the in-memory ledger is cleared', async () => {
    expect(await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(true)
    restart()
    expect(paneOwnerProject('node-1')).toBeUndefined()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(true)
    expect(paneOwnerProject('node-1')).toBe('project-1')
  })

  it('refuses another project', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    restart()
    expect(await restorePaneOwner('node-1', 'project-2', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('refuses a record copied from another installation', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, OTHER_INSTALLATION)
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('refuses a session of the same name that is not the recorded generation', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX_REPLACED, SECRET)).toBe(false)
    // A generation that could not be read is no generation.
    expect(await restorePaneOwner('node-1', 'project-1', undefined, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('refuses a tampered record: an edited project, an edited binding, an edited node', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    const original = readRecord()
    const cases: Array<[Record<string, unknown>, [string, string, string]]> = [
      [{ projectId: 'project-2' }, ['node-1', 'project-2', TMUX]],
      [{ binding: TMUX_REPLACED }, ['node-1', 'project-1', TMUX_REPLACED]],
      [{ nodeId: 'node-2' }, ['node-2', 'project-1', TMUX]]
    ]
    for (const [edit, [node, project, binding]] of cases) {
      fs.writeFileSync(onlyRecord(), JSON.stringify({ ...original, ...edit }))
      restart()
      expect(await restorePaneOwner(node, project, binding, SECRET), JSON.stringify(edit)).toBe(false)
      expect(paneOwnerProject(node)).toBeUndefined()
    }
    // Control: the untouched record still restores, so the refusals above are the edits'.
    fs.writeFileSync(onlyRecord(), JSON.stringify(original))
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(true)
  })

  it('refuses a valid record that was moved to another node\'s file', async () => {
    // The file name is derived from the node id, so the record is what must say whose it is.
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    const other = `${createHash('sha256').update('node-2').digest('hex')}.json`
    fs.copyFileSync(onlyRecord(), path.join(recordDir(), other))
    restart()
    expect(await restorePaneOwner('node-2', 'project-1', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-2')).toBeUndefined()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(true)
  })

  it('is signed with a key derived for this purpose, not with the node-auth secret itself', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    const original = readRecord()
    const message = `nt-pane-owner-v2|node-1|project-1|${TMUX}`
    // What a signature under the ROOT secret would be: refused.
    const underRoot = createHmac('sha256', SECRET).update(message).digest('base64url')
    expect(underRoot).not.toBe(original.mac)
    fs.writeFileSync(onlyRecord(), JSON.stringify({ ...original, mac: underRoot }))
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(false)
    // The capability a pane legitimately holds for this node is not a signature here either.
    const token = nodeAuthToken(SECRET, 'node-1')
    fs.writeFileSync(onlyRecord(), JSON.stringify({ ...original, mac: token.split('.')[1] }))
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('refuses junk, an oversized file and an older record version', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    const original = readRecord()
    for (const body of ['', 'not json', 'null', '[]', JSON.stringify({ ...original, version: 1 })]) {
      fs.writeFileSync(onlyRecord(), body)
      restart()
      expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET), body).toBe(false)
    }
    fs.writeFileSync(onlyRecord(), JSON.stringify({ ...original, pad: 'x'.repeat(5000) }))
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('fails closed on unsafe ids or a missing secret', async () => {
    expect(await persistPaneOwner('../node', 'project-1', TMUX, SECRET)).toBe(false)
    expect(await persistPaneOwner('node-1', '../project', TMUX, SECRET)).toBe(false)
    expect(await persistPaneOwner('node-1', 'project-1', TMUX, null)).toBe(false)
    expect(recordFiles()).toEqual([])
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, null)).toBe(false)
    expect(await restorePaneOwner('../node', 'project-1', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('never replaces an owner this run already proved', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    restart()
    recordFreshSpawnOwner('node-1', 'project-2')
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBe('project-2')
  })
})

describe('restart-stable pane ownership: the binding per backend', () => {
  it('a backend with no generation restores on its own binding', async () => {
    await persistPaneOwner('node-ssh', 'project-1', SSH, SECRET)
    await persistPaneOwner('node-host', 'project-1', SESSION_HOST_OWNER_BINDING, SECRET)
    restart()
    expect(await restorePaneOwner('node-ssh', 'project-1', SSH, SECRET)).toBe(true)
    expect(await restorePaneOwner('node-host', 'project-1', SESSION_HOST_OWNER_BINDING, SECRET)).toBe(true)
    expect(paneOwnerProject('node-ssh')).toBe('project-1')
    expect(paneOwnerProject('node-host')).toBe('project-1')
  })

  it('an SSH record does not vouch for another endpoint', async () => {
    await persistPaneOwner('node-1', 'project-1', SSH, SECRET)
    restart()
    for (const other of [
      { host: 'other.example', user: 'dev', port: 22 },
      { host: 'build.example', user: 'root', port: 22 },
      { host: 'build.example', user: 'dev', port: 2222 }
    ])
      expect(await restorePaneOwner('node-1', 'project-1', sshOwnerBinding(other), SECRET)).toBe(false)
    // An omitted port is 22 and an omitted user is the empty user: the same endpoint spelled short.
    expect(sshOwnerBinding({ host: 'build.example', user: 'dev' })).toBe(SSH)
    expect(await restorePaneOwner('node-1', 'project-1', SSH, SECRET)).toBe(true)
  })

  it('a record without a generation never vouches for a backend that has one', async () => {
    // The node id is the same on every backend (`nt-<id>`), so the binding is what keeps a record
    // written for a remote or session-host pane from proving a local tmux session of that name.
    for (const weak of [SSH, SESSION_HOST_OWNER_BINDING]) {
      await persistPaneOwner('node-1', 'project-1', weak, SECRET)
      restart()
      expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET), weak).toBe(false)
      expect(paneOwnerProject('node-1')).toBeUndefined()
    }
    // And the other way round.
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', SSH, SECRET)).toBe(false)
    expect(await restorePaneOwner('node-1', 'project-1', SESSION_HOST_OWNER_BINDING, SECRET)).toBe(false)
  })

  it('reads a tmux generation strictly', () => {
    expect(parseTmuxGeneration('4242|$7|1700000000\n')).toBe('4242|$7|1700000000')
    expect(parseTmuxGeneration('4242|$7|1700000000')).toBe('4242|$7|1700000000')
    // What tmux prints for an exact target that is gone: the server answers, the session fields
    // are empty. Measured on tmux 3.4.
    expect(parseTmuxGeneration('4242||\n')).toBeUndefined()
    expect(parseTmuxGeneration('')).toBeUndefined()
    expect(parseTmuxGeneration('4242|$7|1700000000|%1|99\n')).toBeUndefined()
    expect(parseTmuxGeneration('4242|$7|1700000000\n4243|$8|1700000001\n')).toBeUndefined()
    expect(parseTmuxGeneration('4242|7|1700000000\n')).toBeUndefined()
  })
})

describe('restart-stable pane ownership: the file and its lifetime', () => {
  it('is one private file per node under userData, with no temp left behind', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    await persistPaneOwner('node-1', 'project-1', TMUX_REPLACED, SECRET)
    await persistPaneOwner('node-2', 'project-1', SSH, SECRET)
    expect(recordFiles()).toHaveLength(2)
    for (const file of recordFiles()) expect(file).toMatch(/^[0-9a-f]{64}\.json$/)
    if (process.platform !== 'win32') {
      expect(fs.statSync(recordDir()).mode & 0o777).toBe(0o700)
      for (const file of recordFiles())
        expect(fs.statSync(path.join(recordDir(), file)).mode & 0o777).toBe(0o600)
    }
  })

  it('forgets the record when the pane is deleted or recycled, and leaves the live owner alone', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    recordFreshSpawnOwner('node-1', 'project-1')
    await forgetPersistedPaneOwner('node-1')
    expect(recordFiles()).toEqual([])
    // Only the file: the caller decides about the in-memory owner (a node that merely left a
    // canvas may still be a running pane this run).
    expect(paneOwnerProject('node-1')).toBe('project-1')
    restart()
    expect(await restorePaneOwner('node-1', 'project-1', TMUX, SECRET)).toBe(false)
  })

  it('a fresh spawn that cannot be bound removes the record an older session left', async () => {
    await persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    // A plain shell, or a generation that could not be read: no binding.
    expect(await persistPaneOwner('node-1', 'project-1', undefined, SECRET)).toBe(false)
    expect(recordFiles()).toEqual([])
  })

  it('a write deferred behind a delete does not bring the record back', async () => {
    const claim = claimPaneOwnerRecord('node-1')
    const forgotten = forgetPersistedPaneOwner('node-1')
    // The spawn's write was waiting for its session's first output and lands after the delete.
    expect(await persistPaneOwner('node-1', 'project-1', TMUX, SECRET, claim)).toBe(false)
    await forgotten
    expect(recordFiles()).toEqual([])
  })

  it("a first spawn's late write does not overwrite the record of the spawn that replaced it", async () => {
    const first = claimPaneOwnerRecord('node-1')
    const second = claimPaneOwnerRecord('node-1')
    expect(await persistPaneOwner('node-1', 'project-2', TMUX_REPLACED, SECRET, second)).toBe(true)
    expect(await persistPaneOwner('node-1', 'project-1', TMUX, SECRET, first)).toBe(false)
    expect(readRecord()).toMatchObject({ projectId: 'project-2', binding: TMUX_REPLACED })
  })

  it('a delete asked while a write is still in flight wins', async () => {
    // No claim here: this is the ordering alone. The write is several file operations, the delete
    // is one; unordered, the delete finishes first and the write then brings the record back.
    const writing = persistPaneOwner('node-1', 'project-1', TMUX, SECRET)
    const deleting = forgetPersistedPaneOwner('node-1')
    await Promise.all([writing, deleting])
    expect(recordFiles()).toEqual([])
  })

  it('keeps concurrent writes for one node in the order they were asked', async () => {
    const writes = [
      persistPaneOwner('node-1', 'project-1', TMUX, SECRET),
      persistPaneOwner('node-1', 'project-2', TMUX_REPLACED, SECRET),
      persistPaneOwner('node-1', 'project-3', SSH, SECRET)
    ]
    expect(await Promise.all(writes)).toEqual([true, true, true])
    expect(readRecord()).toMatchObject({ projectId: 'project-3', binding: SSH })
    expect(recordFiles()).toHaveLength(1)
  })
})
