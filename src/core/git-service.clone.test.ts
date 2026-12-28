// The clone flow against a REAL git and a real smart-HTTP remote (`git http-backend` behind a local
// server that can hold its answers back): who may cancel a clone, who hears its progress, and that a
// cancel really ends it.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { IPC } from '../shared/ipc'
import type { GitResult } from '../shared/types'
import type { RpcErr, RpcOk } from '../shared/rpc'
import { GitService } from './git-service'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { testTmpDir } from './test-tmp'
import { genKeyPair, publicKeyToB64 } from './relay/e2ee'
import { connectRelayClient } from './relay/relay-client'
import { connectRelayHost } from './relay/relay-host'
import { scopedGuestHooks } from './relay/scoped-guest-policy'
import { transportPair } from './relay/transport-pair'

const OWNER = 7 // the host's own window
const OTHER = 9 // another attached UI
const GUEST = 1_000_001 // a relay peer (allocateRelayClientId mints from 1_000_000)

/** A smart-HTTP git remote. While `hold` is on, a request is accepted and left unanswered. */
function startRemote(reposRoot: string) {
  const sockets = new Set<Socket>()
  const waiting: Array<() => void> = []
  const state = { hold: false, seen: 0 }
  const serve = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const u = new URL(req.url ?? '/', 'http://local')
    const header = (name: string): string => String(req.headers[name] ?? '')
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: reposRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: u.pathname,
        QUERY_STRING: u.search.slice(1),
        CONTENT_TYPE: header('content-type'),
        ...(header('content-encoding') ? { HTTP_CONTENT_ENCODING: header('content-encoding') } : {}),
        ...(header('git-protocol') ? { GIT_PROTOCOL: header('git-protocol') } : {})
      },
      stdio: ['pipe', 'pipe', 'ignore']
    })
    cgi.stdin.on('error', () => {})
    req.pipe(cgi.stdin)
    let head: Buffer | null = Buffer.alloc(0)
    cgi.stdout.on('data', (d: Buffer) => {
      if (!head) return void res.write(d)
      head = Buffer.concat([head, d])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      for (const line of head.subarray(0, end).toString().split('\r\n')) {
        const at = line.indexOf(':')
        const name = line.slice(0, at)
        const value = line.slice(at + 1).trim()
        if (name.toLowerCase() === 'status') res.statusCode = parseInt(value, 10)
        else res.setHeader(name, value)
      }
      res.write(head.subarray(end + 4))
      head = null
    })
    cgi.stdout.on('end', () => res.end())
  }
  const server = http.createServer((req, res) => {
    state.seen++
    if (state.hold) waiting.push(() => serve(req, res))
    else serve(req, res)
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  return {
    state,
    listen: () => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)),
    url: (repo: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${repo}.git`,
    port: () => (server.address() as AddressInfo).port,
    /** Answer everything that was held, and stop holding. */
    release: () => {
      state.hold = false
      for (const go of waiting.splice(0)) go()
    },
    /** Hang up on everything that is still held (a test that never released). */
    hangUp: () => {
      waiting.length = 0
      for (const s of sockets) s.destroy()
    },
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

let base = ''
let remote: ReturnType<typeof startRemote>
let fake: FakePlatform
const withSender = new Set<string>()
let seq = 0

/** One request, delivered the way both shells' `dispatch` delivers it: the caller's id goes first
 *  only to a handler registered with `handleWithSender`. */
const call = (sender: number, channel: string, ...args: unknown[]): unknown =>
  withSender.has(channel) ? fake.handlers[channel](sender, ...args) : fake.handlers[channel](...args)

const clone = (sender: number, parent: string, repo = 'demo'): Promise<GitResult> =>
  call(sender, IPC.gitClone, parent, remote.url(repo)) as Promise<GitResult>

const settles = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])

/** A fresh parent folder per test: every clone of `demo` lands in its own place. */
const parentDir = (): string => {
  const dir = path.join(base, `parent-${++seq}`)
  fs.mkdirSync(dir)
  return dir
}

/** Start a clone as `sender` and wait until the remote is holding its first request. The running
 *  clone comes back in a box: an async function that returns a promise would wait for it. */
async function startHeldClone(sender: number, parent: string): Promise<{ running: Promise<GitResult> }> {
  remote.state.hold = true
  const before = remote.state.seen
  const running = clone(sender, parent)
  await vi.waitFor(() => expect(remote.state.seen).toBeGreaterThan(before), { timeout: 10_000 })
  return { running }
}

beforeAll(async () => {
  base = fs.realpathSync(testTmpDir('nt-clone-'))
  const repos = path.join(base, 'repos')
  const work = path.join(base, 'work')
  fs.mkdirSync(repos)
  fs.mkdirSync(work)
  const git = (cwd: string, ...args: string[]): void =>
    void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd })
  git(work, 'init', '-q')
  fs.writeFileSync(path.join(work, 'README.md'), 'demo\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'init')
  git(base, 'clone', '-q', '--bare', work, path.join(repos, 'demo.git'))

  remote = startRemote(repos)
  await remote.listen()
  fake = fakePlatform()
  const register = fake.handleWithSender.bind(fake)
  fake.handleWithSender = (ch, fn) => {
    withSender.add(ch)
    register(ch, fn)
  }
  initPlatform(fake)
  new GitService().registerIpc()
})

afterEach(async () => {
  // A test that left a clone running must not hold the one slot for the next test.
  remote.hangUp()
  remote.state.hold = false
  fake.sent.length = 0
  await vi.waitFor(async () => {
    const r = (await call(OWNER, IPC.gitClone, base, 'not a url')) as GitResult
    expect(r.message).not.toMatch(/already running/)
  }, { timeout: 10_000 })
})

afterAll(async () => {
  remote.hangUp()
  await remote.close()
  resetPlatformForTests()
})

describe('GitService clone', () => {
  it('clones a repository and answers with the new folder', async () => {
    const parent = parentDir()
    const r = await clone(OWNER, parent)
    expect(r).toEqual({ ok: true, message: path.join(parent, 'demo') })
    expect(fs.readFileSync(path.join(parent, 'demo', 'README.md'), 'utf8')).toBe('demo\n')
  })

  it('sends progress to the client that started the clone, and to nobody else', async () => {
    await clone(OWNER, parentDir())
    const progress = fake.sent.filter((s) => s.channel === IPC.gitCloneProgress)
    expect(progress.length).toBeGreaterThan(0)
    expect([...new Set(progress.map((s) => s.to))]).toEqual([OWNER])
  })

  it('lets the client that started a clone cancel it', async () => {
    const parent = parentDir()
    const { running } = await startHeldClone(OWNER, parent)
    await call(OWNER, IPC.gitCloneAbort)
    remote.release()
    expect(await running).toEqual({ ok: false, message: 'aborted' })
    await vi.waitFor(() => expect(fs.existsSync(path.join(parent, 'demo'))).toBe(false))
  })

  it('ignores a cancel from a client that did not start the clone', async () => {
    const parent = parentDir()
    const { running } = await startHeldClone(OWNER, parent)
    await call(OTHER, IPC.gitCloneAbort)
    remote.release()
    expect(await running).toEqual({ ok: true, message: path.join(parent, 'demo') })
  })

  it('ends a cancelled clone while the remote stays silent', async () => {
    const { running } = await startHeldClone(OWNER, parentDir())
    await call(OWNER, IPC.gitCloneAbort)
    expect(await settles(running, 3_000)).toBe(true)
    // The slot is free again: the next clone is judged on its own arguments.
    expect(await call(OWNER, IPC.gitClone, base, 'not a url')).toEqual({ ok: false, message: 'Invalid repository URL.' })
  }, 20_000)

  // `ps` and a process group are POSIX; the Windows leg ends the tree with `taskkill /t`.
  it.skipIf(process.platform === 'win32')('leaves no git process behind after a cancel', async () => {
    const { running } = await startHeldClone(OWNER, parentDir())
    const mine = (): string[] =>
      execFileSync('ps', ['-eo', 'args']).toString().split('\n').filter((l) => l.includes(`127.0.0.1:${remote.port()}/`))
    expect(mine().length).toBeGreaterThan(0)
    await call(OWNER, IPC.gitCloneAbort)
    await settles(running, 3_000)
    await vi.waitFor(() => expect(mine()).toEqual([]), { timeout: 5_000 })
  }, 20_000)

  it('does not run git at all for a clone cancelled before it started', async () => {
    remote.state.hold = true
    const before = remote.state.seen
    const parent = parentDir()
    const running = clone(OWNER, parent)
    await call(OWNER, IPC.gitCloneAbort)
    expect(await settles(running, 3_000)).toBe(true)
    expect(await running).toEqual({ ok: false, message: 'aborted' })
    // Give a git that had been started time to reach the remote: it must not have been.
    await new Promise((r) => setTimeout(r, 500))
    expect(remote.state.seen).toBe(before)
    await vi.waitFor(() => expect(fs.existsSync(path.join(parent, 'demo'))).toBe(false))
  }, 20_000)
})

// The same question asked the way a teammate asks it: through the relay host's own serve loop, with
// the scoped policy installed, into the handlers above.
describe('a Team Access guest scoped to one project', () => {
  it('cannot cancel a clone the host is running in another project', async () => {
    const alpha = path.join(base, 'alpha')
    const beta = path.join(base, 'beta')
    fs.mkdirSync(alpha)
    fs.mkdirSync(beta)
    const hooks = scopedGuestHooks('alpha', {
      projectsOfNode: () => [],
      nodeOfSession: () => undefined,
      projectCwd: (p) => (p === 'alpha' ? alpha : undefined),
      hostDataDir: path.join(base, 'appdata')
    })
    const hostKeys = genKeyPair()
    const { hostT, peerT } = transportPair()
    const frames: string[] = []
    let opened = 0
    connectRelayHost({
      url: 'ws://127.0.0.1/x', token: 't', ourKeys: hostKeys, transport: hostT, autoApprove: () => true,
      sharedProjectId: 'alpha', hooks,
      attach: {
        attach: () => GUEST,
        detach: () => {},
        dispatch: async (id, req): Promise<RpcOk | RpcErr> => ({
          t: 'res', id: req.id, ok: true, result: (await call(id, req.method, ...req.args)) ?? null
        }),
        cast: () => {}
      },
      onPeerPending: () => {}, onOpen: () => opened++, onClose: () => {}
    })
    const guest = connectRelayClient({
      url: 'ws://127.0.0.1/x', token: 't', hostKeyB64: publicKeyToB64(hostKeys.publicKey), ourKeys: genKeyPair(),
      transport: peerT, autoApprove: true, onSas: () => {}, onApproved: () => opened++,
      onFrame: (j) => frames.push(j), onPtyData: () => {}, onClose: () => {}
    })
    await vi.waitFor(() => expect(opened).toBe(2))

    const { running } = await startHeldClone(OWNER, beta)
    guest.send(JSON.stringify({ t: 'req', id: 1, method: IPC.gitCloneAbort, args: [] }))
    await vi.waitFor(() => expect(frames.some((f) => (JSON.parse(f) as { id?: number }).id === 1)).toBe(true))
    remote.release()
    expect(await running).toEqual({ ok: true, message: path.join(beta, 'demo') })
  })
})
