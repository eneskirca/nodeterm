/**
 * Stop the Worker thread node-pty starts for every Windows ConPTY terminal, once that terminal
 * has exited.
 *
 * WHY: node-pty 1.1.0 drains a ConPTY's output on a `worker_threads` Worker (`ConoutConnection`,
 * lib/windowsConoutConnection.js). The worker keeps a named-pipe server listening, so it never
 * ends by itself; only `ConoutConnection.dispose()` terminates it, and node-pty reaches `dispose()`
 * on two narrow paths only: `WindowsPtyAgent.kill()` without `useConptyDll`, and `kill()` with
 * `useConptyDll` when output arrives AFTER the kill. A shell that exits by itself, a process tree
 * ended by taskkill, and a `kill()` of a quiet shell all leave the worker running. Each one holds a
 * V8 isolate and an OS thread, measured at about 11-12 MB of private memory, for the life of the
 * process. The session host lives for days and ends hundreds of terminals, so it grew past 6 GB and
 * died with "JavaScript heap out of memory" while starting the next worker, ending every terminal
 * it held.
 *
 * WHEN to call: from the pty's `onExit`. That event is node-pty's output socket closing, so no
 * output can reach the main thread through the worker any more, and terminating it loses nothing.
 * It does the same as node-pty's own `_destroySocket()` minus the 1 s drain delay, which exists
 * for a socket that is still open.
 *
 * Duck-typed on purpose: anything that is not node-pty's Windows terminal (a POSIX pty, the app's
 * `SessionHostPty` client, a test fake) answers 'absent' and nothing happens. No version pin: on a
 * node-pty that already terminated the worker, a second `terminate()` resolves at once. Never
 * throws; a refused or failed terminate answers 'failed' so the caller can log it.
 *
 * This READS node-pty's private members at run time, so a node-pty that renames them would make
 * every call answer 'absent' and the leak would return without a sound. Two guards make that loud:
 * windows-conout-worker.test.ts pins the member names against the installed node-pty on every
 * platform, and src/session-host/conout-worker-leak.windows.test.ts counts live Workers after real
 * terminals end (Windows CI).
 *
 * NOT covered: a spawn that fails after node-pty has already created the worker (the native
 * `connect` throwing "Cannot create process"). The constructor throws, so there is no pty to hand
 * to this function, and that worker stays. Only a fix inside node-pty can reach it.
 *
 * Upstream: microsoft/node-pty#1025 (open). REMOVE this file and its two call sites once the
 * installed node-pty stops the worker itself: the control case in the Windows test turns red then.
 */
export type ConoutWorkerRelease = 'released' | 'absent' | 'failed'

type ConoutConnectionShape = {
  constructor?: { name?: unknown }
  _worker?: { terminate?: unknown }
  _drainTimeout?: ReturnType<typeof setTimeout>
  _isDisposed?: unknown
}

/** One terminate per ConoutConnection, whichever exit path asks first. */
const released = new WeakMap<object, Promise<ConoutWorkerRelease>>()

function conoutOf(proc: unknown): ConoutConnectionShape | null {
  if (typeof proc !== 'object' || proc === null) return null
  const agent = (proc as { _agent?: unknown })._agent
  if (typeof agent !== 'object' || agent === null) return null
  const conout = (agent as { _conoutSocketWorker?: unknown })._conoutSocketWorker
  if (typeof conout !== 'object' || conout === null) return null
  const shape = conout as ConoutConnectionShape
  if (shape.constructor?.name !== 'ConoutConnection') return null
  if (typeof shape._worker !== 'object' || shape._worker === null) return null
  if (typeof shape._worker.terminate !== 'function') return null
  return shape
}

export function releaseWindowsConoutWorker(proc: unknown): Promise<ConoutWorkerRelease> {
  let conout: ConoutConnectionShape | null
  try {
    conout = conoutOf(proc)
  } catch {
    return Promise.resolve('absent')
  }
  if (!conout) return Promise.resolve('absent')
  const prior = released.get(conout)
  if (prior) return prior

  const run = (async (): Promise<ConoutWorkerRelease> => {
    try {
      // node-pty's own drain timer would call terminate() again a second later; cancel it.
      if (conout._drainTimeout !== undefined) {
        clearTimeout(conout._drainTimeout)
        conout._drainTimeout = undefined
      }
      conout._isDisposed = true
      const terminate = conout._worker!.terminate as () => unknown
      await terminate.call(conout._worker)
      return 'released'
    } catch {
      return 'failed'
    }
  })()
  released.set(conout, run)
  return run
}
