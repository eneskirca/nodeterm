import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { initPlatform, resetPlatformForTests, platform } from './platform'
import { fakePlatform } from './platform-fake'
import {
  drainPendingRemoteKills,
  pendingRemoteKillsFor,
  readPendingRemoteKills,
  recordPendingRemoteKill,
  settlePendingRemoteKills,
  claimPendingRemoteKill,
  requestRemoteKill,
  remoteKillOwed,
  PENDING_REMOTE_KILL_MAX
} from './pending-remote-kills'

const disk = vi.hoisted(() => ({ full: false }))
vi.mock('./fs-atomic', async (importOriginal) => {
  const real = await importOriginal<typeof import('./fs-atomic')>()
  return {
    ...real,
    writeFileAtomic: async (...args: Parameters<typeof real.writeFileAtomic>) => {
      if (disk.full) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      return real.writeFileAtomic(...args)
    }
  }
})

const HOST = 'deploy@h1.test'

describe('pending remote kills', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-prk-'))
    initPlatform(fakePlatform({ userDataDir: dir }))
  })
  afterEach(async () => {
    resetPlatformForTests()
    await fs.rm(dir, { recursive: true, force: true })
  })

  const file = (): string => path.join(platform().userDataDir, 'pending-remote-kills.json')

  it('records, reads back and settles by host', async () => {
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected', projectId: 'p1' })
    await recordPendingRemoteKill({ hostKey: 'root@h2.test', session: 'nt-b', reason: 'no-ssh' })

    expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-a'])
    await settlePendingRemoteKills(HOST, ['nt-a'])
    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    // The other host's debt is untouched — settling is scoped, not a wipe.
    expect((await readPendingRemoteKills()).map((e) => e.session)).toEqual(['nt-b'])
  })

  it('settling is scoped to ONE host even when two owe the SAME session name', async () => {
    // Not hypothetical: node ids live in the git-shared project file, so two hosts holding a
    // clone of the same canvas carry identical `nt-<id>` names. Settling by name alone would
    // forget a debt nobody paid, which is the silent leak this store exists to prevent.
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
    await recordPendingRemoteKill({ hostKey: 'root@h2.test', session: 'nt-a', reason: 'not-connected' })
    // Recording is scoped the same way: the second host's debt must not have displaced the first.
    expect(await readPendingRemoteKills()).toHaveLength(2)

    await settlePendingRemoteKills(HOST, ['nt-a'])

    expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    expect((await pendingRemoteKillsFor('root@h2.test')).map((e) => e.session)).toEqual(['nt-a'])
  })

  it('is idempotent per (host, session): a re-delete refreshes rather than stacks', async () => {
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'delivery-failed' })
    const owed = await pendingRemoteKillsFor(HOST)
    expect(owed).toHaveLength(1)
    expect(owed[0].reason).toBe('delivery-failed')
  })

  it('serializes concurrent records — a multi-select delete loses none', async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        recordPendingRemoteKill({ hostKey: HOST, session: `nt-${i}`, reason: 'not-connected' })
      )
    )
    expect(await pendingRemoteKillsFor(HOST)).toHaveLength(12)
  })

  it('caps the file, dropping the oldest', async () => {
    for (let i = 0; i < PENDING_REMOTE_KILL_MAX + 5; i++)
      await recordPendingRemoteKill({ hostKey: HOST, session: `nt-${i}`, reason: 'not-connected' })
    const all = await readPendingRemoteKills()
    expect(all).toHaveLength(PENDING_REMOTE_KILL_MAX)
    expect(all[0].session).toBe('nt-5')
  })

  it('a corrupt file yields no debts instead of throwing into a delete', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    expect(await readPendingRemoteKills()).toEqual([])
    // …and the next record repairs it.
    await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'no-ssh' })
    expect(await pendingRemoteKillsFor(HOST)).toHaveLength(1)
  })

  it('drops entries that are not shaped like a debt (hand-edited file)', async () => {
    await fs.writeFile(
      file(),
      JSON.stringify([{ hostKey: HOST, session: 'nt-a', at: 1 }, { hostKey: HOST }, null, 7]),
      'utf8'
    )
    expect((await readPendingRemoteKills()).map((e) => e.session)).toEqual(['nt-a'])
  })

  describe('drain', () => {
    beforeEach(async () => {
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-b', reason: 'not-connected' })
      await recordPendingRemoteKill({ hostKey: 'root@h2.test', session: 'nt-c', reason: 'no-ssh' })
    })

    it('settles only what the killer PROVED gone, and only on this host', async () => {
      const seen: string[] = []
      const r = await drainPendingRemoteKills(HOST, async (session) => {
        seen.push(session)
        return session === 'nt-a'
      })
      expect(seen).toEqual(['nt-a', 'nt-b'])
      expect(r).toEqual({ settled: ['nt-a'], owed: 2 })
      // 'nt-b' is still owed: a kill that could not be confirmed is never evidence of absence.
      expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-b'])
      expect((await pendingRemoteKillsFor('root@h2.test')).map((e) => e.session)).toEqual(['nt-c'])
    })

    it('a throwing killer settles nothing and never rejects', async () => {
      const r = await drainPendingRemoteKills(HOST, async () => {
        throw new Error('master died again')
      })
      expect(r.settled).toEqual([])
      expect(await pendingRemoteKillsFor(HOST)).toHaveLength(2)
    })

    it('does nothing at all for a host that owes nothing', async () => {
      let calls = 0
      const r = await drainPendingRemoteKills('nobody@h9.test', async () => {
        calls++
        return true
      })
      expect(calls).toBe(0)
      expect(r).toEqual({ settled: [], owed: 0 })
    })
  })

  // Issue #1420. A debt says "kill this NAME whenever you next can", which stays true only while
  // nothing on this machine runs under that name. "Close project and end its sessions" keeps the
  // nodes, an undo brings a deleted node back, and both respawn `nt-<id>` on the next open — so a
  // payment that lands afterwards ends live work, long after the action that queued it.
  describe('a debt never outlives a respawn of its own name', () => {
    beforeEach(async () => {
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-b', reason: 'not-connected' })
    })

    it('a spawn pays what is owed for its own name, on its own host, before it starts', async () => {
      await recordPendingRemoteKill({ hostKey: 'root@h2.test', session: 'nt-a', reason: 'no-ssh' })
      const killed: string[] = []

      const outcome = await claimPendingRemoteKill(HOST, 'nt-a', async (session) => {
        killed.push(session)
        return true
      })

      expect(outcome).toBe('paid')
      expect(killed).toEqual(['nt-a'])
      expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-b'])
      // The same name on another machine is another session: its debt stands.
      expect((await pendingRemoteKillsFor('root@h2.test')).map((e) => e.session)).toEqual(['nt-a'])
    })

    it('a host that gives no answer VOIDS the debt: it is dropped now, never paid later', async () => {
      // Keeping it would be the bug: the node is about to run under this name again, and the next
      // connect would kill it.
      for (const kill of [
        async (): Promise<boolean> => false,
        async (): Promise<boolean> => {
          throw new Error('master died')
        }
      ]) {
        await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
        expect(await claimPendingRemoteKill(HOST, 'nt-a', kill)).toBe('voided')
        expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-b'])
      }
    })

    it('costs nothing when nothing is owed for that name', async () => {
      let calls = 0
      const outcome = await claimPendingRemoteKill(HOST, 'nt-zzz', async () => {
        calls++
        return true
      })
      expect(outcome).toBe('none')
      expect(calls).toBe(0)
      expect(await pendingRemoteKillsFor(HOST)).toHaveLength(2)
    })

    it('a drain that already listed the debt does not pay it after the spawn claimed it', async () => {
      const drained: string[] = []
      const claimed: string[] = []
      let spawn: Promise<unknown> | undefined
      const r = await drainPendingRemoteKills(HOST, async (session) => {
        drained.push(session)
        // While `nt-a` is being paid, the node behind `nt-b` comes back and claims its name.
        if (session === 'nt-a')
          spawn = claimPendingRemoteKill(HOST, 'nt-b', async (name) => {
            claimed.push(name)
            return true
          })
        await spawn
        return true
      })

      // One kill per session, and the drain's stale list never reaches `nt-b` a second time —
      // that second kill is the one that would land on the session the spawn just started.
      expect(drained).toEqual(['nt-a'])
      expect(claimed).toEqual(['nt-b'])
      expect(r.settled).toEqual(['nt-a'])
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    })

    it('a spawn that arrives while its own name is being paid joins that payment', async () => {
      // Otherwise `new-session -A` and `kill-session` race on the host, and the loser is a node
      // that attached to the old session a moment before it died.
      const order: string[] = []
      let release!: () => void
      const onTheWire = new Promise<void>((resolve) => (release = resolve))
      let started!: () => void
      const killStarted = new Promise<void>((resolve) => (started = resolve))

      const drain = drainPendingRemoteKills(HOST, async (session) => {
        if (session !== 'nt-a') return false
        started()
        await onTheWire
        order.push('killed nt-a')
        return true
      })
      await killStarted
      expect(await remoteKillOwed(HOST, 'nt-a')).toBe(true)
      let secondKill = 0
      const spawn = claimPendingRemoteKill(HOST, 'nt-a', async () => {
        secondKill++
        return true
      }).then((outcome) => {
        order.push('spawn nt-a')
        return outcome
      })
      release()

      expect(await spawn).toBe('paid')
      await drain
      expect(secondKill).toBe(0)
      expect(order).toEqual(['killed nt-a', 'spawn nt-a'])
    })

    it('a second drain of the same host joins the payment in flight instead of killing twice', async () => {
      // Two projects on one host reconnect together, and each connect drains the host.
      const killed: string[] = []
      const kill = async (session: string): Promise<boolean> => {
        killed.push(session)
        await new Promise((resolve) => setTimeout(resolve, 5))
        return true
      }
      await Promise.all([drainPendingRemoteKills(HOST, kill), drainPendingRemoteKills(HOST, kill)])
      expect(killed.sort()).toEqual(['nt-a', 'nt-b'])
      expect(await pendingRemoteKillsFor(HOST)).toEqual([])
    })

    it('a spawn right after a drain paid its name still learns the session is gone', async () => {
      // The spawn decides warm-or-cold from a session list cached for about a second. A list read
      // just before the drain's kill landed still shows the name; told "warm", the node types no
      // resume line into what is in fact a brand-new shell.
      await drainPendingRemoteKills(HOST, async () => true)
      let calls = 0
      const kill = async (): Promise<boolean> => {
        calls++
        return true
      }

      expect(await claimPendingRemoteKill(HOST, 'nt-a', kill)).toBe('paid')
      // Consumed by the first spawn that asked: the next one is an ordinary spawn.
      expect(await claimPendingRemoteKill(HOST, 'nt-a', kill)).toBe('none')
      // Nothing was owed any more, so nothing was killed a second time.
      expect(calls).toBe(0)
    })

    it('says whether a name is owed, per host', async () => {
      expect(await remoteKillOwed(HOST, 'nt-a')).toBe(true)
      expect(await remoteKillOwed('root@h2.test', 'nt-a')).toBe(false)
      expect(await remoteKillOwed(HOST, 'nt-zzz')).toBe(false)
    })
  })

  describe('a kill the host refused to carry', () => {
    const debt = { reason: 'delivery-failed' as const }

    it('keeps the request and tells the respawn not to start', async () => {
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => 'refused')).toBe('refused')
      expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-a'])
      expect(await drainPendingRemoteKills(HOST, async () => 'refused')).toEqual({ settled: [], owed: 1 })
      expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => true)).toBe('paid')
    })

    it('counts the same when the respawn only waited for somebody else to send it', async () => {
      const sent = requestRemoteKill(HOST, 'nt-a', debt, async () => {
        await new Promise((r) => setTimeout(r, 20))
        return 'refused'
      })
      const own = vi.fn(async () => true)
      expect(await claimPendingRemoteKill(HOST, 'nt-a', own)).toBe('refused')
      expect(await sent).toBe('refused')
      expect(own).not.toHaveBeenCalled()
      expect((await pendingRemoteKillsFor(HOST)).map((e) => e.session)).toEqual(['nt-a'])
    })

    it('a kill that was never to be owed does not hold its node back', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const sent = requestRemoteKill(HOST, 'nt-a', null, async () => {
        await new Promise((r) => setTimeout(r, 20))
        return 'refused'
      })
      expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => true)).toBe('voided')
      await sent
    })
  })

  describe('the list cannot be rewritten (a full disk) while a respawn settles its name', () => {
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    })
    afterEach(() => {
      disk.full = false
      vi.restoreAllMocks()
    })
    const laterConnectKills = async (): Promise<string[]> => {
      const killed: string[] = []
      await drainPendingRemoteKills(HOST, async (s) => (killed.push(s), true))
      return killed
    }

    it.each([
      [true, 'paid'],
      [false, 'voided']
    ] as const)('kill answered %s: the outcome is %s, and no later connect ends the new session', async (answer, outcome) => {
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      disk.full = true
      expect(await claimPendingRemoteKill(HOST, 'nt-a', async () => answer)).toBe(outcome)
      expect(await laterConnectKills()).toEqual([])
      disk.full = false
      expect(await laterConnectKills()).toEqual([])
      // The next write that works drops it from the file too, so a restart does not bring it back.
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-b', reason: 'not-connected' })
      const onDisk = JSON.parse(await fs.readFile(file(), 'utf8')) as { session: string }[]
      expect(onDisk.map((e) => e.session)).toEqual(['nt-b'])
    })

    it('a NEW request for that name is not skipped with the old one', async () => {
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      disk.full = true
      await claimPendingRemoteKill(HOST, 'nt-a', async () => true)
      await recordPendingRemoteKill({ hostKey: HOST, session: 'nt-a', reason: 'not-connected' })
      disk.full = false
      expect(await laterConnectKills()).toEqual(['nt-a'])
    })
  })
})
