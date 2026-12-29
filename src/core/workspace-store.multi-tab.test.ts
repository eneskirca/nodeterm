// Several clients on one long-running store, end to end (issue #1468, the multi-tab follow-up).
//
// workspace-store.sender-scope.test.ts pins the keep rule one step at a time. These drive whole
// sequences through the real IPC handlers: the ones the field report describes (a stale tab, a tab
// that never loaded, a tab that loaded an empty index, a save queued behind another tab's), two tabs
// saving at once, the bounds of the per-client record, and the desktop's single window, where
// deleting the last project must still work.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { WorkspaceStore } from './workspace-store'
import { IPC } from '../shared/ipc'
import type { CanvasNodeState, Project, Workspace } from '../shared/types'

let fake: FakePlatform
let store: WorkspaceStore

const node = (id: string): CanvasNodeState => ({
  id, kind: 'terminal', position: { x: 0, y: 0 }, size: { width: 1, height: 1 },
  title: id, color: '#fff', group: null
})
const project = (id: string, nodes: string[] = [`term-${id}`]): Project => ({
  id, name: id, color: '#7aa2f7', viewport: { x: 0, y: 0, zoom: 1 }, nodes: nodes.map(node)
})
const ws = (projects: Project[]): Workspace =>
  ({ version: 2, activeProjectId: projects[0]?.id ?? '', projects })
const indexPath = () => path.join(fake.userDataDir, 'workspace.json')
const indexIds = async (): Promise<string[]> =>
  (JSON.parse(await fs.readFile(indexPath(), 'utf-8')).entries as Array<{ id: string }>).map((e) => e.id)
const dataFile = (id: string) => path.join(fake.userDataDir, 'inline-projects', `${id}.json`)
const exists = (f: string) => fs.stat(f).then(() => true, () => false)
const dataNodes = async (id: string): Promise<string[]> =>
  (JSON.parse(await fs.readFile(dataFile(id), 'utf-8')).nodes as Array<{ id: string }>).map((n) => n.id)
const backups = async () =>
  (await fs.readdir(fake.userDataDir)).filter((n) => n.startsWith('workspace.json.pre-empty-')).sort()

const TAB_A = 1
const TAB_B = 2
const TAB_C = 3
const load = (sender: number): Promise<Workspace> =>
  Promise.resolve(fake.handlers[IPC.workspaceLoad](sender) as Promise<Workspace>)
const save = (sender: number, w: Workspace): Promise<unknown> =>
  Promise.resolve(fake.handlers[IPC.workspaceSave](sender, w))

beforeEach(async () => {
  fake = fakePlatform()
  initPlatform(fake)
  store = new WorkspaceStore()
  store.registerIpc()
  // The long-running server: an index with two cwd-less canvases, already read by the store.
  await store.save(ws([project('p1'), project('p2')]))
  await store.load()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  resetPlatformForTests()
})

describe('a stale tab saving over a newer index', () => {
  it('cannot shrink it: projects other tabs added since its load survive every one of its saves', async () => {
    const a = await load(TAB_A)
    const b = await load(TAB_B)
    const repo = path.join(fake.userDataDir, 'repo-f')
    await fs.mkdir(repo, { recursive: true })
    const folder: Project = { ...project('f', ['term-f']), cwd: repo }
    await save(TAB_B, ws([...b.projects, project('p3', ['a', 'b', 'c']), folder]))
    const p3 = await fs.readFile(dataFile('p3'), 'utf-8')
    const f = await fs.readFile(path.join(repo, '.nodeterm', 'project.json'), 'utf-8')

    await save(TAB_A, a) // tab A's autosave, as it loaded: two projects
    await save(TAB_A, { ...a, projects: a.projects.map((p) => ({ ...p, name: `${p.name}!` })) }) // and an edit

    expect(await indexIds()).toEqual(['p1', 'p2', 'p3', 'f'])
    expect(await fs.readFile(dataFile('p3'), 'utf-8')).toBe(p3)
    expect(await fs.readFile(path.join(repo, '.nodeterm', 'project.json'), 'utf-8')).toBe(f)
    // What a reload hands out is whole again.
    expect((await load(TAB_C)).projects.map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'f'])
  })

  it('keeps the entry of a project it never held even while that project\'s file cannot be read', async () => {
    const a = await load(TAB_A)
    const b = await load(TAB_B)
    const repo = path.join(fake.userDataDir, 'repo-away')
    await fs.mkdir(repo, { recursive: true })
    await save(TAB_B, ws([...b.projects, { ...project('f', ['term-f']), cwd: repo }]))
    const file = path.join(repo, '.nodeterm', 'project.json')
    const raw = await fs.readFile(file, 'utf-8')
    await fs.rm(file) // an unmounted disk, a branch checkout: the folder's file is away for now
    await save(TAB_A, a)
    expect(await indexIds()).toEqual(['p1', 'p2', 'f'])
    expect(await exists(file)).toBe(false) // nothing was written in its place
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, raw) // it comes back
    const back = (await load(TAB_C)).projects.find((p) => p.id === 'f')
    expect(back?.unavailable).toBeFalsy()
    expect(back?.nodes.map((n) => n.id)).toEqual(['term-f'])
  })

  it('still deletes what it held, and only that', async () => {
    const a = await load(TAB_A)
    const b = await load(TAB_B)
    await save(TAB_B, ws([...b.projects, project('p3')]))
    await save(TAB_A, ws(a.projects.filter((p) => p.id !== 'p2'))) // tab A deletes p2, knows nothing of p3
    expect(await indexIds()).toEqual(['p1', 'p3'])
    expect(await exists(dataFile('p2'))).toBe(false)
    expect(await exists(dataFile('p3'))).toBe(true)
  })
})

