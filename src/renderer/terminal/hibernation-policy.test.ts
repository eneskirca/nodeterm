import { describe, it, expect } from 'vitest'
import { isShellCommand } from '../../shared/agents/pane'
import type { PaneOwner } from '../../shared/agents/pane-owner-predicate'
import { decideWakeResume } from './wake-identity'
import {
  planHibernation,
  remoteHibernationAllowed,
  shouldAutoWake,
  shouldColdResume,
  sshReadyForEco,
  sshReadyToWake,
  remoteSessionWatchedElsewhere,
  HIBERNATE_BATCH_MAX,
  HIBERNATE_REFUSAL_COOLDOWN_MS,
  HIBERNATE_SWEEP_MS
} from './hibernation-policy'

const base = (id: string, over: object = {}) => ({
  id,
  agentId: 'claude',
  state: 'done',
  sessionId: 's-' + id,
  wired: true,
  offscreen: true,
  hibernated: false,
  paused: false,
  remote: false,
  relay: false,
  remoteReady: false,
  coolingDown: false,
  recurring: false,
  liveSubagents: false,
  liveBackgroundTask: false,
  paneUnverified: false,
  lastEventAt: 0,
  ...over
})
const cfg = { enabled: true, idleMinutes: 30 }
/** An SSH-project node over a ready connection whose idle evidence postdates its return to ready. */
const SSH_READY = { remote: true, relay: false, remoteReady: true, remoteReadySince: 0 }
const NOW = 100 * 60_000

