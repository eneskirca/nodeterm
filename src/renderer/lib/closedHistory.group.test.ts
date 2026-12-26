import { describe, it, expect } from 'vitest'
import { closedGroupCollapseKey, groupClosedHistory } from './closedHistory'
import type { ClosedSessionEntry, Project } from '@shared/types'

const session = (id: string, closedAt: number, title = id, cwd?: string): ClosedSessionEntry => ({
  id,
  closedAt,
  node: {
    id: `n-${id}`, kind: 'terminal', position: { x: 0, y: 0 }, size: { width: 1, height: 1 },
    title, color: '#fff', group: null, ...(cwd ? { cwd } : {})
  },
  absolutePosition: { x: 0, y: 0 }
})

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id, name: id, color: '#fff', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], ...extra
})

describe('groupClosedHistory', () => {
  it('groups sessions under their project, newest first inside the group', () => {
    const groups = groupClosedHistory([
      project('a', { closedSessions: [session('s1', 10), session('s2', 30), session('s3', 20)] })
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ projectId: 'a', projectClosed: false, latestAt: 30, count: 3 })
    expect(groups[0].projectClosedAt).toBeUndefined()
    expect(groups[0].sessions.map((s) => s.entry.id)).toEqual(['s2', 's3', 's1'])
    expect(groups[0].sessions[0]).toMatchObject({ kind: 'session', projectId: 'a', closedAt: 30 })
  })

  it('orders groups by latestAt, newest first, ties in project order', () => {
    const groups = groupClosedHistory([
      project('old', { closedSessions: [session('s1', 5)] }),
      project('tieA', { closedSessions: [session('s2', 50)] }),
      project('new', { closed: true, closedAt: 100 }),
      project('tieB', { closed: true, closedAt: 50 })
    ])
    expect(groups.map((g) => g.projectId)).toEqual(['new', 'tieA', 'tieB', 'old'])
  })

  it('a closed project with no sessions is its own group', () => {
    const [g] = groupClosedHistory([project('a', { closed: true, closedAt: 7 })])
    expect(g).toMatchObject({ projectClosed: true, projectClosedAt: 7, sessions: [], latestAt: 7, count: 1 })
  })

  it('a closed project with sessions counts both; latestAt is the max of all', () => {
    const [g] = groupClosedHistory([
      project('a', { closed: true, closedAt: 40, closedSessions: [session('s1', 10), session('s2', 60)] })
    ])
    expect(g).toMatchObject({ projectClosed: true, projectClosedAt: 40, latestAt: 60, count: 3 })
  })

  it('a closed project without closedAt uses the -1 sentinel', () => {
    const [g] = groupClosedHistory([project('a', { closed: true })])
    expect(g).toMatchObject({ projectClosedAt: -1, latestAt: -1 })
  })

  it('skips closed team tabs with their sessions, and unavailable closed projects', () => {
    const groups = groupClosedHistory([
      project('team', { closed: true, closedAt: 9, remote: true, closedSessions: [session('s1', 10)] } as Partial<Project>),
      project('gone', { closed: true, closedAt: 9, unavailable: true } as Partial<Project>),
      project('open'),
      project('ok', { closedSessions: [session('s2', 1)] })
    ])
    expect(groups.map((g) => g.projectId)).toEqual(['ok'])
  })

  it('returns nothing when nothing is closed', () => {
    expect(groupClosedHistory([])).toEqual([])
    expect(groupClosedHistory([project('a'), project('b', { closedSessions: [] })])).toEqual([])
  })

  describe('query', () => {
    const projects = [
      project('alpha', { cwd: '/code/alpha', closed: true, closedAt: 5, closedSessions: [session('build', 1), session('logs', 2)] }),
      project('beta', { closedSessions: [session('Build server', 3), session('notes', 4, 'notes', '/tmp/scratch')] })
    ]

    it('a project name match keeps every session of that group', () => {
      const groups = groupClosedHistory(projects, { query: '  ALPHA ' })
      expect(groups.map((g) => g.projectId)).toEqual(['alpha'])
      expect(groups[0].sessions.map((s) => s.entry.id)).toEqual(['logs', 'build'])
      expect(groups[0].count).toBe(3)
    })

    it('a project cwd match keeps the group', () => {
      expect(groupClosedHistory(projects, { query: '/code/' }).map((g) => g.projectId)).toEqual(['alpha'])
    })

    it('otherwise keeps only sessions matching title, kind or cwd', () => {
      const byTitle = groupClosedHistory(projects, { query: 'build' })
      expect(byTitle.map((g) => [g.projectId, g.sessions.map((s) => s.entry.id)])).toEqual([
        ['alpha', ['build']],
        ['beta', ['Build server']]
      ])
      // alpha is closed, so its header still offers the project alongside the matching session.
      expect(byTitle[0]).toMatchObject({ projectClosed: true, count: 2 })

      const byCwd = groupClosedHistory(projects, { query: 'scratch' })
      expect(byCwd.map((g) => [g.projectId, g.sessions.map((s) => s.entry.id)])).toEqual([['beta', ['notes']]])

      expect(groupClosedHistory(projects, { query: 'terminal' }).flatMap((g) => g.sessions)).toHaveLength(4)
    })

    it('drops groups with no match, and an empty query filters nothing', () => {
      expect(groupClosedHistory(projects, { query: 'zzz' })).toEqual([])
      expect(groupClosedHistory(projects, { query: '   ' })).toEqual(groupClosedHistory(projects))
    })
  })
})

describe('closedGroupCollapseKey', () => {
  it('prefixes the project id', () => {
    expect(closedGroupCollapseKey('p1')).toBe('closed:p1')
  })
})
