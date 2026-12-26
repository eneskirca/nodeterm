import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useSshConn } from './sshConn'

beforeEach(() => {
  useSshConn.setState({
    byProject: {},
    earlyByProject: {},
    attachments: {},
    autoPermByProject: {},
    remoteClaudeVersionByProject: {},
    statusByProject: {},
    hookTunnelLostByProject: {},
    readySinceByProject: {}
  })
})

describe('useSshConn — live master status and hook-tunnel loss per scope', () => {
  it('records the last status event and the tunnel verdict, per scope', () => {
    const s = useSshConn.getState()
    s.setStatus('p1', 'connected')
    s.setHookTunnelLost('p1', true)
    s.setStatus('p2', 'reconnecting')
    expect(useSshConn.getState().statusByProject).toEqual({ p1: 'connected', p2: 'reconnecting' })
    expect(useSshConn.getState().hookTunnelLostByProject).toEqual({ p1: true })
    s.setHookTunnelLost('p1', false)
    s.setStatus('p1', 'disconnected')
    expect(useSshConn.getState().statusByProject.p1).toBe('disconnected')
    expect(useSshConn.getState().hookTunnelLostByProject.p1).toBe(false)
  })

  describe('readySince — when the connection last BECAME ready', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('stamps every transition into connected, and only those', () => {
      const s = useSshConn.getState()
      vi.setSystemTime(1_000)
      s.setStatus('p1', 'connected')
      expect(useSshConn.getState().readySinceByProject.p1).toBe(1_000)
      // A second `connected` (the remote claude probe's answer rides one) is not a return.
      vi.setSystemTime(2_000)
      s.setStatus('p1', 'connected')
      expect(useSshConn.getState().readySinceByProject.p1).toBe(1_000)
      // Laptop asleep → reconnecting → connected: a new ready time.
      s.setStatus('p1', 'reconnecting')
      vi.setSystemTime(3_000)
      s.setStatus('p1', 'connected')
      expect(useSshConn.getState().readySinceByProject.p1).toBe(3_000)
    })

    it('stamps the tunnel going from lost to verified, not the loss itself', () => {
      const s = useSshConn.getState()
      vi.setSystemTime(1_000)
      s.setStatus('p1', 'connected')
      vi.setSystemTime(2_000)
      s.setHookTunnelLost('p1', true)
      expect(useSshConn.getState().readySinceByProject.p1).toBe(1_000)
      vi.setSystemTime(3_000)
      s.setHookTunnelLost('p1', false)
      expect(useSshConn.getState().readySinceByProject.p1).toBe(3_000)
    })
  })

  it('a connect result seeds `connected` for a scope no event described, never over a real event', () => {
    const s = useSshConn.getState()
    s.setConn('p1', { controlPath: '/tmp/cm' })
    expect(useSshConn.getState().statusByProject.p1).toBe('connected')
    expect(useSshConn.getState().readySinceByProject.p1).toBeTypeOf('number')
    // A result racing a newer `disconnected` must not resurrect the connection.
    s.setStatus('p2', 'disconnected')
    s.setConn('p2', { controlPath: '/tmp/cm2' })
    expect(useSshConn.getState().statusByProject.p2).toBe('disconnected')
  })

  it('clear and clearAttachment drop the scope from the live maps', () => {
    const s = useSshConn.getState()
    for (const id of ['p1', 'att']) {
      s.setStatus(id, 'connected')
      s.setHookTunnelLost(id, true)
    }
    s.clear('p1')
    s.clearAttachment('att')
    const after = useSshConn.getState()
    expect(after.statusByProject).toEqual({})
    expect(after.hookTunnelLostByProject).toEqual({})
    expect(after.readySinceByProject).toEqual({})
  })

  it('a repeated value is a no-op write (no re-render for every subscriber)', () => {
    const s = useSshConn.getState()
    s.setStatus('p1', 'connected')
    const status = useSshConn.getState().statusByProject
    s.setStatus('p1', 'connected')
    expect(useSshConn.getState().statusByProject).toBe(status)
    const lost = useSshConn.getState().hookTunnelLostByProject
    s.setHookTunnelLost('p1', false)
    expect(useSshConn.getState().hookTunnelLostByProject).toBe(lost)
  })
})