describe('a tab that holds none of the projects', () => {
  it('creating a project from a tab that never loaded keeps every other project and its canvas', async () => {
    // The welcome screen of a tab whose boot load failed: "New project", then a save of that ONE
    // project. Not an emptying save, so the `.pre-empty` backup and the emptying sweep guard do
    // not apply: before the keep rule this dropped every other entry AND swept its data file.
    await save(TAB_C, ws([project('fresh')]))
    expect(await indexIds()).toEqual(['fresh', 'p1', 'p2'])
    expect(await dataNodes('p1')).toEqual(['term-p1'])
    expect(await dataNodes('p2')).toEqual(['term-p2'])
    expect(await backups()).toEqual([])
  })

  it('a tab that loaded an EMPTY index cannot drop what another tab writes back', async () => {
    // The cascade of the field report: the index sat empty for a while, a tab loaded inside that
    // window and was handed nothing, another tab's autosave then wrote the projects back.
    const a = await load(TAB_A)
    await save(TAB_A, ws([])) // the index is emptied (tab A held everything: this is honoured)
    expect(await indexIds()).toEqual([])
    const c = await load(TAB_C) // tab C loads inside the window
    expect(c.projects).toEqual([])
    await save(TAB_A, a) // tab A still holds both and writes them back
    expect(await indexIds()).toEqual(['p1', 'p2'])

    await save(TAB_C, ws([])) // tab C's autosave with its empty store…
    await save(TAB_C, ws([project('fresh')])) // …and its first project
    expect(await indexIds()).toEqual(['fresh', 'p1', 'p2'])
    expect(await dataNodes('p1')).toEqual(['term-p1'])
    expect(await dataNodes('p2')).toEqual(['term-p2'])
  })

  it('does not take the active project away from the tabs that have one', async () => {
    await save(TAB_C, ws([]))
    expect(JSON.parse(await fs.readFile(indexPath(), 'utf-8')).activeProjectId).toBe('p1')
  })

  it('a client that cannot save is never recorded as holding projects', async () => {
    // A relay peer or a hosted-team guest loads through the same handler. Its `workspace:save` is
    // refused before it reaches the store; were one ever to get through, it must speak for nothing.
    fake.isOwnerClient = (id: number) => id !== 7
    store.registerIpc()
    await load(7)
    await save(7, ws([]))
    expect(await indexIds()).toEqual(['p1', 'p2'])
    expect(await backups()).toEqual([])
  })
})

describe('a save that runs later than it was sent', () => {
  it('speaks for what its client held when it was SENT, even when the boot load answers first', async () => {
    // The sender-scope case of the same name lets the early save run before the load lands. Here
    // another tab's save holds the FIFO chain, so the early save runs only AFTER the load has
    // handed its client everything: read at run time, its `[]` would be "delete them all".
    const b = await load(TAB_B)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let held = false
    store.setContentAuthority({
      overlayLoad: async (w) => w,
      overlaySave: async (w) => {
        if (!held) { held = true; await gate }
        return w
      }
    })
    const slow = save(TAB_B, b) // another tab's ordinary save is in flight…
    const loading = load(TAB_A) // …the reloaded tab's boot load is in flight too…
    const early = save(TAB_A, ws([])) // …and its autosave fires with the still-empty store
    await loading
    release()
    await Promise.all([slow, early])
    expect(await indexIds()).toEqual(['p1', 'p2'])
    expect(await backups()).toEqual([])
  })
})

