import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Eco over SSH: the plan, the exit closure and the wake closure must ask the SAME readiness
 * questions (`remoteHibernationAllowed`, `remoteSessionWatchedElsewhere`, `sshReadyToWake`, all
 * unit-tested in hibernation-policy.test.ts). Source pins, because TerminalNode and Canvas cannot
 * be mounted here; they pin ORDER (each gate before the first write) and that each gate's verdict
 * is what decides the return, not exact lines.
 */
const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8').replace(/\r\n/g, '\n')
const src = read('./TerminalNode.tsx')
const canvas = read('../canvas/Canvas.tsx')

function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  expect(from, `anchor not found: ${start}`).toBeGreaterThanOrEqual(0)
  const to = text.indexOf(end, from + start.length)
  expect(to, `end anchor not found after ${start}: ${end}`).toBeGreaterThan(from)
  return text.slice(from, to)
}

/** Index of `needle` in `text`, failing loudly when it is missing. */
function at(text: string, needle: string): number {
  const i = text.indexOf(needle)
  expect(i, `not found: ${needle}`).toBeGreaterThanOrEqual(0)
  return i
}

describe('Eco over SSH — wiring', () => {
  const pair = between(src, 'const unregisterHibernate = registerAgentHibernate(', 'const unregisterPause = registerAgentPause(')
  const exit = between(pair, 'exit: guardConcurrentRestart(', 'resume: guardConcurrentRestart(')
  const resume = pair.slice(pair.indexOf('resume: guardConcurrentRestart('))

  it('the exit asks the remote question, then the ownership read, then the foreign-client check, before any write', () => {
    const remote = at(exit, 'remoteHibernationAllowed(')
    const owner = at(exit, 'decideHibernateExit(')
    const clients = at(exit, 'remoteSessionWatchedElsewhere(')
    const write = at(exit, 'performExitPhase(')
    expect(remote).toBeLessThan(owner)
    expect(owner).toBeLessThan(clients)
    expect(clients).toBeLessThan(write)
    expect(exit).toMatch(/if \(\s*!remoteHibernationAllowed\(\{[\s\S]*?\}\)\s*\)\s*return 'not-eligible'/)
    expect(exit).toMatch(/if \(ecoScope && remoteSessionWatchedElsewhere\([^)]*\)\)\s*return 'not-eligible'/)
  })

  it('the wake refuses a master known to be gone before anything is written', () => {
    const gate = at(resume, 'sshReadyToWake(')
    expect(gate).toBeLessThan(at(resume, 'restartIo.write('))
    expect(gate).toBeLessThan(at(resume, 'performResumePhase('))
    expect(resume).toMatch(/if \(wakeScope && !sshReadyToWake\((?:[^()]|\([^()]*\))*\)\)\s*\{?\s*return 'not-eligible'/)
  })

  it('a wake refused for a gone master is asked again when the scope turns connected', () => {
    const retry = between(src, 'const ecoScopeStatus = useSshConn(', '// Ask once shortly after mount')
    expect(retry).toContain("ecoScopeStatus !== 'connected'")
    expect(retry).toMatch(/isNodeWatched\(id\) && shouldAutoWake\([^)]*\)\)\s*wakeRef\.current\(\)/)
  })

  it('the node publishes its SSH scope for the plan', () => {
    expect(src).toMatch(/setNodeRemote\(\s*id,[^\n]*sshScope:\s*ecoSshScope/)
  })

  it('the sweep passes the remote facts and the cooldown; a refused exit starts the cooldown', () => {
    const sweep = between(canvas, 'const candidates = buildHibernationCandidates({', 'const ids = planHibernation(')
    for (const key of ['isRelay:', 'isRemoteReady:', 'remoteReadySince:', 'isCoolingDown:']) expect(sweep).toContain(key)
    const pass = between(canvas, 'const ids = planHibernation(', 'const t = setInterval(() => void sweep(), HIBERNATE_SWEEP_MS)')
    expect(pass).toMatch(/outcome !== 'exited'\)\s*refusedUntil\.set\(/)
    expect(between(pass, '} catch (err) {', 'console.warn(')).toContain('refusedUntil.set(')
    expect(sweep).toMatch(/isCoolingDown:[^\n]*refusedUntil\.get\(/)
  })

  it('the status listener mirrors status and tunnel loss into the store', () => {
    const listener = between(canvas, 'return window.nodeTerminal.sshProject.onStatus((e) => {', '// Keep the cause for the banner.')
    expect(listener).toContain('.setHookTunnelLost(')
    expect(listener).toContain('.setStatus(')
    // The verdict's SENSE, not only its presence: verified means not lost.
    expect(listener).toContain('.setHookTunnelLost(e.projectId, !e.hookTunnelVerified)')
  })

  it('the first failed tunnel probe reaches the store, and never the reconnect path', () => {
    // `hookTunnelSuspect` is main's early, banner-less signal: without it a loss the repair heals
    // silently leaves `readySince` untouched, and a `done` from before the lost hook events would
    // still count as idle evidence.
    const listener = between(canvas, 'return window.nodeTerminal.sshProject.onStatus((e) => {', '// Keep the cause for the banner.')
    const branch = between(listener, 'if (e.hookTunnelSuspect !== undefined) {', '}')
    expect(branch).toContain('.setHookTunnelLost(e.projectId, e.hookTunnelSuspect)')
    expect(branch).toMatch(/\n\s*return\b/)
    // Handled before the status is touched: a probe event carries `status: 'connected'` and must
    // not read as a reconnect (which stamps a ready time of its own and respawns terminals).
    expect(at(listener, 'if (e.hookTunnelSuspect !== undefined) {')).toBeLessThan(at(listener, 'setSshStatus('))
    expect(at(listener, 'if (e.hookTunnelSuspect !== undefined) {')).toBeLessThan(at(listener, '.setStatus('))
  })
})