// If a project's SSH server gets repointed to a DIFFERENT host whose claude CLI is older, the
// previous host's cached `true` must not survive the disconnect — otherwise a Claude node created
// before the new probe lands launches `--permission-mode auto` against a CLI that exits 1 on it
// (dead node). A `disconnected` / `reconnecting` status must drop the cached answer so the window
// degrades to "unknown ⇒ bare command" (fail-open), not stale `true`.
describe('useSshConn — auto-permission-mode cache invalidation on disconnect', () => {
  it('stops reporting auto-supported once invalidated after a disconnected status', () => {
    const s = useSshConn.getState()
    s.setConn('p1', { controlPath: '/tmp/cm', claudeAutoPermissionMode: true })
    expect(s.supportsAutoPermissionMode('p1')).toBe(true)

    s.invalidateAutoPermissionMode('p1')

    expect(useSshConn.getState().supportsAutoPermissionMode('p1')).toBe(false)
  })

  it('stops reporting auto-supported once invalidated after a reconnecting status', () => {
    const s = useSshConn.getState()
    s.setConn('p1', { controlPath: '/tmp/cm', claudeAutoPermissionMode: true })
    expect(s.supportsAutoPermissionMode('p1')).toBe(true)

    // Same invalidation path is used for 'reconnecting' as for 'disconnected' — a repointed host
    // may still be mid-reconnect when a launch happens, and the stale answer must already be gone.
    s.invalidateAutoPermissionMode('p1')

    expect(useSshConn.getState().supportsAutoPermissionMode('p1')).toBe(false)
  })

  it('does not disturb other projects’ cached answers', () => {
    const s = useSshConn.getState()
    s.setConn('p1', { controlPath: '/tmp/cm1', claudeAutoPermissionMode: true })
    s.setConn('p2', { controlPath: '/tmp/cm2', claudeAutoPermissionMode: true })

    s.invalidateAutoPermissionMode('p1')

    expect(useSshConn.getState().supportsAutoPermissionMode('p1')).toBe(false)
    expect(useSshConn.getState().supportsAutoPermissionMode('p2')).toBe(true)
  })

  it('keeps the connection coordinates (controlPath etc.) — only the auto-perm answer is dropped', () => {
    const s = useSshConn.getState()
    s.setConn('p1', { controlPath: '/tmp/cm', claudeAutoPermissionMode: true })

    s.invalidateAutoPermissionMode('p1')

    // Unlike clear() (used on project delete), invalidation must not wipe the live conn info —
    // a reconnect on the same project still needs it until setConn() overwrites it.
    expect(useSshConn.getState().getControlPath('p1')).toBe('/tmp/cm')
  })
})

// The tab menu's Auto hint needs THREE states, not the boolean gate: 'unknown' (not probed yet /
// disconnected) reads differently from 'no' (probed: old CLI or claude missing). The launch gate
// (`supportsAutoPermissionMode`) stays boolean and conservative.
describe('useSshConn — tri-state probe answer + remote version (tab-menu hint)', () => {
  it('answers unknown before any probe, no/yes after, unknown again after invalidation', () => {
    const s = useSshConn.getState()
    expect(s.autoPermAnswer('p1')).toBe('unknown')

    s.setClaudeAutoPermissionMode('p1', false, '2.0.30 (Claude Code)')
    expect(useSshConn.getState().autoPermAnswer('p1')).toBe('no')

    s.setClaudeAutoPermissionMode('p1', true, '2.1.90 (Claude Code)')
    expect(useSshConn.getState().autoPermAnswer('p1')).toBe('yes')

    s.invalidateAutoPermissionMode('p1')
    expect(useSshConn.getState().autoPermAnswer('p1')).toBe('unknown')
  })

  it('records the probed version, including null for "claude not found"', () => {
    const s = useSshConn.getState()
    expect(s.getRemoteClaudeVersion('p1')).toBeUndefined()

    s.setClaudeAutoPermissionMode('p1', false, null)
    expect(useSshConn.getState().getRemoteClaudeVersion('p1')).toBeNull()

    s.setClaudeAutoPermissionMode('p1', true, '2.1.90 (Claude Code)')
    expect(useSshConn.getState().getRemoteClaudeVersion('p1')).toBe('2.1.90 (Claude Code)')
  })

  it('invalidation drops the cached version along with the answer (repointed host)', () => {
    const s = useSshConn.getState()
    s.setClaudeAutoPermissionMode('p1', false, '2.0.30 (Claude Code)')

    s.invalidateAutoPermissionMode('p1')

    expect(useSshConn.getState().getRemoteClaudeVersion('p1')).toBeUndefined()
  })

  it('setConn carries a reused connection’s probe answer + version', () => {
    const s = useSshConn.getState()
    s.setConn('p1', {
      controlPath: '/tmp/cm',
      claudeAutoPermissionMode: true,
      remoteClaudeVersion: '2.1.90 (Claude Code)'
    })

    expect(useSshConn.getState().autoPermAnswer('p1')).toBe('yes')
    expect(useSshConn.getState().getRemoteClaudeVersion('p1')).toBe('2.1.90 (Claude Code)')
  })
})

