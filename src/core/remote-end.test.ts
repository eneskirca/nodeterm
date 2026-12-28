import { describe, it, expect } from 'vitest'
import { planRemoteEnd } from './remote-end'

const CONN = { host: 'h1.test', user: 'deploy' }
const OTHER = { host: 'h2.test', user: 'root' }
const LIVE = { conn: CONN, controlPath: '/cm/live.sock' }
const OWNED = { conn: CONN, controlPath: '/cm/owner.sock' }

describe('planRemoteEnd', () => {
  it('is a no-op for a node nothing claims — the local path is untouched', () => {
    expect(planRemoteEnd({ live: undefined, owner: null, ssh: '/usr/bin/ssh' })).toEqual({
      kind: 'none'
    })
  })

  it('uses the LIVE handle when there is one, even if a resolver also answers', () => {
    const plan = planRemoteEnd({
      live: LIVE,
      owner: { projectId: 'p1', hostKey: 'root@h2.test', remote: { conn: OTHER, controlPath: '/cm/owner.sock' } },
      ssh: '/usr/bin/ssh'
    })
    // The live handle is the master this session was actually spawned over; it cannot disagree
    // with itself, so it wins over anything the index believes.
    expect(plan).toMatchObject({ kind: 'deliver', controlPath: '/cm/live.sock', conn: CONN })
  })

  it('derives the host key from the live connection when only a live handle exists', () => {
    const plan = planRemoteEnd({ live: LIVE, owner: null, ssh: '/usr/bin/ssh' })
    expect(plan).toMatchObject({ kind: 'deliver', hostKey: 'deploy@h1.test', projectId: undefined })
  })

  it('THE FIX: with no live session, the persisted owner supplies the master', () => {
    const plan = planRemoteEnd({
      live: undefined,
      owner: { projectId: 'p1', hostKey: 'deploy@h1.test', remote: OWNED },
      ssh: '/usr/bin/ssh'
    })
    expect(plan).toEqual({
      kind: 'deliver',
      ssh: '/usr/bin/ssh',
      conn: CONN,
      controlPath: '/cm/owner.sock',
      hostKey: 'deploy@h1.test',
      port: 22,
      projectId: 'p1'
    })
  })

  it('defers when the owning project has no ControlMaster', () => {
    const plan = planRemoteEnd({
      live: undefined,
      owner: { projectId: 'p1', hostKey: 'deploy@h1.test' },
      ssh: '/usr/bin/ssh'
    })
    expect(plan).toEqual({
      kind: 'defer',
      reason: 'not-connected',
      hostKey: 'deploy@h1.test',
      projectId: 'p1'
    })
  })

  it('defers when there is no ssh binary at all — including for a live handle', () => {
    expect(planRemoteEnd({ live: LIVE, owner: null, ssh: null })).toEqual({
      kind: 'defer',
      reason: 'no-ssh',
      hostKey: 'deploy@h1.test',
      port: 22,
      projectId: undefined
    })
    expect(
      planRemoteEnd({ live: undefined, owner: { projectId: 'p1', hostKey: 'deploy@h1.test' }, ssh: null })
    ).toMatchObject({ kind: 'defer', reason: 'no-ssh' })
  })

  // Issue #1420: `user@host` alone can be several machines, one behind each forwarded port, so
  // the plan says WHICH: a debt recorded from it must not be paid to another of them.
  describe('the plan names the port, not only the host', () => {
    const ON_2222 = { host: 'h1.test', user: 'deploy', port: 2222 }

    it('from the live connection, which names its own machine', () => {
      const plan = planRemoteEnd({
        live: { conn: ON_2222, controlPath: '/cm/live.sock' },
        // Even against an owner that says otherwise: the live handle is where the session runs.
        owner: { projectId: 'p1', hostKey: 'deploy@h1.test', port: 22 },
        ssh: '/usr/bin/ssh'
      })
      expect(plan).toMatchObject({ kind: 'deliver', hostKey: 'deploy@h1.test', port: 2222 })
    })

    it('a connection that names no port is on 22', () => {
      expect(planRemoteEnd({ live: LIVE, owner: null, ssh: '/usr/bin/ssh' })).toMatchObject({ port: 22 })
    })

    it("from the owner's persisted endpoint when nothing is connected: the case a debt is written in", () => {
      const plan = planRemoteEnd({
        live: undefined,
        owner: { projectId: 'p1', hostKey: 'deploy@h1.test', port: 2222 },
        ssh: '/usr/bin/ssh'
      })
      expect(plan).toEqual({
        kind: 'defer',
        reason: 'not-connected',
        hostKey: 'deploy@h1.test',
        port: 2222,
        projectId: 'p1'
      })
    })

    it("from the owner's connection when the owner was not told a port", () => {
      const plan = planRemoteEnd({
        live: undefined,
        owner: { projectId: 'p1', hostKey: 'deploy@h1.test', remote: { conn: ON_2222, controlPath: '/cm/o.sock' } },
        ssh: null
      })
      expect(plan).toMatchObject({ kind: 'defer', reason: 'no-ssh', port: 2222 })
    })

    it('an owner with neither says nothing about the port: the debt is then owed to the host', () => {
      const plan = planRemoteEnd({
        live: undefined,
        owner: { projectId: 'p1', hostKey: 'deploy@h1.test' },
        ssh: '/usr/bin/ssh'
      })
      expect(plan).toMatchObject({ kind: 'defer', hostKey: 'deploy@h1.test' })
      expect((plan as { port?: number }).port).toBeUndefined()
    })
  })

  it('a missing ssh binary is decided BEFORE connectedness — the reason names what is wrong', () => {
    // Both are true at once for a disconnected project on a machine with no ssh. Reporting
    // 'not-connected' would send the user to reconnect a project that could never be killed from
    // here anyway.
    const plan = planRemoteEnd({
      live: undefined,
      owner: { projectId: 'p1', hostKey: 'deploy@h1.test', remote: OWNED },
      ssh: null
    })
    expect(plan).toMatchObject({ kind: 'defer', reason: 'no-ssh' })
  })
})
