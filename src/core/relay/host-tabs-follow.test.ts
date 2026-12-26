// The host half of "a seat follows the host's tab bar" (#1507): after each of the host's own saves,
// tell the peers that are served its whole workspace when the answer to "which projects would a
// seat open?" changed. The event is a bare nudge; the peer reloads the workspace itself.
import { describe, it, expect } from 'vitest'
import { createHostTabsFollow } from './host-tabs-follow'
import type { Project } from '../../shared/types'

const p = (id: string, extra: Partial<Project> = {}): Project =>
  ({ id, name: id, color: '#fff', nodes: [], ...extra }) as unknown as Project
const ws = (projects: Project[], activeProjectId = projects[0]?.id ?? '') => ({ projects, activeProjectId })

function follow(peers: number[] = [7]) {
  const told: number[] = []
  const f = createHostTabsFollow({ peers: () => peers, tell: (id) => told.push(id) })
  return { f, told, peers }
}

describe('host tabs follow', () => {
  it('tells every whole-workspace peer when the host opens a project', () => {
    const t = follow([7, 9])
    t.f.saved(ws([p('a')]))
    t.told.length = 0
    t.f.saved(ws([p('a'), p('b')]))
    expect(t.told).toEqual([7, 9])
  })

  it('tells them when the host closes a project (it stays in the workspace, marked closed)', () => {
    const t = follow()
    t.f.saved(ws([p('a'), p('b')]))
    t.told.length = 0
    t.f.saved(ws([p('a'), p('b', { closed: true })]))
    expect(t.told).toEqual([7])
  })

  it('tells them when the host reopens a closed project, and when it deletes an open one', () => {
    const t = follow()
    t.f.saved(ws([p('a'), p('b', { closed: true })]))
    t.told.length = 0
    t.f.saved(ws([p('a'), p('b')]))
    expect(t.told).toEqual([7])
    t.told.length = 0
    t.f.saved(ws([p('a')]))
    expect(t.told).toEqual([7])
  })

  it('stays quiet for a save that changes nothing a seat would open', () => {
    const t = follow()
    t.f.saved(ws([p('a'), p('b'), p('c', { closed: true })], 'a'))
    t.told.length = 0
    // Nodes moved, another tab focused, the tabs reordered, a closed project edited or deleted.
    t.f.saved(ws([p('a', { nodes: [{ id: 'n1' }] as never }), p('b'), p('c', { closed: true })], 'a'))
    t.f.saved(ws([p('a'), p('b'), p('c', { closed: true })], 'b'))
    t.f.saved(ws([p('b'), p('a'), p('c', { closed: true })], 'b'))
    t.f.saved(ws([p('b'), p('a'), p('c', { closed: true, name: 'renamed' })], 'b'))
    t.f.saved(ws([p('b'), p('a')], 'b'))
    expect(t.told).toEqual([])
  })

  it('counts a project the host can no longer read: a seat gets no tab for it beside readable ones', () => {
    const t = follow()
    t.f.saved(ws([p('a'), p('b')]))
    t.told.length = 0
    t.f.saved(ws([p('a'), p('b', { unavailable: true })]))
    expect(t.told).toEqual([7])
  })

  it('tells on the first save it sees: what the peers loaded before it is unknown', () => {
    const t = follow()
    t.f.saved(ws([p('a')]))
    expect(t.told).toEqual([7])
  })

  it('keeps tracking with nobody connected, so a later peer hears only what changed after', () => {
    const peers: number[] = []
    const t = follow(peers)
    t.f.saved(ws([p('a')]))
    t.f.saved(ws([p('a'), p('b')]))
    peers.push(7)
    t.f.saved(ws([p('a'), p('b')]))
    expect(t.told).toEqual([])
    t.f.saved(ws([p('a')]))
    expect(t.told).toEqual([7])
  })

  it('one peer that cannot be told never costs the others their nudge, and never throws into the save', () => {
    const told: number[] = []
    const f = createHostTabsFollow({
      peers: () => [1, 2, 3],
      tell: (id) => {
        if (id === 2) throw new Error('socket gone')
        told.push(id)
      }
    })
    expect(() => f.saved(ws([p('a')]))).not.toThrow()
    expect(told).toEqual([1, 3])
  })

  it('a peer list that cannot be read costs the nudge, not the save', () => {
    const f = createHostTabsFollow({
      peers: () => {
        throw new Error('registry gone')
      },
      tell: () => {}
    })
    expect(() => f.saved(ws([p('a')]))).not.toThrow()
  })

  it('survives a workspace that is not shaped like one', () => {
    const t = follow()
    expect(() => t.f.saved({ projects: null, activeProjectId: '' } as never)).not.toThrow()
    expect(() => t.f.saved(ws([null as never, p('a')]))).not.toThrow()
  })
})