describe('two tabs saving at once', () => {
  it('each adding a project: both projects are kept, in either order and on every later save', async () => {
    const a = await load(TAB_A)
    const b = await load(TAB_B)
    const withA = ws([...a.projects, project('from-a')])
    const withB = ws([...b.projects, project('from-b')])
    await Promise.all([save(TAB_A, withA), save(TAB_B, withB)])
    expect((await indexIds()).sort()).toEqual(['from-a', 'from-b', 'p1', 'p2'])
    await Promise.all([save(TAB_B, withB), save(TAB_A, withA), save(TAB_B, withB)])
    expect((await indexIds()).sort()).toEqual(['from-a', 'from-b', 'p1', 'p2'])
    expect(await dataNodes('from-a')).toEqual(['term-from-a'])
    expect(await dataNodes('from-b')).toEqual(['term-from-b'])
  })

  it('one deleting while the other adds: the new project survives, whichever save lands last', async () => {
    for (const order of ['delete-first', 'add-first'] as const) {
      const a = await load(TAB_A)
      const b = await load(TAB_B)
      const deletes = (): Promise<unknown> => save(TAB_A, ws(a.projects.filter((p) => p.id !== 'p2')))
      const adds = (): Promise<unknown> => save(TAB_B, ws([...b.projects, project(`new-${order}`)]))
      await Promise.all(order === 'delete-first' ? [deletes(), adds()] : [adds(), deletes()])
      const ids = await indexIds()
      expect(ids).toContain('p1')
      expect(ids).toContain(`new-${order}`)
      expect(await dataNodes(`new-${order}`)).toEqual([`term-new-${order}`])
      // p2 is whatever the last writer that HELD it said. Restore it for the next round.
      await save(TAB_B, ws([...b.projects, project(`new-${order}`)]))
      expect(await indexIds()).toContain('p2')
    }
  })
})

describe('the per-client record', () => {
  it('is bounded, and a client that fell out of it can only keep', async () => {
    await load(TAB_A)
    for (let sender = 100; sender < 164; sender++) await load(sender) // 64 newer clients
    await save(TAB_A, ws([])) // tab A is no longer on record: its save speaks for nothing
    expect(await indexIds()).toEqual(['p1', 'p2'])
    expect(await backups()).toEqual([])
    // A client that is on record deletes as usual.
    const recent = await load(999)
    await save(999, ws(recent.projects.filter((p) => p.id !== 'p2')))
    expect(await indexIds()).toEqual(['p1'])
  })
})

describe('an index that cannot be re-read while a save needs it', () => {
  it('refuses the save and drops nothing; the next save goes through', async () => {
    const before = await fs.readFile(indexPath(), 'utf-8')
    const real = fs.readFile
    vi.spyOn(fs, 'readFile').mockImplementation(((file: unknown, ...rest: unknown[]) => {
      if (file === indexPath()) return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }))
      return (real as (...a: unknown[]) => Promise<unknown>)(file, ...rest)
    }) as typeof fs.readFile)
    await expect(save(TAB_C, ws([project('fresh')]))).rejects.toMatchObject({ code: 'E_SAVE_UNSPOKEN' })
    vi.mocked(fs.readFile).mockRestore()

    expect(await fs.readFile(indexPath(), 'utf-8')).toBe(before)
    expect(await exists(dataFile('p1'))).toBe(true)
    expect(await exists(dataFile('p2'))).toBe(true)
    expect(await exists(dataFile('fresh'))).toBe(false)
    await save(TAB_C, ws([project('fresh')])) // the chain is not poisoned by the refusal
    expect(await indexIds()).toEqual(['fresh', 'p1', 'p2'])
  })
})

