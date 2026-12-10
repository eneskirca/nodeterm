/**
 * Pins for releaseWindowsConoutWorker against a fake of node-pty 1.1.0's private Windows shape.
 * The real-ConPTY proof (live Worker counts after real terminals end) is
 * src/session-host/conout-worker-leak.windows.test.ts; this file covers the decisions.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { releaseWindowsConoutWorker } from './windows-conout-worker'

class ConoutConnection {
  _worker = { terminate: vi.fn(async () => 1) }
  _drainTimeout: unknown = undefined
  _isDisposed = false
}

function fakeProc(conout: object = new ConoutConnection()): {
  _agent: { _conoutSocketWorker: object }
} {
  return { _agent: { _conoutSocketWorker: conout } }
}

describe('releaseWindowsConoutWorker', () => {
  it('terminates the worker and marks the connection disposed', async () => {
    const conout = new ConoutConnection()
    await expect(releaseWindowsConoutWorker(fakeProc(conout))).resolves.toBe('released')
    expect(conout._worker.terminate).toHaveBeenCalledTimes(1)
    expect(conout._isDisposed).toBe(true)
  })

  it('cancels node-pty’s pending drain timer so it cannot terminate a second time', async () => {
    const conout = new ConoutConnection()
    const fired = vi.fn()
    conout._drainTimeout = setTimeout(fired, 10)
    await releaseWindowsConoutWorker(fakeProc(conout))
    expect(conout._drainTimeout).toBeUndefined()
    await new Promise((r) => setTimeout(r, 30))
    expect(fired).not.toHaveBeenCalled()
  })

  it('terminates exactly once however many exit paths ask', async () => {
    const conout = new ConoutConnection()
    const proc = fakeProc(conout)
    const results = await Promise.all([
      releaseWindowsConoutWorker(proc),
      releaseWindowsConoutWorker(proc),
      releaseWindowsConoutWorker(proc)
    ])
    expect(results).toEqual(['released', 'released', 'released'])
    expect(conout._worker.terminate).toHaveBeenCalledTimes(1)
  })

  it('answers absent, touching nothing, for anything that is not node-pty’s Windows terminal', async () => {
    for (const proc of [
      undefined,
      null,
      {},
      { _agent: null },
      { _agent: {} },
      // a POSIX pty / the app's SessionHostPty client has no such agent
      { pid: 1, kill: () => {} },
      // a drifted class name
      fakeProc({
        constructor: { name: 'Other' },
        _worker: { terminate: () => {} }
      }),
      fakeProc({ _worker: { terminate: 'not a function' } })
    ]) {
      await expect(releaseWindowsConoutWorker(proc)).resolves.toBe('absent')
    }
  })

  it('answers absent rather than throwing when a getter on the shape throws', async () => {
    const proc = {
      get _agent(): never {
        throw new Error('boom')
      }
    }
    await expect(releaseWindowsConoutWorker(proc)).resolves.toBe('absent')
  })

  it('answers failed, never rejects, when terminate throws or rejects', async () => {
    const throwing = new ConoutConnection()
    throwing._worker.terminate = vi.fn(() => {
      throw new Error('sync')
    }) as never
    await expect(releaseWindowsConoutWorker(fakeProc(throwing))).resolves.toBe('failed')

    const rejecting = new ConoutConnection()
    rejecting._worker.terminate = vi.fn(async () => {
      throw new Error('async')
    })
    await expect(releaseWindowsConoutWorker(fakeProc(rejecting))).resolves.toBe('failed')
  })
})

describe('wiring: every pty exit releases the worker', () => {
  const read = (rel: string): string =>
    fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

  // The two places a node-pty process is spawned and its onExit observed. A dropped call compiles
  // and passes every other test while the leak returns, so the wiring is pinned at source level.
  it('the session host releases it inside the pty onExit handler', () => {
    const src = read('session-host/host.ts')
    const handler = src.slice(src.indexOf('session.proc.onExit(('))
    const body = handler.slice(0, handler.indexOf('\n    })\n'))
    expect(body).toContain('releaseWindowsConoutWorker(session.proc)')
  })

  it('the app releases it inside a direct pty’s onExit handler, before any early return', () => {
    const src = read('core/pty-manager.ts')
    const handler = src.slice(src.indexOf('proc.onExit(({ exitCode }) => {'))
    const release = handler.indexOf('releaseWindowsConoutWorker(proc)')
    const firstReturn = handler.indexOf('return')
    expect(release).toBeGreaterThan(-1)
    expect(release).toBeLessThan(firstReturn)
  })
})