// A HOST ATTACHMENT — a remote node inside a canvas that is not that endpoint's SSH project — has
// no project row anywhere. The record here is the ONLY way back to the machine, and it is kept in
// its own map (not on the connection) precisely so it survives a connect that never succeeded.
describe('useSshConn — host attachments', () => {
  const ATTACHMENT = {
    conn: { host: 'devbox', user: 'corvin', port: 2222 },
    hostKey: 'corvin@devbox',
    remoteCwd: '/srv/app',
    ownerProjectId: 'local-1'
  }

  it('answers the owning canvas for an attachment scope, and itself for an SSH project', () => {
    const s = useSshConn.getState()
    s.registerAttachment('attached-local-1-deadbeef', ATTACHMENT)
    s.setConn('ssh-project-1', { controlPath: '/tmp/b' })

    expect(useSshConn.getState().ownerProjectId('attached-local-1-deadbeef')).toBe('local-1')
    expect(useSshConn.getState().ownerProjectId('ssh-project-1')).toBe('ssh-project-1')
    // Never undefined: an unknown scope answers itself, so a caller keyed on it still has an id.
    expect(useSshConn.getState().ownerProjectId('nope')).toBe('nope')
  })

  it('an SSH project scope is not an attachment', () => {
    useSshConn.getState().setConn('ssh-project-1', { controlPath: '/tmp/b' })
    expect(useSshConn.getState().getAttachment('ssh-project-1')).toBeUndefined()
  })

  it('a registered attachment survives with NO connection at all', () => {
    // The regression this guards: recording the routing facts on the connect RESULT. A cold load
    // against a sleeping host then has no endpoint on record, so the reconnect coordinator's
    // connect dep returns false on every backoff step and the offline overlay's Reconnect is
    // inert for the rest of the app run.
    useSshConn.getState().registerAttachment('a1', ATTACHMENT)

    expect(useSshConn.getState().getControlPath('a1')).toBeUndefined()
    expect(useSshConn.getState().getAttachment('a1')).toEqual(ATTACHMENT)
    expect(useSshConn.getState().ownerProjectId('a1')).toBe('local-1')
  })

  it('a RE-connect does not disturb the routing facts', () => {
    const s = useSshConn.getState()
    s.registerAttachment('a1', ATTACHMENT)

    s.setConn('a1', { controlPath: '/tmp/a2' })

    expect(useSshConn.getState().getControlPath('a1')).toBe('/tmp/a2')
    expect(useSshConn.getState().getAttachment('a1')).toEqual(ATTACHMENT)
  })

  it('lists a project’s attachment scopes so its masters can be torn down with it', () => {
    const s = useSshConn.getState()
    s.registerAttachment('a1', ATTACHMENT)
    s.registerAttachment('a2', { ...ATTACHMENT, hostKey: 'u@other' })
    s.registerAttachment('a3', { ...ATTACHMENT, ownerProjectId: 'p2' })
    s.setConn('ssh-project-1', { controlPath: '/tmp/4' })

    expect(useSshConn.getState().attachmentScopesOf('local-1').sort()).toEqual(['a1', 'a2'])
    expect(useSshConn.getState().attachmentScopesOf('p2')).toEqual(['a3'])
  })

  it('clearAttachment forgets both the routing facts and the connection', () => {
    const s = useSshConn.getState()
    s.registerAttachment('a1', ATTACHMENT)
    s.setConn('a1', { controlPath: '/tmp/a' })

    s.clearAttachment('a1')

    expect(useSshConn.getState().getAttachment('a1')).toBeUndefined()
    expect(useSshConn.getState().getControlPath('a1')).toBeUndefined()
    expect(useSshConn.getState().attachmentScopesOf('local-1')).toEqual([])
  })
})

