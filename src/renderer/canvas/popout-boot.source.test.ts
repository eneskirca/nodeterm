import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * STRUCTURAL pins for what a pop-out window must NOT do with the one-project slice it boots from
 * (docs/popout-windows.md). Its projects store holds ONE project, and three things on the boot and
 * badge paths read that store as if it were the whole workspace. Canvas has no unit seam for them.
 */
const src = readFileSync(new URL('./Canvas.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** Line comments say what a block must NOT do, so a pin has to judge the code. */
const code = (body: string): string =>
  body
    .split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
    .join('\n')

function between(start: string, end: string): string {
  const at = src.indexOf(start)
  expect(at, start).toBeGreaterThan(-1)
  const stop = src.indexOf(end, at + start.length)
  expect(stop, end).toBeGreaterThan(at)
  return code(src.slice(at, stop))
}

describe('a pop-out window boots from one project, and knows it', () => {
  const boot = between('const loadWorkspace = (attempts: number): void => {', 'loadWorkspace(0)')

  it('never sweeps "orphaned" status entries: every other project\'s node would be one', () => {
    // The status table is persisted in storage both windows share, and an entry carries the node's
    // resume id. `orphanStatusIds` trusts the projects it is handed to be the whole workspace.
    const sweep = boot.indexOf('status.removeMany(orphanStatusIds(')
    expect(sweep).toBeGreaterThan(-1)
    const gate = boot.lastIndexOf('if (!isPopoutWindow()) {', sweep)
    expect(gate).toBeGreaterThan(-1)
    // Nothing but the opening brace's line separates the gate from the sweep it guards.
    expect(boot.slice(gate, sweep).trim()).toBe('if (!isPopoutWindow()) {')
    expect(src.split('orphanStatusIds(').length - 1).toBe(1)
  })

  it('closes instead of saving when the slice does not carry its project', () => {
    const guard = boot.indexOf('if (own !== null && !projects.some((p) => p.id === own)) {')
    expect(guard).toBeGreaterThan(-1)
    expect(boot.slice(guard, guard + 160)).toContain('api.closeWindow()\n          return')
    // Before the boot save and before the re-armed debounce, so no save follows it.
    expect(boot.indexOf('api.workspace.save(')).toBeGreaterThan(guard)
    expect(boot.indexOf('if (dirtyRef.current) setResaveTick(')).toBeGreaterThan(guard)
  })

  it("reports only its own projects' unread nodes as its share of the badge", () => {
    // Main sums the windows' shares. The main window keeps a mirror of a popped-out project, so a
    // count over every project it holds would add that project's unread nodes a second time.
    expect(code(src)).toContain('return unreadCountHere(s.projects, unreadSet, ownsProjectHere)')
    expect(code(src)).not.toContain('countUnreadInProjects(s.projects, unreadSet)')
  })
})

describe('a control verb never answers "done" for a project another window owns', () => {
  // The projects store refuses a write to a project this window does not show, and it refuses
  // silently (`OWNERSHIP_GUARDED`). Each of these paths used to go on and reply `ok` anyway.

  it('`--project` opens ask before they queue anything', () => {
    const body = between("if (tgResolved.kind === 'target') {", 'void writeDisk()')
    const guard = body.indexOf('if (!ownsProjectHere(target.id)) {')
    expect(guard).toBeGreaterThan(-1)
    expect(body.slice(guard, guard + 160)).toContain('otherWindowTargetRefusal(verb, target.name)')
    for (const write of ['tgStore.applyOwnNodeMutation(', 'setNodes(', 'logRunsStarted(']) {
      expect(body.indexOf(write), write).toBeGreaterThan(guard)
    }
  })

  it('`run --node --project` asks before the headless start', () => {
    const body = between("if (runResolved.kind === 'target') {", '\n      }')
    const guard = body.indexOf('if (!ownsProjectHere(runResolved.project.id)) {')
    expect(guard).toBeGreaterThan(-1)
    expect(body.indexOf('runQueuedNodeRef.current(')).toBeGreaterThan(guard)
  })

  it('`settings --set` on a project capability asks before it raises the confirm', () => {
    const body = between("if (verb === 'settings') {", 'applySettingsChange(stPlan.change)')
    const guard = body.indexOf(
      "if (stPlan.change.scope === 'project' && !ownsProjectHere(stPlan.change.projectId)) {"
    )
    expect(guard).toBeGreaterThan(-1)
    expect(body.slice(guard, guard + 260)).toContain("otherWindowTargetRefusal('settings',")
    // Before the dialog: a user must not be asked to confirm a change that cannot land.
    expect(body.indexOf('setConfirm({')).toBeGreaterThan(guard)
  })

  it('`open-project` is refused inside a pop-out before it reads anything', () => {
    const body = between("if (verb === 'open-project') {", 'registerProject(')
    const guard = body.indexOf('if (isPopoutWindow()) {')
    expect(guard).toBeGreaterThan(-1)
    expect(body.slice(guard, guard + 120)).toContain('POPOUT_OPEN_PROJECT_REFUSAL')
    expect(body.indexOf('const resolvedCwd')).toBeGreaterThan(guard)
  })
})

describe('travelling to a node that lives in another window', () => {
  it('forwards the focus and resolves false, never undefined', () => {
    // `travelToNode` resolves whether THIS window travelled, and one caller chains `.then` on it.
    // A bare `return` here type-checked before the function returned a promise and merged without
    // a conflict after: opening a subagent card whose parent is in a pop-out threw.
    const body = between('const travelToNode = useCallback(', 'const travel = nodeTravel(')
    const forward = body.indexOf('void api.windows.focusNode(owner.id, nodeId)')
    expect(forward).toBeGreaterThan(-1)
    expect(body.slice(forward, forward + 110)).toContain('return Promise.resolve(false)')
    expect(body).not.toMatch(/\n\s+return\n/)
  })
})