describe('planHibernation', () => {
  it('takes only done, offscreen, wired, long-idle nodes; oldest first; max 2', () => {
    const out = planHibernation(
      [
        base('a', { lastEventAt: 10 * 60_000 }),
        base('b', { lastEventAt: 5 * 60_000 }),
        base('c', { lastEventAt: 1 * 60_000 }),
        base('d', { state: 'working' }),
        base('e', { offscreen: false }),
        base('f', { lastEventAt: undefined }),
        base('g', { hibernated: true }),
        base('h', { wired: false }),
        base('i', { state: 'waiting' }),
        base('j', { recurring: true }),
        base('k', { liveSubagents: true }),
        base('l', { liveBackgroundTask: true }),
        // A node whose last exit attempt found no agent in its pane is excluded HERE, not merely
        // refused at fire time. It is `done`, offscreen and idle and nothing about it will change
        // on its own, so left in the plan it would hold a batch slot on every sweep for the rest
        // of the run — the same starvation `remote` is excluded at plan time to avoid. See
        // wake-identity.ts / issue #823.
        base('m', { paneUnverified: true, lastEventAt: 0 })
      ],
      NOW,
      cfg
    )
    expect(out).toEqual(['c', 'b'])
    expect(HIBERNATE_BATCH_MAX).toBe(2)
  })

  it('never hibernates a recurring (loop/cron/schedule) node, however idle', () => {
    expect(planHibernation([base('a', { recurring: true, lastEventAt: 0 })], NOW, cfg)).toEqual([])
  })

  it('never hibernates a node with a live subagent, however idle', () => {
    expect(planHibernation([base('a', { liveSubagents: true, lastEventAt: 0 })], NOW, cfg)).toEqual(
      []
    )
  })

  it('never hibernates a node with a live background task', () => {
    // A background shell (`Bash` with run_in_background) lives inside the CLI process, so `/exit`
    // kills it with no output and no error — and while it runs it emits nothing, so this stamp is
    // the only evidence the node is not idle at all.
    expect(
      planHibernation([base('a', { liveBackgroundTask: true, lastEventAt: 0 })], NOW, cfg)
    ).toEqual([])
  })

  it('never hibernates a waiting node — the question would be swallowed', () => {
    expect(planHibernation([base('a', { state: 'waiting' })], NOW, cfg)).toEqual([])
    expect(planHibernation([base('a', { state: 'blocked' })], NOW, cfg)).toEqual([])
    expect(planHibernation([base('a', { state: undefined })], NOW, cfg)).toEqual([])
  })

  it('never hibernates a node with no lastEventAt — unknown idle is not idle', () => {
    expect(planHibernation([base('a', { lastEventAt: undefined })], NOW, cfg)).toEqual([])
  })

  it('disabled → empty', () => {
    expect(planHibernation([base('a')], NOW, { ...cfg, enabled: false })).toEqual([])
  })

  it('idle window respected', () => {
    expect(planHibernation([base('a', { lastEventAt: NOW - 29 * 60_000 })], NOW, cfg)).toEqual([])
    // Exactly at the window is eligible (>=, not >).
    expect(planHibernation([base('a', { lastEventAt: NOW - 30 * 60_000 })], NOW, cfg)).toEqual(['a'])
  })

  it('refuses a non-positive / unreadable idle window — settings.json is hand-editable', () => {
    // settings.json is hand-edited and merged without clamping, so any of these can reach here.
    // Each must read as "off": a 0 or negative window makes EVERY done+offscreen node eligible on
    // the first sweep — Eco would exit live CLIs the instant a turn ends.
    for (const idleMinutes of [0, -1, -30, NaN, null as unknown as number, undefined as unknown as number]) {
      expect(planHibernation([base('a')], NOW, { ...cfg, idleMinutes }), String(idleMinutes)).toEqual([])
    }
    // …but a small positive window is honored, not floored away.
    expect(planHibernation([base('a', { lastEventAt: NOW - 60_000 })], NOW, { ...cfg, idleMinutes: 1 })).toEqual(['a'])
  })

  it('refuses a node the restart gate itself refuses (no session id / not resumable)', () => {
    expect(planHibernation([base('a', { sessionId: undefined })], NOW, cfg)).toEqual([])
    expect(planHibernation([base('a', { agentId: 'custom:unknown' })], NOW, cfg)).toEqual([])
    expect(planHibernation([base('a', { agentId: undefined })], NOW, cfg)).toEqual([])
  })

  it('excludes unwired, onscreen and already-hibernated nodes', () => {
    expect(planHibernation([base('a', { wired: false })], NOW, cfg)).toEqual([])
    expect(planHibernation([base('a', { offscreen: false })], NOW, cfg)).toEqual([])
    expect(planHibernation([base('a', { hibernated: true })], NOW, cfg)).toEqual([])
  })

  it('excludes an already-PAUSED node even with `hibernated` unset — the deep "pause & end session" case, whose tmux was recycled rather than merely exited', () => {
    // `hibernated: false` here on purpose: this is exactly the shape a deep-paused node has, and
    // `!c.hibernated` alone would still admit it — `paused` is the only field that catches it.
    expect(
      planHibernation([base('a', { hibernated: false, paused: true })], NOW, cfg)
    ).toEqual([])
  })

  it('takes an SSH session over a ready connection like a local one', () => {
    expect(planHibernation([base('a', SSH_READY)], NOW, cfg)).toEqual(['a'])
  })

  it('excludes an SSH session whose connection is not ready, and every relay session', () => {
    // Not ready = master not connected, or hook tunnel unverified / lost (`sshReadyForEco`).
    expect(planHibernation([base('a', { ...SSH_READY, remoteReady: false })], NOW, cfg)).toEqual([])
    // A relay tab's CLI belongs to the paired machine, ready or not.
    expect(planHibernation([base('a', { ...SSH_READY, relay: true })], NOW, cfg)).toEqual([])
  })

  it('SSH ready but lastEventAt older than the last reconnect ⇒ not eligible', () => {
    // The `done` was recorded before a window in which hooks may not have arrived (a tunnel lost
    // and repaired, a laptop asleep, a reconnect): it says nothing about what the pane did since.
    const readySince = 5 * 60_000
    expect(
      planHibernation([base('a', { ...SSH_READY, remoteReadySince: readySince, lastEventAt: readySince - 1 })], NOW, cfg)
    ).toEqual([])
    // An event at or after the return to ready is evidence again.
    expect(
      planHibernation([base('a', { ...SSH_READY, remoteReadySince: readySince, lastEventAt: readySince })], NOW, cfg)
    ).toEqual(['a'])
    // Unknown ready time is not a pass.
    expect(planHibernation([base('a', { ...SSH_READY, remoteReadySince: undefined })], NOW, cfg)).toEqual([])
  })

  it('every other guard still applies to a ready SSH session', () => {
    for (const over of [
      { state: 'working' },
      { state: 'waiting' },
      { recurring: true },
      { liveSubagents: true },
      { liveBackgroundTask: true },
      { lastEventAt: undefined },
      { paused: true },
      { paneUnverified: true },
      { coolingDown: true },
      { hibernated: true },
      { offscreen: false },
      { wired: false }
    ]) {
      expect(planHibernation([base('a', { ...SSH_READY, ...over })], NOW, cfg), JSON.stringify(over)).toEqual(
        []
      )
    }
  })

  it('decides REMOTE readiness here, not only at the exit — the batch is a slice', () => {
    // Remote nodes that will refuse at fire time sit at the head of the oldest-idle order. Left in
    // the plan they would fill both slots on every pass and nothing behind them would be reached.
    expect(
      planHibernation(
        [
          base('ssh-down', { ...SSH_READY, remoteReady: false, lastEventAt: 0 }),
          base('relay', { ...SSH_READY, relay: true, lastEventAt: 1 }),
          base('ssh-stale', { ...SSH_READY, remoteReadySince: 3, lastEventAt: 2 }),
          base('local', { lastEventAt: 4 }),
          base('ssh-up', { ...SSH_READY, lastEventAt: 5 })
        ],
        NOW,
        cfg
      )
    ).toEqual(['local', 'ssh-up'])
  })

  it('a node whose last exit was refused sits out its cooldown and does not starve the batch', () => {
    // `unreadable` / `exit-timeout` are remembered nowhere else and can repeat on every attempt
    // (over SSH a pane-owner read can fail each time); the oldest such nodes would otherwise take
    // both slots on every pass.
    expect(
      planHibernation(
        [
          base('refused-1', { ...SSH_READY, coolingDown: true, lastEventAt: 0 }),
          base('refused-2', { coolingDown: true, lastEventAt: 1 }),
          base('next', { lastEventAt: 2 }),
          base('after', { ...SSH_READY, lastEventAt: 3 })
        ],
        NOW,
        cfg
      )
    ).toEqual(['next', 'after'])
    expect(HIBERNATE_REFUSAL_COOLDOWN_MS).toBeGreaterThanOrEqual(HIBERNATE_SWEEP_MS)
  })

  it('empty candidate list → empty', () => {
    expect(planHibernation([], NOW, cfg)).toEqual([])
  })
})

