import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import {
  autosaveDelay,
  canSendWorkspaceSave,
  workspaceLoadRetryDelay,
  workspaceLoadRetryNotice,
  isWorkspaceLoadRetryNotice,
  WORKSPACE_LOAD_RETRY_TEXT,
  nextSaveDelivery,
  saveFailureMessage,
  saveRetryDelay,
  shouldFlushOnQuit,
  SAVE_DEBOUNCE_MS,
  SAVE_RETRY_ATTEMPTS,
  type SaveDelivery
} from './savePersistence'
import { decideExternalChange } from './externalChange'
import type { CanvasNodeState, Project } from '@shared/types'

const node = (id: string): CanvasNodeState =>
  ({ id, kind: 'terminal', position: { x: 0, y: 0 }, data: {} }) as unknown as CanvasNodeState

const project = (nodes: CanvasNodeState[]): Project =>
  ({ id: 'p1', name: 'p', color: '#fff', nodes }) as unknown as Project

describe('autosaveDelay — the one rule the debounce effect asks', () => {
  it('does not arm with nothing to save', () => {
    expect(autosaveDelay(false, false, undefined)).toBeNull()
  })

  it('does not arm while a conflict bar owes the user a decision', () => {
    // Unchanged from before the fix: firing here would silently "keep mine".
    expect(autosaveDelay(true, true, undefined)).toBeNull()
  })

  it('arms at the ordinary debounce when nothing has failed', () => {
    expect(autosaveDelay(true, false, undefined)).toBe(SAVE_DEBOUNCE_MS)
  })

  it('RE-ARMS after a refused save, at the backoff delay', () => {
    // The regression this whole module exists for. Before the fix a refusal left `dirty` true with
    // no dep change anywhere, so the timer was never scheduled again and the canvas stopped being
    // written for the life of the tab, silently.
    const first = nextSaveDelivery(undefined, 1)
    expect(first).toEqual({ kind: 'retrying', attempts: 1, at: 1 })
    expect(autosaveDelay(true, false, first)).toBe(saveRetryDelay(1))
    expect(autosaveDelay(true, false, first)).toBeGreaterThan(0)
  })

  it('stops arming once the bounded schedule is spent', () => {
    // Bounded on purpose: a whole-canvas last-writer-wins write must not be retried forever at a
    // destination we already know refuses it. The strip's Retry button is the way back.
    let d: SaveDelivery | undefined
    for (let i = 0; i < SAVE_RETRY_ATTEMPTS; i++) d = nextSaveDelivery(d, i)
    expect(d).toMatchObject({ kind: 'retrying', attempts: SAVE_RETRY_ATTEMPTS })
    const spent = nextSaveDelivery(d, 99)
    expect(spent).toEqual({ kind: 'failed', attempts: SAVE_RETRY_ATTEMPTS + 1, at: 99 })
    expect(autosaveDelay(true, false, spent)).toBeNull()
  })

  it('a cleared delivery (the Retry button) brings the ordinary debounce back', () => {
    expect(autosaveDelay(true, false, undefined)).toBe(SAVE_DEBOUNCE_MS)
  })
})

describe('the failure is stated, not swallowed', () => {
  it('says nothing while there is nothing to report', () => {
    expect(saveFailureMessage(undefined)).toBeNull()
  })

  it('names the consequence and what still holds, in both states', () => {
    const retrying = saveFailureMessage({ kind: 'retrying', attempts: 1, at: 0 })!
    expect(retrying).toContain('not being saved')
    expect(retrying).toContain('Retrying')
    // A card is not its tmux session, and telling the user their terminals died would be a lie.
    expect(retrying).toContain('terminals keep running')
    const failed = saveFailureMessage({ kind: 'failed', attempts: 6, at: 0 })!
    expect(failed).toContain('nothing will retry')
    expect(failed).not.toContain('Retrying.')
  })
})

describe('the trigger: an external change that REMOVES a node freezes the save', () => {
  // This is the 2026-09-02 shape reduced to its two seams. The server published a project whose
  // node list had shrunk (a reap, a git pull, another machine); the renderer was mid-edit.
  const before = project([node('a'), node('b')])
  const after = project([node('a')])

  it('classifies a removal as a conflict while dirty', () => {
    const decision = decideExternalChange({
      dirty: true,
      base: before,
      incoming: after,
      liveNodeIds: ['a', 'b']
    })
    expect(decision.kind).toBe('conflict')
  })

  it('and a conflict is what stops the autosave arming', () => {
    // The two halves joined: conflict ⇒ no timer ⇒ nothing is written until the user answers the
    // bar. Correct as a policy; catastrophic as a SILENT one, which is why the bar now says so.
    expect(autosaveDelay(true, true, undefined)).toBeNull()
  })
})