describe('an index that changed on disk behind the store\'s back', () => {
  // A hand restore under a running server, a second process on the same data dir, a crash between
  // the corrupt-index sideline and the next write: the store still holds the index it last wrote,
  // and the file no longer matches. The re-read that finds the projects a save must keep then
  // answers fewer of them, or none, without failing. They are kept all the same, from the store's
  // own index. Before that, the save dropped them and the sweep deleted their data files.
  const expectAllKept = async (): Promise<void> => {
    expect(await indexIds()).toEqual(['fresh', 'p1', 'p2'])
    expect(await dataNodes('p1')).toEqual(['term-p1'])
    expect(await dataNodes('p2')).toEqual(['term-p2'])
    expect((await load(TAB_A)).projects.map((p) => [p.id, p.nodes.map((n) => n.id)])).toEqual([
      ['fresh', ['term-fresh']], ['p1', ['term-p1']], ['p2', ['term-p2']]
    ])
  }

  it('the index file is gone: a tab that loaded nothing and creates a project keeps the rest', async () => {
    await fs.rm(indexPath())
    expect((await load(TAB_C)).projects).toEqual([]) // a missing index reads as a first run
    await save(TAB_C, ws([project('fresh')]))
    await expectAllKept()
  })

  it('the index file does not parse: the projects the store indexed are kept', async () => {
    await fs.writeFile(indexPath(), '{"version":3,"entr')
    await save(TAB_C, ws([project('fresh')]))
    await expectAllKept()
  })

  it('the index file is an older copy without one of them: that one is kept too', async () => {
    const older = JSON.parse(await fs.readFile(indexPath(), 'utf-8')) as { entries: Array<{ id: string }> }
    older.entries = older.entries.filter((e) => e.id !== 'p2')
    await fs.writeFile(indexPath(), JSON.stringify(older))
    await save(TAB_C, ws([project('fresh')]))
    await expectAllKept()
  })

  it('a client that held them still deletes them', async () => {
    const a = await load(TAB_A)
    await fs.rm(indexPath())
    await save(TAB_A, ws(a.projects.filter((p) => p.id !== 'p2')))
    expect(await indexIds()).toEqual(['p1'])
    expect(await exists(dataFile('p2'))).toBe(false)
  })
})

describe('an in-process save that speaks only for what it carries (canvas control)', () => {
  // A canvas-control verb loads the whole workspace, edits nodes and saves the whole workspace. It
  // never adds or removes a project, so a project missing from its copy is one a tab created after
  // the verb loaded.
  it('keeps a project a tab created after the verb loaded, and its canvas', async () => {
    const verb = structuredClone(await store.load({ sideline: false }))
    const b = await load(TAB_B)
    await save(TAB_B, ws([...b.projects, project('p3', ['a', 'b'])]))
    const p3 = await fs.readFile(dataFile('p3'), 'utf-8')

    verb.projects[0].nodes.push(node('term-by-verb'))
    await store.save(verb, { keepOmitted: true })

    expect(await indexIds()).toEqual(['p1', 'p2', 'p3'])
    expect(await fs.readFile(dataFile('p3'), 'utf-8')).toBe(p3)
    expect(await dataNodes('p1')).toEqual(['term-p1', 'term-by-verb'])
    expect(await backups()).toEqual([])
  })

  it('is refused, dropping nothing, while the index cannot be re-read', async () => {
    const verb = structuredClone(await store.load({ sideline: false }))
    const b = await load(TAB_B)
    await save(TAB_B, ws([...b.projects, project('p3')]))
    const index = await fs.readFile(indexPath(), 'utf-8')
    await fs.rm(indexPath())
    await fs.mkdir(indexPath())
    await expect(store.save(verb, { keepOmitted: true })).rejects.toMatchObject({ code: 'E_SAVE_UNSPOKEN' })
    await fs.rmdir(indexPath())
    await fs.writeFile(indexPath(), index)
    expect(await exists(dataFile('p3'))).toBe(true)
    await store.save(verb, { keepOmitted: true })
    expect(await indexIds()).toEqual(['p1', 'p2', 'p3'])
  })

  it('a plain save still removes what it omits: the rule is asked for, never assumed', async () => {
    const all = structuredClone(await store.load({ sideline: false }))
    await store.save({ ...all, projects: all.projects.slice(0, 1) })
    expect(await indexIds()).toEqual(['p1'])
    expect(await exists(dataFile('p2'))).toBe(false)
  })
})

describe('the cost of a stale tab', () => {
  const keptLines = (): string[] =>
    vi.mocked(console.warn).mock.calls.map((c) => String(c[0])).filter((l) => l.includes('never loaded'))

  it('is logged once per change of what was kept, not on every save', async () => {
    const a = await load(TAB_A)
    const b = await load(TAB_B)
    await save(TAB_B, ws([...b.projects, project('p3')]))
    for (let i = 0; i < 4; i++) await save(TAB_A, a)
    expect(keptLines()).toHaveLength(1)
    expect(keptLines()[0]).toContain('p3')

    await save(TAB_B, ws([...b.projects, project('p3'), project('p4')]))
    for (let i = 0; i < 4; i++) await save(TAB_A, a)
    expect(keptLines()).toHaveLength(2)
    expect(keptLines()[1]).toContain('p4')

    // A reload hands the tab everything; falling behind again is a new event.
    const again = await load(TAB_A)
    await save(TAB_A, again)
    expect(keptLines()).toHaveLength(2)
    await save(TAB_B, ws([...again.projects, project('p5')]))
    await save(TAB_A, again)
    await save(TAB_A, again)
    expect(keptLines()).toHaveLength(3)
  })

  it('reads only the projects the tab does not hold', async () => {
    const a = await load(TAB_A)
    const b = await load(TAB_B)
    await save(TAB_B, ws([...b.projects, project('p3')]))
    const read = vi.spyOn(fs, 'readFile')
    await save(TAB_A, a)
    const files = read.mock.calls.map((c) => String(c[0]))
    read.mockRestore()
    expect(files).toContain(dataFile('p3'))
    expect(files).not.toContain(dataFile('p1'))
    expect(files).not.toContain(dataFile('p2'))
  })
})