describe('remoteHibernationAllowed — the plan and the exit closure ask the same question', () => {
  const r = { remoteReadySince: 10, lastEventAt: 10 }
  it('local always, relay never, SSH only when ready with fresh idle evidence', () => {
    expect(remoteHibernationAllowed({ remote: false, relay: false, remoteReady: false })).toBe(true)
    expect(remoteHibernationAllowed({ remote: true, relay: false, remoteReady: true, ...r })).toBe(true)
    expect(remoteHibernationAllowed({ remote: true, relay: false, remoteReady: false, ...r })).toBe(false)
    expect(remoteHibernationAllowed({ remote: true, relay: true, remoteReady: true, ...r })).toBe(false)
    expect(
      remoteHibernationAllowed({ remote: true, relay: false, remoteReady: true, ...r, lastEventAt: 9 })
    ).toBe(false)
    expect(
      remoteHibernationAllowed({ remote: true, relay: false, remoteReady: true, ...r, lastEventAt: undefined })
    ).toBe(false)
  })
})

describe('sshReadyForEco — a connected master AND a verified, live hook tunnel', () => {
  const ready = { status: 'connected' as const, hookEndpointPath: '/h/endpoint', hookTunnelLost: false }

  it('ready only with all three facts', () => {
    expect(sshReadyForEco(ready)).toBe(true)
    expect(sshReadyForEco({ status: 'connected', hookEndpointPath: '/h/endpoint' })).toBe(true)
  })

  it('a master that is not connected (or never reported) is not ready, whatever the tunnel said', () => {
    for (const status of ['connecting', 'disconnected', 'reconnecting', 'error', undefined] as const) {
      expect(sshReadyForEco({ ...ready, status }), String(status)).toBe(false)
    }
  })

  it('a tunnel that never verified, or was reported lost since, is not ready', () => {
    expect(sshReadyForEco({ ...ready, hookEndpointPath: undefined })).toBe(false)
    expect(sshReadyForEco({ ...ready, hookTunnelLost: true })).toBe(false)
  })
})

