// What `initSshProject` itself wires, driven through the manager it returns. Every other test here
// injects its own runner, so three things the kill debt depends on (issue #1420) could be undone
// with the suite green: what the real `ssh` runner reports for a command that never answered, what
// the in-process (Windows) runner reports for one, and where the saved host name comes from.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { IPC } from '../../shared/ipc'
import { initPlatform, resetPlatformForTests } from '../../core/platform'
import { fakePlatform } from '../../core/platform-fake'
import { pendingRemoteKillsFor, readPendingRemoteKills } from '../../core/pending-remote-kills'
import { childArgs, exitMasterArgs } from '../../core/remote-ssh/control-master'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  native: false,
  sshPath: '',
  nativeRun: null as unknown as (...args: unknown[]) => Promise<unknown>
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/nodeterm-test' },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn),
    on: () => undefined
  }
}))
vi.mock('../../core/remote-ssh/native/native-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/remote-ssh/native/native-runtime')>()),
  useNativeSsh: () => h.native,
  nativeMux: () => ({}),
  setNativePassphrasePrompt: () => undefined,
  findSshBinary: () => h.sshPath
}))
vi.mock('../../core/remote-ssh/native/native-invoke', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/remote-ssh/native/native-invoke')>()),
  runSshArgv: (...args: unknown[]) => h.nativeRun(...args)
}))

import { initSshProject } from './ssh-project'