describe('the copy an emptying save leaves behind', () => {
  // docs/SERVER.md "If the project list is ever emptied": stop the app, copy the newest
  // `workspace.json.pre-empty-<ts>` over `workspace.json`, start it again. The copy is the whole
  // previous index, and a cwd-less project's entry carries its canvas (the data file's cache), so
  // the procedure holds whatever happened to the workspace in between.
  const restoreNewestBackup = async (): Promise<Workspace> => {
    const newest = (await backups()).at(-1)!
    await fs.copyFile(path.join(fake.userDataDir, newest), indexPath())
    return new WorkspaceStore().load()
  }
  const canvases = (w: Workspace) => w.projects.map((p) => [p.id, p.unavailable === true, p.nodes.map((n) => n.id)])

  it('put back over the index by hand, brings every project and its canvas back', async () => {
    await load(TAB_A)
    await save(TAB_A, ws([]))
    expect(await indexIds()).toEqual([])
    expect(canvases(await restoreNewestBackup())).toEqual([['p1', false, ['term-p1']], ['p2', false, ['term-p2']]])
  })

  it('still does after the emptied workspace was used and cleaned up again', async () => {
    await load(TAB_A)
    await save(TAB_A, ws([]))
    await save(TAB_A, ws([project('p8'), project('p9')]))
    await save(TAB_A, ws([project('p8')])) // an ordinary delete: its sweep must stop at p9's file
    expect(await exists(dataFile('p9'))).toBe(false)
    await new WorkspaceStore().load() // and a restart on the new index
    expect(canvases(await restoreNewestBackup())).toEqual([['p1', false, ['term-p1']], ['p2', false, ['term-p2']]])
  })
})

describe('the desktop: one window, one client id across reloads', () => {
  const WINDOW = 1

  it('deletes project by project down to none, and starts again from an empty workspace', async () => {
    const first = await load(WINDOW)
    await save(WINDOW, ws(first.projects.filter((p) => p.id !== 'p1'))) // delete p1
    expect(await indexIds()).toEqual(['p2'])
    expect(await exists(dataFile('p1'))).toBe(false)
    expect(await backups()).toEqual([])

    const reloaded = await load(WINDOW) // Cmd+R: same webContents id
    expect(reloaded.projects.map((p) => p.id)).toEqual(['p2'])
    await save(WINDOW, ws([])) // delete the last project
    expect(await indexIds()).toEqual([])
    // The one index copy an emptying save leaves behind names the project it removed.
    const kept = await backups()
    expect(kept).toHaveLength(1)
    const backup = JSON.parse(await fs.readFile(path.join(fake.userDataDir, kept[0]), 'utf-8'))
    expect((backup.entries as Array<{ id: string }>).map((e) => e.id)).toEqual(['p2'])

    expect((await load(WINDOW)).projects).toEqual([]) // relaunch: the welcome screen
    await save(WINDOW, ws([project('next')]))
    expect(await indexIds()).toEqual(['next']) // nothing the user deleted comes back
    expect(await backups()).toEqual(kept)
  })

  it('a second emptying save never replaces an earlier backup', async () => {
    await load(WINDOW)
    await save(WINDOW, ws([]))
    const first = await backups()
    expect(first).toHaveLength(1)
    const firstRaw = await fs.readFile(path.join(fake.userDataDir, first[0]), 'utf-8')
    await new Promise((resolve) => setTimeout(resolve, 5)) // the backup is named by the millisecond
    await save(WINDOW, ws([project('later')]))
    await save(WINDOW, ws([]))
    const both = await backups()
    expect(both).toHaveLength(2)
    expect(await fs.readFile(path.join(fake.userDataDir, first[0]), 'utf-8')).toBe(firstRaw)
    // Deleting everything leaves the canvases themselves behind too: litter, never a lost copy.
    expect(await exists(dataFile('p1'))).toBe(true)
    expect(await exists(dataFile('later'))).toBe(true)
  })
})