/**
 * The facts themselves. The pins above prove each gate exists and decides; these prove what each
 * gate is FED, because every one of them was replaceable by a constant with the suite green
 * (review of the SSH change: `remoteReady: true`, `relay: false`, a ready time of 0, an own-client
 * count of 2, `isRemoteReady: () => true` in the sweep, the cooldown comparison inverted).
 */
describe('Eco over SSH — what the gates are fed', () => {
  const pair = between(src, 'const unregisterHibernate = registerAgentHibernate(', 'const unregisterPause = registerAgentPause(')
  const exit = between(pair, 'exit: guardConcurrentRestart(', 'resume: guardConcurrentRestart(')

  it('the exit re-asks the remote question with live facts, read at fire time', () => {
    const args = between(exit, 'remoteHibernationAllowed({', '})')
    for (const fact of [
      'remote: offscreenRemoteRef.current,',
      'relay: relaySessionRef.current,',
      'remoteReady: sshScopeReadyForEco(ecoScope),',
      'remoteReadySince: ecoScope ? useSshConn.getState().readySinceByProject[ecoScope] : undefined,',
      'lastEventAt: agentStatusStore.getState().byId[id]?.lastEventAt'
    ])
      expect(args, fact).toContain(fact)
    // The scope is the ref's CURRENT value, taken inside the closure.
    expect(exit).toContain('const ecoScope = ecoSshScopeRef.current')
  })

  it("this desktop's share of a remote session is exactly ONE client, the painter", () => {
    // Two would let a phone attached over its own SSH be read as ours and the session it is
    // watching be exited.
    expect(exit).toContain('remoteSessionWatchedElsewhere(exitOwner?.sessionClients, 1)')
  })

  it('only an SSH-project terminal of THIS machine gets a scope; a relay tab never does', () => {
    const scope = between(src, 'ecoSshScopeRef.current =', 'const nodeIsRemote = offscreenRemoteRef.current')
    expect(scope).toMatch(/!relaySession && data\.sshRemoteTmux && data\.ssh\s*\?\s*sshConnectionScope\(data\.ssh as SshConnection\)\s*:\s*null/)
    expect(src).toContain('setNodeRemote(id, nodeIsRemote ? { relay: relaySession, sshScope: ecoSshScope } : null)')
    expect(src).toContain('const relaySession = offscreenCoreIsRemote(session.source)')
  })

  it('readiness is read from the store for the node\'s own scope, and no scope is never ready', () => {
    const ready = between(src, 'function sshScopeReadyForEco(scope: string | null): boolean {', '\n}\n')
    expect(ready).toContain('if (!scope) return false')
    for (const read of [
      'status: s.statusByProject[scope],',
      'hookEndpointPath: s.byProject[scope]?.hookEndpointPath,',
      'hookTunnelLost: s.hookTunnelLostByProject[scope]'
    ])
      expect(ready, read).toContain(read)
    const published = between(src, 'export function isNodeRemoteReady(nodeId: string): boolean {', '\n}\n')
    expect(published).toContain('return sshScopeReadyForEco(remoteNodes.get(nodeId)?.sshScope ?? null)')
    const since = between(src, 'export function nodeRemoteReadySince(nodeId: string): number | undefined {', '\n}\n')
    expect(since).toContain('return scope ? useSshConn.getState().readySinceByProject[scope] : undefined')
    const relay = between(src, 'export function isNodeRelay(nodeId: string): boolean {', '\n}\n')
    expect(relay).toContain('return !!remoteNodes.get(nodeId)?.relay')
  })

  it('the sweep hands the plan the nodes\' own answers, and a cooldown that is still running', () => {
    const sweep = between(canvas, 'const candidates = buildHibernationCandidates({', 'const ids = planHibernation(')
    for (const wire of [
      'isRemote: isNodeRemote,',
      'isRelay: isNodeRelay,',
      'isRemoteReady: isNodeRemoteReady,',
      'remoteReadySince: nodeRemoteReadySince,',
      'isCoolingDown: (nodeId) => (refusedUntil.get(nodeId) ?? 0) > Date.now(),'
    ])
      expect(sweep, wire).toContain(wire)
  })
})
