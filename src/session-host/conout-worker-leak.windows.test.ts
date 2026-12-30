/**
 * Real-ConPTY regression test for the session host's Worker leak (Windows only).
 *
 * node-pty 1.1.0 starts one `worker_threads` Worker per Windows terminal to drain its output and
 * does not stop it when the terminal ends, except on narrow kill paths. A long-lived session host
 * therefore kept one Worker (~11 MB and an OS thread) for every terminal it ever ran, until the
 * heap ran out and the host died with every session in it. The fix is
 * `releaseWindowsConoutWorker` (src/core/windows-conout-worker.ts), called from the pty's onExit.
 *
 * This file spawns real terminals through HostSession (the host's own spawn options), ends them
 * the three ways the host ends them, runs the same onExit step host.ts runs, and counts the
 * Workers that are still alive. It runs for the inbox ConPTY always, and for node-pty's bundled
 * ConPTY wherever that sits beside the native module node-pty loads: a developer install (the
 * staging step) and windows-latest CI, where node-pty's shipped prebuild carries it. CI therefore
 * runs both modes, on that prebuild, which does not carry this repo's native patch.
 *
 * The control case pins the node-pty behaviour that makes the fix necessary: without the release,
 * the Worker of a terminal that exited by itself is still alive afterwards. If a node-pty upgrade
 * makes that control fail, node-pty stops the worker itself and the fix can be reconsidered.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Worker } from 'worker_threads'
import * as pty from 'node-pty'
import { HostSession } from './session'
import { terminateWindowsProcessTree } from './windows-process-tree'
import { releaseWindowsConoutWorker } from '../core/windows-conout-worker'
import { windowsConptySpawnOptions } from '../core/windows-conpty-dll'

const IS_WINDOWS = process.platform === 'win32'
const PER_PATH = 4
const EXIT_TIMEOUT_MS = 15_000

type Tracked = {
  session: HostSession
  worker: Worker
  workerExited: Promise<void>
  alive: () => boolean
}

const live: HostSession[] = []

afterEach(async () => {
  // Never leave a shell behind if an assertion fails midway.
  for (const s of live.splice(0)) {
    if (!s.exited) {
      try {
        await terminateWindowsProcessTree(s.proc.pid)
      } catch {
        /* already gone */
      }
    }
    void releaseWindowsConoutWorker(s.proc)
    s.dispose()
  }
})

function spawn(args: string[], conptyDll: boolean): Tracked {
  const options = {
    shell: process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe',
    args,
    cwd: process.cwd(),
    env: { ...process.env } as Record<string, string>,
    cols: 80,
    rows: 24
  }
  // The host's own spawn, with the ConPTY flavour forced to the mode under test.
  const proc = pty.spawn(options.shell, args, {
    name: 'xterm-256color',
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
    ...(conptyDll ? { useConptyDll: true } : {})
  })
  const session = new HostSession(
    `conout-leak-${Math.random().toString(36).slice(2)}`,
    options,
    100,
    { proc }
  )
  live.push(session)
  const agent = (
    proc as unknown as {
      _agent: {
        _useConptyDll: boolean
        _conoutSocketWorker: { _worker: Worker }
      }
    }
  )._agent
  expect(agent._useConptyDll).toBe(conptyDll)
  const worker = agent._conoutSocketWorker._worker
  let exited = false
  const workerExited = new Promise<void>((resolve) =>
    worker.once('exit', () => {
      exited = true
      resolve()
    })
  )
  return { session, worker, workerExited, alive: () => !exited }
}

/** The host's onExit, reduced to the part under test: observe the exit, then release. */
function exitObserved(t: Tracked, release: boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('pty onExit never fired')), EXIT_TIMEOUT_MS)
    t.session.proc.onExit(({ exitCode }) => {
      clearTimeout(timer)
      t.session.observeProcessExit(exitCode)
      if (release) void releaseWindowsConoutWorker(t.session.proc)
      resolve()
    })
  })
}

function firstOutput(t: Tracked): Promise<void> {
  return new Promise((resolve) => {
    const sub = t.session.proc.onData(() => {
      sub.dispose()
      resolve()
    })
  })
}

async function allWorkersExited(tracked: Tracked[]): Promise<number> {
  await Promise.race([
    Promise.all(tracked.map((t) => t.workerExited)),
    new Promise((r) => setTimeout(r, EXIT_TIMEOUT_MS))
  ])
  return tracked.filter((t) => t.alive()).length
}

const modes: Array<{ name: string; dll: boolean }> = [{ name: 'inbox ConPTY', dll: false }]
if (IS_WINDOWS && windowsConptySpawnOptions().useConptyDll)
  modes.push({ name: 'bundled ConPTY', dll: true })

describe.skipIf(!IS_WINDOWS)('session host: no node-pty Worker outlives its terminal', () => {
  for (const mode of modes) {
    describe(mode.name, () => {
      it('a shell that exits by itself', async () => {
        const tracked = Array.from({ length: PER_PATH }, () =>
          spawn(['/d', '/c', 'exit 0'], mode.dll)
        )
        await Promise.all(tracked.map((t) => exitObserved(t, true)))
        expect(await allWorkersExited(tracked)).toBe(0)
      }, 60_000)

      it('a process tree ended by taskkill, then released as the host releases it', async () => {
        const tracked = Array.from({ length: PER_PATH }, () => spawn(['/d', '/k'], mode.dll))
        await Promise.all(tracked.map(firstOutput))
        const exits = tracked.map((t) => exitObserved(t, true))
        for (const t of tracked) {
          await terminateWindowsProcessTree(t.session.proc.pid)
          t.session.releaseWindowsPtyAfterExternalTreeKill()
        }
        await Promise.all(exits)
        expect(await allWorkersExited(tracked)).toBe(0)
      }, 60_000)

      it('kill() of a live shell', async () => {
        const tracked = Array.from({ length: PER_PATH }, () => spawn(['/d', '/k'], mode.dll))
        await Promise.all(tracked.map(firstOutput))
        const exits = tracked.map((t) => exitObserved(t, true))
        for (const t of tracked) t.session.proc.kill()
        await Promise.all(exits)
        expect(await allWorkersExited(tracked)).toBe(0)
      }, 60_000)

      it('control: without the release, node-pty leaves the Worker of a finished shell running', async () => {
        const t = spawn(['/d', '/c', 'exit 0'], mode.dll)
        await exitObserved(t, false)
        // Longer than node-pty's own 1 s drain interval, so a self-cleanup would have happened.
        await new Promise((r) => setTimeout(r, 2_500))
        expect(t.alive()).toBe(true)
        // ...and the release still stops it afterwards.
        await expect(releaseWindowsConoutWorker(t.session.proc)).resolves.toBe('released')
        expect(await allWorkersExited([t])).toBe(0)
      }, 60_000)
    })
  }
})