const SERVER = { host: 'h.example.com', user: 'deploy' }
/** The same account and address behind another port: another machine as far as a debt goes. */
const SERVER_ON_2222 = { ...SERVER, port: 2222 }
const saved = {
  projectTargetInfo: (id: string) =>
    id === 'p1'
      ? { name: 'P', ssh: { server: SERVER, remoteCwd: '~' } }
      : id === 'p2'
        ? { name: 'Q', ssh: { server: SERVER_ON_2222, remoteCwd: '~' } }
        : null
} as unknown as Parameters<typeof initSshProject>[0]

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-wiring-'))
  initPlatform(fakePlatform({ userDataDir: dir }))
  h.handlers.clear()
  h.native = false
})
afterEach(async () => {
  resetPlatformForTests()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('the ssh child runner', () => {
  it.skipIf(process.platform === 'win32')(
    'reports a real exit status as it is, and a command it had to kill as neither 0 nor 1',
    async () => {
      h.sshPath = path.join(dir, 'fake-ssh')
      await fs.writeFile(h.sshPath, '#!/bin/sh\n[ "$1" = hang ] && exec sleep 20\nexit "$1"\n', { mode: 0o755 })
      const mgr = initSshProject(saved)
      expect((await mgr.sshRun(['0'])).code).toBe(0)
      expect((await mgr.sshRun(['1'])).code).toBe(1)
      expect((await mgr.sshRun(['255'])).code).toBe(255)
      expect((await mgr.sshRun(['hang'], undefined, { timeoutMs: 200 })).code).toBe(124)
      h.sshPath = path.join(dir, 'no-such-ssh')
      expect((await initSshProject(saved).sshRun(['0'])).code).toBe(124)
    }
  )
})

describe('a background child', () => {
  it.skipIf(process.platform === 'win32')(
    'waits behind interactive work on the same master, through the real runner',
    async () => {
      const order = path.join(dir, 'order')
      h.sshPath = path.join(dir, 'fake-ssh')
      // $3 is the name; a `hold` keeps its slot long enough for the other two to queue behind it.
      await fs.writeFile(
        h.sshPath,
        `#!/bin/sh\necho "$3" >> '${order}'\n[ "$3" = hold ] && sleep 0.4\nexit 0\n`,
        { mode: 0o755 }
      )
      const mgr = initSshProject(saved)
      const master = ['-o', `ControlPath=${path.join(dir, 'cm.sock')}`]
      const holds = Array.from({ length: 6 }, () => mgr.sshRun([...master, 'hold']))
      const poll = mgr.sshRun([...master, 'poll'], undefined, { background: true })
      const user = mgr.sshRun([...master, 'user'])
      await Promise.all([...holds, poll, user])
      const ran = (await fs.readFile(order, 'utf8')).trim().split('\n')
      // The poll asked first and still ran last.
      expect(ran.slice(0, 6)).toEqual(Array(6).fill('hold'))
      expect(ran.slice(6)).toEqual(['user', 'poll'])
    }
  )
})

// The router itself is unit-tested in core (overflow-master.test.ts). What only this file can show
// is that the REAL runner asks it: which control path the ssh it spawns is given, what it reports
// for a child the overflow path failed, and that ending a master ends its overflow connection.
describe.skipIf(process.platform === 'win32')('a master at the host\'s session limit', () => {
  const conn = { host: 'h.example.com', user: 'deploy' }
  const REFUSAL = 'mux_client_request_session: session request failed: Session open refused by peer'
  let P: string
  let X: string
  let log: string
  /** A fake ssh that records `<control path> <first arg> <last arg>` per run. The primary refuses
   *  every session while `full` exists; a refused child then "logs in by itself" and runs. */
  const install = async (): Promise<void> => {
    P = path.join(dir, 'cm.sock')
    X = path.join(dir, 'cm.x.sock')
    log = path.join(dir, 'log')
    h.sshPath = path.join(dir, 'fake-ssh')
    await fs.writeFile(path.join(dir, 'full'), '')
    await fs.writeFile(
      h.sshPath,
      `#!/bin/sh
cp=; last=
for a in "$@"; do
  case "$a" in ControlPath=*) cp="\${a#ControlPath=}";; esac
  last="$a"
done
echo "$cp $1 $last" >> '${log}'
if [ "$1" != -O ] && [ "$cp" = '${P}' ] && [ -e '${path.join(dir, 'full')}' ]; then echo '${REFUSAL}' >&2; fi
case "$last" in exit*) exit "\${last#exit}";; esac
echo ran
`,
      { mode: 0o755 }
    )
  }
  const ran = async (): Promise<string[]> => (await fs.readFile(log, 'utf8')).trim().split('\n')
  const child = (remote: string): string[] => childArgs(conn, P, remote)

  it('sends later exec children over the overflow control path', async () => {
    await install()
    const mgr = initSshProject(saved)
    // Refused by the master, ran by its own login: reported exactly as before.
    expect(await mgr.sshRun(child('one'))).toEqual({ code: 0, stdout: 'ran\n' })
    expect(await mgr.sshRun(child('two'))).toEqual({ code: 0, stdout: 'ran\n' })
    expect(await mgr.sshRun(child('three'), 'stdin text')).toEqual({ code: 0, stdout: 'ran\n' })
    expect(await ran()).toEqual([`${P} -o one`, `${X} -o two`, `${X} -o three`])
  })

  it('reports a child ssh failed on the overflow path as refused, and returns to the primary', async () => {
    await install()
    const mgr = initSshProject(saved)
    await mgr.sshRun(child('one'))
    expect(await mgr.sshRun(child('exit255'))).toEqual({ code: 255, stdout: '', refused: true })
    // A status of the command's own is the command's, on either path.
    expect(await mgr.sshRun(child('exit3'))).toEqual({ code: 3, stdout: '' })
    expect(await ran()).toEqual([`${P} -o one`, `${X} -o exit255`, `${P} -o exit3`])
  })

  it('does not call an ssh failure on the primary a refusal: only the host\'s own sentence is one', async () => {
    await install()
    await fs.rm(path.join(dir, 'full')) // the master has room
    const mgr = initSshProject(saved)
    expect(await mgr.sshRun(child('exit255'))).toEqual({ code: 255, stdout: '' })
  })

  it('ends the overflow connection when the master is told to exit, and starts clean after', async () => {
    await install()
    const mgr = initSshProject(saved)
    await mgr.sshRun(child('one'))
    await mgr.sshRun(child('two'))
    await mgr.sshRun(exitMasterArgs(conn, P))
    await fs.rm(path.join(dir, 'full'))
    await mgr.sshRun(child('three'))
    expect(await ran()).toEqual([
      `${P} -o one`,
      `${X} -o two`,
      `${X} -O deploy@h.example.com`,
      `${P} -O deploy@h.example.com`,
      `${P} -o three`
    ])
  })

  it('ends it on the quit path too', async () => {
    await install()
    const mgr = initSshProject(saved)
    await mgr.sshRun(child('one'))
    await mgr.sshRun(child('two'))
    const runSync = (mgr as unknown as { r: { runSync?: (args: string[]) => void } }).r.runSync
    runSync?.(exitMasterArgs(conn, P))
    expect((await ran()).slice(2)).toEqual([`${X} -O deploy@h.example.com`, `${P} -O deploy@h.example.com`])
  })

  it('leaves a host whose refused children cannot log in by themselves exactly as it was', async () => {
    await install()
    const mgr = initSshProject(saved)
    for (let i = 0; i < 3; i++) {
      expect(await mgr.sshRun(child('exit255'))).toEqual({ code: 255, stdout: '', refused: true })
    }
    expect(await ran()).toEqual(Array(3).fill(`${P} -o exit255`))
  })
})

describe('a child the host turned away', () => {
  const line = 'mux_client_request_session: session request failed: Session open refused by peer'
  it.skipIf(process.platform === 'win32')('is reported as refused, unless its own login worked', async () => {
    h.sshPath = path.join(dir, 'fake-ssh')
    await fs.writeFile(h.sshPath, `#!/bin/sh\necho '${line}' >&2\nexit "$1"\n`, { mode: 0o755 })
    const mgr = initSshProject(saved)
    expect(await mgr.sshRun(['255'])).toEqual({ code: 255, stdout: '', refused: true })
    expect(await mgr.sshRun(['0'])).toEqual({ code: 0, stdout: '' })
  })
  it('is reported as refused by the in-process runner too', async () => {
    h.native = true
    h.nativeRun = async () => ({
      code: 255,
      signal: null,
      timedOut: false,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('ssh: channel open failed: the server refused more sessions (MaxSessions)\n')
    })
    expect(await initSshProject(saved).sshRun(['x'])).toEqual({ code: 255, stdout: '', refused: true })
  })
})

describe('the in-process runner (Windows)', () => {
  const answer = (r: { code: number | null; timedOut: boolean }) => {
    h.nativeRun = async () => ({ signal: null, stdout: Buffer.from('out'), stderr: Buffer.alloc(0), ...r })
  }

  it('reports a real exit status as it is, and a command with none as neither 0 nor 1', async () => {
    h.native = true
    const mgr = initSshProject(saved)
    answer({ code: 1, timedOut: false })
    expect(await mgr.sshRun(['x'])).toEqual({ code: 1, stdout: 'out' })
    answer({ code: null, timedOut: true })
    expect((await mgr.sshRun(['x'])).code).toBe(124)
    // A channel the server closed without a status (the connection dropped under it).
    answer({ code: null, timedOut: false })
    expect((await mgr.sshRun(['x'])).code).toBe(124)
  })
})

describe('the saved host name', () => {
  it('keys a kill for a project that was never connected in this run', async () => {
    h.sshPath = '/nonexistent/ssh'
    initSshProject(saved)
    const kill = h.handlers.get(IPC.sshKillSessions)!
    await kill({}, 'p1', ['abc'])
    expect((await pendingRemoteKillsFor('deploy@h.example.com')).map((e) => e.session)).toEqual(['nt-abc'])
    await kill({}, 'unknown-project', ['def'])
    expect(await readPendingRemoteKills()).toHaveLength(1)
  })

  it('keys it by the saved PORT too, 22 when the saved endpoint names none (issue #1420)', async () => {
    h.sshPath = '/nonexistent/ssh'
    initSshProject(saved)
    const kill = h.handlers.get(IPC.sshKillSessions)!
    await kill({}, 'p1', ['abc'])
    await kill({}, 'p2', ['abc'])
    // One name, two machines: neither request replaces or answers for the other.
    expect((await readPendingRemoteKills()).map(({ session, port }) => ({ session, port }))).toEqual([
      { session: 'nt-abc', port: 22 },
      { session: 'nt-abc', port: 2222 }
    ])
    expect(await pendingRemoteKillsFor({ hostKey: 'deploy@h.example.com', port: 2222 })).toHaveLength(1)
  })
})