describe('the call site still honours the rule', () => {
  // Canvas is a monolith with no render harness (see canvas-wiring.test.tsx), so the wiring is
  // pinned by reading it. A source read is weak in general and the only thing standing between a
  // one-character deletion and a silently reintroduced two-and-a-half-hour data freeze here.
  // Normalized: the assertions below slice on '\n' literals and a Windows checkout hands us
  // '\r\n' (issue #578 — line-endings.guard.test.ts enforces this).
  const SRC = fs
    .readFileSync(path.join(__dirname, '..', 'canvas', 'Canvas.tsx'), 'utf8')
    .replace(/\r\n/g, '\n')

  it('drives the debounce through autosaveDelay, not an inline condition', () => {
    expect(SRC).toContain('const delay = autosaveDelay(dirty, !!conflict, saveDelivery)')
    expect(SRC).not.toContain('if (!dirty || conflict) return')
  })

  it('keeps saveDelivery in the effect deps, or a refusal never re-arms', () => {
    expect(SRC).toContain('}, [dirty, conflict, persist, resaveTick, saveDelivery])')
  })

  it('catches the save rejection instead of letting `void` eat it', () => {
    expect(SRC).toContain('setSaveDelivery((prev) => nextSaveDelivery(prev, Date.now()))')
    expect(SRC).toContain('[canvas] workspace save failed')
  })

  it('clears the delivery only on a save that actually landed', () => {
    // `setSaveDelivery(undefined)` must sit AFTER the await's catch, never before it: clearing it
    // first would hide the very failure the strip exists to show.
    const catchAt = SRC.indexOf('[canvas] workspace save failed')
    const clearAt = SRC.indexOf('setSaveDelivery(undefined)\n    if (canClearDirty')
    expect(catchAt).toBeGreaterThan(0)
    expect(clearAt).toBeGreaterThan(catchAt)
  })

  it('renders the strip', () => {
    expect(SRC).toContain('<SaveFailureBar')
  })

  it('leaves no bare `void api.workspace.save(` anywhere', () => {
    // That spelling IS the bug: it discards the rejection AND the exception. Every save must
    // either be awaited by a caller that reports, or carry its own .catch.
    expect(SRC).not.toContain('void api.workspace.save(')
  })
})

describe('shouldFlushOnQuit', () => {
  it('writes only dirty edits, and never over an open conflict bar', () => {
    expect(shouldFlushOnQuit(true, false)).toBe(true)
    expect(shouldFlushOnQuit(false, false)).toBe(false)
    expect(shouldFlushOnQuit(true, true)).toBe(false)
    expect(shouldFlushOnQuit(false, true)).toBe(false)
  })
})

describe('canSendWorkspaceSave (issue #1468 follow-up)', () => {
  it('refuses every whole-workspace save until the boot load has hydrated the store', () => {
    expect(canSendWorkspaceSave(false)).toBe(false)
    expect(canSendWorkspaceSave(true)).toBe(true)
  })
})

describe('workspaceLoadRetryDelay', () => {
  it('backs off 1 s doubling to a 10 s cap and never gives up', () => {
    expect([1, 2, 3, 4, 5, 6, 50].map(workspaceLoadRetryDelay)).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000, 10_000])
  })
})

describe('workspaceLoadRetryNotice', () => {
  const EACCES = "EACCES: permission denied, open '/srv/data/workspace.json'"

  it('says what is happening, that nothing is saved meanwhile, and WHY the load failed', () => {
    const text = workspaceLoadRetryNotice(new Error(EACCES))
    expect(text.startsWith(WORKSPACE_LOAD_RETRY_TEXT)).toBe(true)
    expect(text).toContain('Nothing you do in this window is saved until they load')
    // A failure that never heals (a file this user may not read) is only fixable with the reason
    // and the path in view: "retrying…" alone reads the same on the first second and the third day.
    expect(text).toContain(EACCES)
  })

  it('shows the core\'s reason without the wrapping either transport adds', () => {
    const desktop = workspaceLoadRetryNotice(new Error(`Error invoking remote method 'workspace:load': Error: ${EACCES}`))
    const server = workspaceLoadRetryNotice(new Error(`Error: ${EACCES}`))
    expect(desktop).toBe(server)
    expect(desktop).not.toContain('remote method')
    expect(desktop.endsWith(`(${EACCES})`)).toBe(true)
  })

  it('a rejection that carries no reason shows none', () => {
    for (const err of [undefined, null, '', new Error(''), {}]) {
      expect(workspaceLoadRetryNotice(err)).not.toMatch(/[()]/)
      expect(workspaceLoadRetryNotice(err).startsWith(WORKSPACE_LOAD_RETRY_TEXT)).toBe(true)
    }
    expect(workspaceLoadRetryNotice('disk is on fire')).toContain('(disk is on fire)')
  })

  it('keeps the reason to one bounded line', () => {
    const text = workspaceLoadRetryNotice(new Error(`first line\n  second\tline ${'x'.repeat(2000)}`))
    expect(text).not.toMatch(/[\n\t]/)
    expect(text).toContain('(first line second line xxx')
    expect(text.length).toBeLessThan(420)
    expect(text.endsWith('…)')).toBe(true)
  })

  it('is recognised whatever its reason, so the load that finally answers clears it and nothing else', () => {
    expect(isWorkspaceLoadRetryNotice(workspaceLoadRetryNotice(new Error(EACCES)))).toBe(true)
    expect(isWorkspaceLoadRetryNotice(workspaceLoadRetryNotice(undefined))).toBe(true)
    expect(isWorkspaceLoadRetryNotice('Saved')).toBe(false)
    expect(isWorkspaceLoadRetryNotice(undefined)).toBe(false)
  })
})