describe('sshReadyToWake — the wake refuses only a master known to be gone', () => {
  it('disconnected / reconnecting / error keep the node asleep', () => {
    for (const status of ['disconnected', 'reconnecting', 'error'] as const) {
      expect(sshReadyToWake(status), status).toBe(false)
    }
  })
  it('connected, connecting and an unreported status go on to the pane check', () => {
    for (const status of ['connected', 'connecting', undefined] as const) {
      expect(sshReadyToWake(status), String(status)).toBe(true)
    }
  })
})

describe('remoteSessionWatchedElsewhere — a client this desktop does not own', () => {
  it('only our own painter attached ⇒ nobody else', () => {
    expect(remoteSessionWatchedElsewhere(1, 1)).toBe(false)
    expect(remoteSessionWatchedElsewhere(0, 1)).toBe(false)
  })
  it('a second client (a phone attached over its own SSH) ⇒ watched', () => {
    expect(remoteSessionWatchedElsewhere(2, 1)).toBe(true)
  })
  it('an unreadable count ⇒ treated as watched', () => {
    expect(remoteSessionWatchedElsewhere(undefined, 1)).toBe(true)
  })
})

describe('shouldColdResume — a fresh cold restart must not relaunch a PAUSED node', () => {
  it('refuses when paused', () => {
    expect(shouldColdResume(true)).toBe(false)
  })
  it('allows the ordinary cold-restore auto-resume when not paused', () => {
    expect(shouldColdResume(false)).toBe(true)
    expect(shouldColdResume(undefined)).toBe(true)
  })
})

describe('shouldAutoWake — the mount timer / visibility edge / kanban modal-open auto-triggers', () => {
  it('fires for an ordinary hibernated (Eco) node, unaffected by this feature', () => {
    expect(shouldAutoWake(true, false)).toBe(true)
    expect(shouldAutoWake(true, undefined)).toBe(true)
  })
  it('never fires for a PAUSED node, hibernated or not — only an explicit Resume may', () => {
    // shallow pause: hibernated AND paused
    expect(shouldAutoWake(true, true)).toBe(false)
    // deep "pause & end session": tmux recycled, hibernated never set, only paused
    expect(shouldAutoWake(false, true)).toBe(false)
    expect(shouldAutoWake(undefined, true)).toBe(false)
  })
  it('does not fire for a node that is neither hibernated nor paused (nothing to wake)', () => {
    expect(shouldAutoWake(false, false)).toBe(false)
    expect(shouldAutoWake(undefined, undefined)).toBe(false)
  })
})

// Eco is platform-neutral: a Windows session-host pane goes through exactly the policy a tmux pane
// does, and the wake has to recognise the Windows shells the exit settled on.
describe('Eco on Windows (session host) — the same policy as tmux', () => {
  it('a candidate that differs only by backend gets the same verdict', () => {
    const tmux = [base('a', { lastEventAt: 1 }), base('b', { lastEventAt: 2, offscreen: false })]
    const host = tmux.map((c) => ({ ...c, backend: 'session-host', platform: 'win32' }))
    expect(planHibernation(host, NOW, cfg)).toEqual(planHibernation(tmux, NOW, cfg))
    expect(planHibernation(host, NOW, cfg)).toEqual(['a'])
  })

  it.each(['pwsh.exe', 'PWSH.EXE', 'powershell.exe', 'cmd.exe', 'pwsh', 'cmd'])(
    '%s is a shell for the exit poll',
    (name) => expect(isShellCommand(name)).toBe(true)
  )

  const owner = (command: string, argv: string[] = [command]): PaneOwner => ({
    panePid: 10,
    tty: 'win32-console:10',
    paneId: 'win32:gen-1:2026-10-01T00:00:00Z',
    command,
    argv,
    pids: [10]
  })

  it.each(['pwsh', 'powershell', 'cmd'])('wakes into an idle %s console', (shell) => {
    expect(decideWakeResume({ owner: owner(shell), recorded: null, exitedByUs: false, agentId: 'claude' })).toBe('resume')
    const recorded = { panePid: 10, paneId: 'win32:gen-1:2026-10-01T00:00:00Z', command: shell }
    expect(decideWakeResume({ owner: owner(shell), recorded, exitedByUs: true, agentId: 'claude' })).toBe('resume')
  })

  it('never wakes into a console a node-run agent still owns', () => {
    expect(
      decideWakeResume({ owner: owner('node', ['claude']), recorded: null, exitedByUs: false, agentId: 'claude' })
    ).toBe('agent-running')
  })
})
