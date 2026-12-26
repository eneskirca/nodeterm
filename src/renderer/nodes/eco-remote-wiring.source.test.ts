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
  })
})