describe('no whole-workspace save leaves the renderer before the boot load hydrated (issue #1468)', () => {
  // Same reason as the call-site block above: Canvas has no render harness, so its wiring is pinned
  // by reading it. The core refuses to drop what a client never held, which is the authority; these
  // keep the renderer from asking, and, the other way round, keep the gate from staying shut: a
  // gate that never opens refuses every save without a strip or a log line.
  const SRC = fs
    .readFileSync(path.join(__dirname, '..', 'canvas', 'Canvas.tsx'), 'utf8')
    .replace(/\r\n/g, '\n')
  const GATE = 'canSendWorkspaceSave(hydratedRef.current)'
  const SAVE = 'api.workspace.save('
  /** The source between the previous save call (or the top) and each save call. */
  const leadIns = (): string[] => {
    const parts = SRC.split(SAVE)
    return parts.slice(0, -1)
  }

  it('Canvas has exactly three save call sites: the boot save, writeDisk and the launch barrier', () => {
    expect(leadIns()).toHaveLength(3)
  })

  it('every renderer save outside the boot path is gated on the hydrated ref', () => {
    const [, writeDisk, launch] = leadIns()
    // The gate is the last thing before the call: nothing between them can skip it.
    expect(writeDisk.slice(-200)).toContain(`if (!${GATE}) return false\n    try {\n      await `)
    expect(launch.slice(-160)).toContain(`if (!${GATE}) throw new Error('the workspace has not loaded yet')\n        await `)
  })

  it('the boot save runs only after the hydrate, and never when the load returned no projects', () => {
    const [boot] = leadIns()
    const hydrate = boot.lastIndexOf('useProjects.getState().hydrate({ ...ws, projects })')
    const skip = boot.lastIndexOf('if (!ws.projects.length) return\n')
    expect(hydrate).toBeGreaterThan(-1)
    expect(skip).toBeGreaterThan(hydrate)
    // Nothing but the comment-free tail separates the skip from the save.
    expect(boot.slice(skip).trim()).toBe('if (!ws.projects.length) return')
  })

  it('the gate opens the moment the store is hydrated, and an edit refused before that is re-armed', () => {
    expect(SRC).toContain(
      'useProjects.getState().hydrate({ ...ws, projects })\n        hydratedRef.current = true\n'
    )
    expect(SRC).toContain('if (dirtyRef.current) setResaveTick((v) => v + 1)')
    // Opened in exactly one place, and never closed again.
    expect(SRC.split('hydratedRef.current = ').length - 1).toBe(1)
  })

  it('a rejected boot load says so and asks again instead of leaving an empty store behind', () => {
    expect(SRC).toContain("setNotice({ kind: 'error', text: workspaceLoadRetryNotice(err), sticky: true })")
    // Cleared by the load that answers, whatever reason the notice carried.
    expect(SRC).toContain('setNotice((n) => (isWorkspaceLoadRetryNotice(n?.text) ? null : n))')
    expect(SRC).toContain('loadRetry = setTimeout(() => loadWorkspace(attempts + 1), workspaceLoadRetryDelay(attempts + 1))')
    expect(SRC).toContain('if (loadRetry) clearTimeout(loadRetry)')
  })

  it('only the boot asks this machine\'s core for the workspace', () => {
    // The core records what a `workspace:load` answered as what that client now HOLDS, and its
    // saves may drop exactly those. A second local load whose answer is not hydrated would hand
    // the tab the right to delete projects it never rendered. The one other call in Canvas goes
    // to a relay session's core (another machine's), where this client can never save.
    expect(SRC.split('api.workspace.load()').length - 1).toBe(2)
    expect(SRC).toContain('const loadWorkspace = (attempts: number): void => {\n      api.workspace.load().then((ws) => {')
    expect(SRC).toContain('async () => (await api.workspace.load()).projects.map(sanitizeRelayProject)')
    expect(SRC).toContain('const api = bound?.id === tab.sessionId ? bound.api : null')
  })

  it('no other renderer module sends a whole-workspace save', () => {
    const root = path.join(__dirname, '..')
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8')
          // A call, not a mention in a comment: `.workspace.save(` followed by an argument.
          const calls = text.split('\n').filter((line) => /\.workspace\.save\(/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line))
          if (calls.length) offenders.push(path.relative(root, full).split(path.sep).join('/'))
        }
      }
    }
    walk(root)
    expect(offenders).toEqual(['canvas/Canvas.tsx'])
  })
})
