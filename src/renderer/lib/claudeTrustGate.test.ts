import { describe, expect, it } from 'vitest'
import { claudeTrustGateMessage, claudeTrustGatePlace, claudeTrustGateRefusal, type TrustGateProject } from './claudeTrustGate'

const at = { position: { x: 0, y: 0 } }
const project: TrustGateProject = {
  cwd: '/repo',
  nodes: [
    { id: 'orch', agentId: 'claude', cwd: '/repo-wt/task-1', accountId: 'acct-a', ...at },
    { id: 'frame', kind: 'group', worktree: { path: '/repo-wt/task-2' }, ...at },
    { id: 'plain', agentId: 'codex', ...at }
  ]
}
const noGroup = (): string | undefined => undefined

describe('claudeTrustGatePlace: the folder and account the open will really use', () => {
  it('live path: the CALLER\'s folder and account, not the project root', () => {
    const place = claudeTrustGatePlace({
      args: {},
      viaProjectFlag: false,
      project,
      sourceNodeId: 'orch',
      liveSource: { cwd: '/repo-wt/task-1', accountId: 'acct-a' },
      liveGroupCwd: noGroup
    })
    expect(place).toEqual({ route: 'live', cwd: '/repo-wt/task-1', accountSeed: 'acct-a' })
  })

  it('live path: --cwd first, then the --group frame\'s folder, then the caller\'s', () => {
    const base = {
      viaProjectFlag: false,
      project,
      sourceNodeId: 'orch',
      liveSource: { cwd: '/repo-wt/task-1', accountId: 'acct-a' },
      liveGroupCwd: (g: string) => (g === 'frame' ? '/repo-wt/task-2' : undefined)
    }
    expect(claudeTrustGatePlace({ ...base, args: { cwd: '/x', group: 'frame' } }).cwd).toBe('/x')
    expect(claudeTrustGatePlace({ ...base, args: { group: 'frame' } }).cwd).toBe('/repo-wt/task-2')
    expect(claudeTrustGatePlace({ ...base, args: { cwd: '', group: 'none' } }).cwd).toBe('/repo-wt/task-1')
  })

  it('cold path: read off the serialized nodes (the caller\'s folder, a frame\'s worktree)', () => {
    const base = { viaProjectFlag: false, project, sourceNodeId: 'orch', liveGroupCwd: noGroup }
    expect(claudeTrustGatePlace({ ...base, args: {} })).toEqual({ route: 'cold', cwd: '/repo-wt/task-1', accountSeed: 'acct-a' })
    expect(claudeTrustGatePlace({ ...base, args: { group: 'frame' } }).cwd).toBe('/repo-wt/task-2')
  })

  it('--project: the TARGET\'s root and no account from the caller', () => {
    const place = claudeTrustGatePlace({
      args: {},
      viaProjectFlag: true,
      project: { cwd: '/other', nodes: [] },
      sourceNodeId: 'orch',
      liveSource: { cwd: '/repo-wt/task-1', accountId: 'acct-a' },
      liveGroupCwd: noGroup
    })
    expect(place).toEqual({ route: 'target', cwd: '/other', accountSeed: undefined })
  })

  it('no folder known means no question: nothing is guessed from the project', () => {
    const live = claudeTrustGatePlace({ args: {}, viaProjectFlag: false, project, sourceNodeId: 'plain', liveSource: {}, liveGroupCwd: noGroup })
    expect(live.cwd).toBeUndefined()
    const cold = claudeTrustGatePlace({ args: {}, viaProjectFlag: false, project, sourceNodeId: 'plain', liveGroupCwd: noGroup })
    expect(cold.cwd).toBeUndefined()
  })
})

describe('the sentences', () => {
  it('the dialog names the requester, the folder and the change, and says what a yes means', () => {
    const text = claudeTrustGateMessage({ requester: 'orchestrator', folder: '/repo-wt/task-1', diff: 'THE-DIFF' })
    expect(text).toContain('Agent "orchestrator"')
    expect(text).toContain('/repo-wt/task-1')
    expect(text).toContain('files can run code without asking')
    expect(text.endsWith('THE-DIFF')).toBe(true)
  })

  it('a declined open names the folder and says not to retry', () => {
    const text = claudeTrustGateRefusal('open-claude', '/repo-wt/task-1', 'declined')
    expect(text.startsWith('open-claude: refused')).toBe(true)
    expect(text).toContain('/repo-wt/task-1')
    expect(text).toContain('Do not retry')
  })

  it('an expired or unrecorded answer says nothing was opened, and does not read as a refusal', () => {
    for (const why of ['expired', 'not-recorded'] as const) {
      const text = claudeTrustGateRefusal('open-agent', '/f', why)
      expect(text).toContain('/f')
      expect(text).toContain('Nothing was opened')
      expect(text).not.toContain('Do not retry')
    }
  })
})