// The remote Codex runtime paths (launcher + relay bundle + node) ride the connect result so a
// Codex node's launch/import can route to the SSH host. Absent when the host has no managed Codex
// runtime (node/codex/curl missing) or the scope isn't connected — never a partial guess.
describe('useSshConn — remote Codex runtime (getCodexRuntime)', () => {
  it('returns the three codex paths from a connected scope, all-undefined otherwise', () => {
    const s = useSshConn.getState()
    // never connected → all undefined (not a throw, not a partial)
    expect(s.getCodexRuntime('p1')).toEqual({
      codexLauncherPath: undefined,
      codexRelayScriptPath: undefined,
      codexRelayRuntimePath: undefined
    })
    s.setConn('p1', {
      controlPath: '/cm.sock',
      codexLauncherPath: '/home/u/.nodeterm/bin/nodeterm-codex',
      codexRelayScriptPath: '/home/u/.nodeterm/bin/codex-relay.js',
      codexRelayRuntimePath: '/usr/bin/node'
    })
    expect(useSshConn.getState().getCodexRuntime('p1')).toEqual({
      codexLauncherPath: '/home/u/.nodeterm/bin/nodeterm-codex',
      codexRelayScriptPath: '/home/u/.nodeterm/bin/codex-relay.js',
      codexRelayRuntimePath: '/usr/bin/node'
    })
  })

  it('a host with no managed Codex runtime keeps every codex path undefined', () => {
    const s = useSshConn.getState()
    s.setConn('p2', { controlPath: '/cm2.sock', remoteHome: '/home/u' })
    expect(useSshConn.getState().getCodexRuntime('p2')).toEqual({
      codexLauncherPath: undefined,
      codexRelayScriptPath: undefined,
      codexRelayRuntimePath: undefined
    })
  })
})

// The early (pre-setup) ControlMaster path lives in its OWN map. `byProject[id]` is read all over
// the app as "this project is connected"; an early entry there would make the usage pill, the RAM
// pill, Source Control and the accounts picker all claim a connection whose remote setup has not
// run. Its ONE consumer is resolveSshRemote's early-attach path.
describe('useSshConn — early ControlMaster path', () => {
  it('is kept out of byProject, so nothing else reads it as "connected"', () => {
    useSshConn.getState().setEarlyControlPath('p1', '/cm/p1')
    expect(useSshConn.getState().getEarlyControlPath('p1')).toBe('/cm/p1')
    expect(useSshConn.getState().byProject.p1).toBeUndefined()
    expect(useSshConn.getState().getControlPath('p1')).toBeUndefined()
  })

  it('is superseded (and dropped) by the full connection info', () => {
    useSshConn.getState().setEarlyControlPath('p1', '/cm/p1')
    useSshConn.getState().setConn('p1', { controlPath: '/cm/p1', remoteHome: '/home/u' })
    expect(useSshConn.getState().getEarlyControlPath('p1')).toBeUndefined()
    expect(useSshConn.getState().getControlPath('p1')).toBe('/cm/p1')
  })

  it('cannot walk a full entry back to an early one', () => {
    useSshConn.getState().setConn('p1', { controlPath: '/cm/p1', remoteHome: '/home/u' })
    useSshConn.getState().setEarlyControlPath('p1', '/cm/p1')
    expect(useSshConn.getState().getEarlyControlPath('p1')).toBeUndefined()
  })

  it('is cleared when the master goes away, without touching the rest of the entry', () => {
    useSshConn.getState().setEarlyControlPath('p1', '/cm/p1')
    useSshConn.getState().clearEarlyControlPath('p1')
    expect(useSshConn.getState().getEarlyControlPath('p1')).toBeUndefined()
    // Idempotent, and a no-op write keeps the SAME map object (no needless re-render).
    const before = useSshConn.getState().earlyByProject
    useSshConn.getState().clearEarlyControlPath('p1')
    expect(useSshConn.getState().earlyByProject).toBe(before)
  })

  it('goes with the scope on clear() and clearAttachment()', () => {
    useSshConn.getState().setEarlyControlPath('p1', '/cm/p1')
    useSshConn.getState().clear('p1')
    expect(useSshConn.getState().getEarlyControlPath('p1')).toBeUndefined()

    useSshConn.getState().registerAttachment('a1', {
      conn: { host: 'h', user: 'u' },
      hostKey: 'u@h',
      ownerProjectId: 'p9'
    })
    useSshConn.getState().setEarlyControlPath('a1', '/cm/a1')
    useSshConn.getState().clearAttachment('a1')
    expect(useSshConn.getState().getEarlyControlPath('a1')).toBeUndefined()
  })
})
