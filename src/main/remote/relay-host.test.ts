// The merge gate for Stage 4c Task 5 (docs/remote-sessions.md): a bridged relay peer is a
// FIRST-CLASS CorePlatform client of this desktop's core.
//
// Nothing is faked here except the electron shell boundary (electron + ./main-window, mocked exactly
// as platform-electron.test.ts / peer-integration.test.ts do) and the relay WIRE (an in-process
// RelayTransport pair — the same fake relay-trust.test.ts drives). The E2EE handshake, the tunnel,
// the trust gate, electronPlatform, the peer registry (with the real Stage-2 UiSinkRegistry
// backpressure), the presence hub and the canvas reflector are all the REAL, wired objects.
//
// OBLIGATION 2 (the merge gate, first test below): the peer sink's bufferedAmount() must report the
// RELAY SOCKET's real buffered bytes. Stage 2's per-client backpressure and the 8 MB WS_DROP_WATER
// drop-and-redraw ceiling key on that ONE number. A sink that returns a constant 0 passes every
// other test in this file and silently disables the ceiling: a slow peer then queues pty output
// without bound, nothing pauses the pty or drops its backlog, and the HOST'S MEMORY GROWS UNTIL THE
// PROCESS DIES.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h: {
  handlers: Record<string, (...a: any[]) => unknown>
  sent: Array<{ id?: number; channel: string; args: any[] }>
  clientIds: number[]
} = { handlers: {}, sent: [], clientIds: [] }

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/ud', getVersion: () => '9.9.9', isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (...a: any[]) => unknown) => {
      h.handlers[ch] = fn
    },
    on: (ch: string, fn: (...a: any[]) => void) => {
      h.handlers[ch] = fn
    }
  },
  webContents: {
    fromId: (id: number) =>
      id === 1
        ? {
            isDestroyed: () => false,
            send: (ch: string, ...args: any[]) => h.sent.push({ id, channel: ch, args })
          }
        : undefined
  },
  shell: { openExternal: vi.fn(async () => {}) }
}))

vi.mock('../main-window', () => ({
  sendToMain: (ch: string, ...args: any[]) => h.sent.push({ channel: ch, args }),
  mainWindowClientIds: () => h.clientIds
}))

// The on-disk pin store, in memory (relay-trust's default load/save path).
import { emptyApprovedDevices, type ApprovedDevices } from './approved-devices-core'
let disk: ApprovedDevices = emptyApprovedDevices()
// Per-role pin stores (approved-devices.ts), in memory. The 'guest' store — the one this module
// must write — is `disk`; every other role lives in `otherPins`, so a pin landing in the WRONG
// store is visible to the assertions instead of indistinguishable from the right one.
const otherPins: Record<string, ApprovedDevices> = {}
vi.mock('./approved-devices', () => {
  const mem = (role: string) => {
    const get = (): ApprovedDevices => (role === 'guest' ? disk : (otherPins[role] ??= { pubkeys: [] }))
    const set = (s: ApprovedDevices): void => {
      if (role === 'guest') disk = s
      else otherPins[role] = s
    }
    return {
      load: async () => get(),
      save: async (s: ApprovedDevices) => set(s),
      update: role === 'guest' ? async (u: (s: ApprovedDevices) => ApprovedDevices) => set(u(get())) : async (u: (s: ApprovedDevices) => ApprovedDevices) => set(u(get()))
    }
  }
  const stores: Record<string, ReturnType<typeof mem>> = { phone: mem('phone'), guest: mem('guest'), joinedHost: mem('joinedHost') }
  return {
    PIN_ROLES: ['phone', 'guest', 'joinedHost'],
    phonePins: stores.phone,
    guestPins: stores.guest,
    joinedHostPins: stores.joinedHost,
    pinStore: (r: string) => stores[r],
    retireLegacyPinFile: async () => 0
  }
})

import { connectRelayHost, killRelayHostsByPeerKey, type RelayHostSession } from './relay-host'
import { revokePeerKey } from './peer-revoke'
import { connectRelay, type RelayTransport } from './relay-socket'
import { createTrustGate, type TrustGate } from './relay-trust'
import { genKeyPair, publicKeyToB64 } from './e2ee'
import { electronPlatform, type ElectronPlatform } from '../platform-electron'
import { peerRegistry, unregisterPeerSink, wirePeerRegistry } from '../peer-registry'
import { presenceHub } from '../../core/presence/hub'
import { initCanvasSync } from '../../core/canvas-sync'
import { initPlatform, resetPlatformForTests } from '../../core/platform'
import { IPC } from '../../shared/ipc'
import { join } from 'node:path'
import { testTmpDir } from '../../core/test-tmp'
import type { ScopedGuestDeps } from '../../core/relay/scoped-guest-policy'
import { wholeWorkspacePeers } from '../../core/relay/whole-workspace-peers'
import { decodePtyData, E_UNAUTHORIZED } from '../../shared/rpc'

const decoder = new TextDecoder()

/** Everything the boot wiring feeds the registry (index.ts wires the real PtyManager here). */
let flow: Array<{ id: number; sid: string; resume: boolean; owner: string }> = []
let gone: number[] = []
let capture = 'CURRENT SCREEN'
let platform: ElectronPlatform

/**
 * A host session bridged to a REAL peer relay socket over an in-process transport pair. `buffered`
 * is the host transport's ws.bufferedAmount — the number the sink must surface.
 */
/** The shared project's folder in the scoped tests (a real directory: the policy realpaths it). */
// testTmpDir: removed when this file finishes (a bare mkdtemp here outlived every run — #1044's guard).
const SHARED_ROOT = testTmpDir('relay-host-scope-')
/** A scope where every node belongs to the shared project `proj-1`, rooted at SHARED_ROOT. */
const testScope = (): ScopedGuestDeps => ({
  projectsOfNode: () => ['proj-1'],
  nodeOfSession: () => undefined,
  projectCwd: (p) => (p === 'proj-1' ? SHARED_ROOT : undefined),
  hostDataDir: join(SHARED_ROOT, '..', 'no-such-app-data')
})

function openHostAgainstFakeRelay(opts?: {
  bufferedAmount?: () => number
  sharedProjectId?: string
}): {
  session: RelayHostSession
  peerKeyB64: string
  textFrames: string[]
  binaryFrames: Uint8Array[]
  resyncs: string[]
  pending: RelayHostSession[]
  opens: RelayHostSession[]
  closes: () => number
  peerSendsTunnelText: (json: string) => void
  /** The relay drops the socket under the host (what a vanished peer looks like). */
  dropSocket: () => void
  /** Both humans press Confirm; resolves once the peer is a platform client. */
  openMutually: () => Promise<void>
} {
  const hostKeys = genKeyPair()
  const peerKeys = genKeyPair()
  const bufferedAmount = opts?.bufferedAmount ?? ((): number => 0)

  let hostOnMsg: ((d: unknown) => void) | null = null
  let peerOnMsg: ((d: unknown) => void) | null = null
  let hostOnClose: (() => void) | null = null
  let peerOnClose: (() => void) | null = null

  const hostT: RelayTransport = {
    get bufferedAmount() {
      return bufferedAmount()
    },
    send: (d) => peerOnMsg?.(d),
    close: () => peerOnClose?.(),
    onMessage: (cb) => {
      hostOnMsg = cb
    },
    onClose: (cb) => {
      hostOnClose = cb
    }
  }
  const peerT: RelayTransport = {
    bufferedAmount: 0,
    send: (d) => hostOnMsg?.(d),
    close: () => hostOnClose?.(),
    onMessage: (cb) => {
      peerOnMsg = cb
    },
    onClose: (cb) => {
      peerOnClose = cb
    }
  }

  const pending: RelayHostSession[] = []
  const opens: RelayHostSession[] = []
  let closes = 0

  // The host FIRST: it waits passively for the peer's e2ee_hello.
  const session = connectRelayHost({
    url: 'wss://relay.example',
    token: 'tok',
    ourKeys: hostKeys,
    platform,
    transport: hostT,
    sharedProjectId: opts?.sharedProjectId,
    scope: opts?.sharedProjectId ? testScope() : undefined,
    onPeerPending: (s) => pending.push(s),
    onOpen: (s) => opens.push(s),
    onClose: () => {
      closes++
    }
  })

  const textFrames: string[] = []
  const binaryFrames: Uint8Array[] = []
  const resyncs: string[] = []
  let peerGate: TrustGate | null = null
  let peerStore: ApprovedDevices = emptyApprovedDevices()

  const peerSocket = connectRelay({
    url: 'wss://relay.example',
    token: 'tok',
    role: 'client',
    ourKeys: peerKeys,
    theirPubB64: publicKeyToB64(hostKeys.publicKey),
    transport: peerT,
    onReady: () => {},
    onRpc: () => {},
    onFrame: () => {},
    onClose: () => {},
    onTunnel: (kind, payload) => {
      if (kind === 'binary') {
        binaryFrames.push(payload)
        return
      }
      const json = decoder.decode(payload)
      if (peerGate?.onTunnelText(json)) return // the host's own trust confirm
      textFrames.push(json)
      const m = JSON.parse(json)
      if (m.t === 'ev' && String(m.channel).startsWith('pty:resync:')) resyncs.push(String(m.args[0]))
    }
  })

  peerGate = createTrustGate({
    role: 'guest',
    peerKeyB64: peerSocket.peerPublicKeyB64()!,
    sessionId: 'peer-side',
    sas: () => peerSocket.sas(),
    sendConfirm: (json) => peerSocket.sendTunnelText(json),
    onOpen: () => {},
    load: async () => peerStore,
    save: async (s) => {
      peerStore = s
    }
  })

  return {
    session,
    peerKeyB64: publicKeyToB64(peerKeys.publicKey),
    textFrames,
    binaryFrames,
    resyncs,
    pending,
    opens,
    closes: () => closes,
    peerSendsTunnelText: (json) => {
      peerSocket.sendTunnelText(json)
    },
    dropSocket: () => hostOnClose?.(),
    openMutually: async () => {
      session.confirm() // this human
      peerGate!.confirmHere() // the other human, over the ENCRYPTED tunnel
      await vi.waitFor(() => expect(session.clientId()).not.toBeNull())
    }
  }
}

beforeEach(() => {
  h.handlers = {}
  h.sent = []
  h.clientIds = [1] // the main window (a webContents client)
  disk = emptyApprovedDevices()
  for (const k of Object.keys(otherPins)) delete otherPins[k]
  flow = []
  gone = []
  capture = 'CURRENT SCREEN'
  platform = electronPlatform()
  initPlatform(platform)
  // The BOOT wiring (src/main/index.ts:120) — wired once, with the real PtyManager in production.
  wirePeerRegistry({
    setFlow: (id, sid, resume, owner) => flow.push({ id, sid, resume, owner }),
    captureForResync: async () => capture,
    onPeerGone: (id) => gone.push(id)
  })
  presenceHub.registerIpc()
  initCanvasSync()
})

afterEach(() => {
  for (const id of peerRegistry().ids()) unregisterPeerSink(id)
  for (const pe of presenceHub.peers()) presenceHub.leave(pe.clientId)
  resetPlatformForTests()
})

describe('relay host — obligation 2: the sink reports the relay socket’s REAL buffered bytes', () => {
  it('a slow peer trips the 8 MB ceiling and is dropped-and-redrawn, stalling neither a fast peer nor the desktop window', async () => {
    const slowBytes = { n: 0 }
    const slow = openHostAgainstFakeRelay({ bufferedAmount: () => slowBytes.n })
    await slow.openMutually()
    const fast = openHostAgainstFakeRelay() // a healthy link: nothing ever queues
    await fast.openMutually()

    const slowId = slow.session.clientId()!
    const fastId = fast.session.clientId()!

    // 1. pty output reaches the peer as a BINARY rpc.ts frame, over the E2EE tunnel.
    platform.sendTo(slowId, IPC.ptyData('s1'), 'hello')
    expect(decodePtyData(slow.binaryFrames[0])).toEqual({ sessionId: 's1', data: 'hello' })

    // 2. Past WS_DROP_WATER (8 MB) the chunk is DROPPED — bounded memory, not an unbounded backlog.
    //    This can ONLY happen if the sink surfaced the socket's real buffered bytes.
    slowBytes.n = 9_000_000
    platform.sendTo(slowId, IPC.ptyData('s1'), 'flood')
    expect(slow.binaryFrames).toHaveLength(1)

    // 3. The drowning peer stalls nobody: the fast peer and the desktop's own window keep streaming,
    //    and the SHARED pty is never paused for the dropped peer.
    platform.sendTo(fastId, IPC.ptyData('s1'), 'chunk')
    platform.sendTo(1, IPC.ptyData('s1'), 'chunk')
    expect(fast.binaryFrames).toHaveLength(1)
    expect(decodePtyData(fast.binaryFrames[0])).toEqual({ sessionId: 's1', data: 'chunk' })
    expect(h.sent.filter((x) => x.id === 1 && x.channel === IPC.ptyData('s1'))).toHaveLength(1)
    expect(flow).toEqual([])

    // 4. The socket drains → the peer is redrawn from tmux exactly once (current screen, not a
    //    replay of the 8 MB it missed).
    slowBytes.n = 1_000
    await vi.waitFor(() => expect(slow.resyncs).toEqual(['CURRENT SCREEN']))
    expect(fast.binaryFrames).toHaveLength(1) // untouched throughout
  })

  it('pauses the shared pty at the high-water mark and resumes below low, under the socket owner', async () => {
    const bytes = { n: 0 }
    const s = openHostAgainstFakeRelay({ bufferedAmount: () => bytes.n })
    await s.openMutually()
    const id = s.session.clientId()!

    bytes.n = 1_500_000 // above WS_HIGH_WATER (1 MB), below the drop ceiling
    platform.sendTo(id, IPC.ptyData('s1'), 'chunk')
    expect(flow).toEqual([{ id, sid: 's1', resume: false, owner: 'socket' }])

    bytes.n = 100_000 // drained below WS_LOW_WATER
    platform.sendTo(id, IPC.ptyData('s1'), 'chunk')
    expect(flow).toEqual([
      { id, sid: 's1', resume: false, owner: 'socket' },
      { id, sid: 's1', resume: true, owner: 'socket' }
    ])
  })
})

describe('relay host — presence, canvas and RPC reach a bridged peer', () => {
  it('an open peer joins presence and receives presence:sync + a seq-stamped canvas:mut', async () => {
    presenceHub.join(1, 'desktop') // the desktop's own window
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!

    const frames = s.textFrames.map((j) => JSON.parse(j))
    const sync = frames.find((m) => m.channel === IPC.presenceSync)
    expect(sync).toBeTruthy()
    expect(sync.args[0].some((pe: any) => pe.clientId === 1)).toBe(true) // not blind: it sees the host
    // A peer desktop is a 'desktop' peer, and the host sees it join.
    expect(presenceHub.peers().find((pe) => pe.clientId === id)?.kind).toBe('desktop')

    // The canvas reflector fans a host-side mutation out to the peer, seq-stamped.
    s.textFrames.length = 0
    h.handlers[IPC.canvasMut](
      { sender: { id: 1 } },
      'proj',
      { op: 'upsert', node: { id: 'n1', position: { x: 0, y: 0 } }, seq: 999 }
    )
    const mut = s.textFrames.map((j) => JSON.parse(j)).find((m) => m.channel === IPC.canvasMut)
    expect(mut).toBeTruthy()
    expect(mut.args[1].seq).toBe(1)
  })

  it('a peer RPC reaches the core and its response goes back over the tunnel', async () => {
    platform.handle('fs:list', async (dir: string) => [`${dir}/a.ts`])
    const s = openHostAgainstFakeRelay()
    await s.openMutually()

    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 1, method: 'fs:list', args: ['/w'] }))
    await vi.waitFor(() =>
      expect(JSON.parse(s.textFrames.at(-1)!)).toMatchObject({
        t: 'res',
        id: 1,
        ok: true,
        result: ['/w/a.ts']
      })
    )
  })

  it('a peer CAST is attributed to the peer clientId', async () => {
    const casts: Array<[number, string]> = []
    platform.onWithSender('pty:write', (clientId: number, data: string) => casts.push([clientId, data]))
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!

    s.peerSendsTunnelText(JSON.stringify({ t: 'cast', method: 'pty:write', args: ['ls\r'] }))
    await vi.waitFor(() => expect(casts).toEqual([[id, 'ls\r']]))
  })
})

describe('relay host — workspace:load is scoped to the shared project', () => {
  const threeProjectWorkspace = () => ({
    version: 2,
    activeProjectId: 'proj-0',
    projects: [
      { id: 'proj-0', name: 'zero', color: '#000', nodes: [], viewport: { x: 0, y: 0, zoom: 1 } },
      { id: 'proj-1', name: 'one', color: '#111', nodes: [], viewport: { x: 0, y: 0, zoom: 1 } },
      { id: 'proj-2', name: 'two', color: '#222', nodes: [], viewport: { x: 0, y: 0, zoom: 1 } }
    ]
  })

  it('returns ONLY the shared project (activeProjectId retargeted) over a scoped session', async () => {
    platform.handle(IPC.workspaceLoad, async () => threeProjectWorkspace())
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()

    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 7, method: IPC.workspaceLoad, args: [] }))
    await vi.waitFor(() => {
      const res = JSON.parse(s.textFrames.at(-1)!)
      expect(res).toMatchObject({ t: 'res', id: 7, ok: true })
      expect(res.result.projects.map((p: any) => p.id)).toEqual(['proj-1'])
      expect(res.result.activeProjectId).toBe('proj-1')
    })
  })

  it('leaves a NON-workspace method (git:status) untouched on a scoped session', async () => {
    platform.handle(IPC.gitStatus, async () => ({ branch: 'main', files: [] }))
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()

    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 8, method: IPC.gitStatus, args: [SHARED_ROOT] }))
    await vi.waitFor(() =>
      expect(JSON.parse(s.textFrames.at(-1)!)).toMatchObject({
        t: 'res',
        id: 8,
        ok: true,
        result: { branch: 'main', files: [] }
      })
    )
  })

  it('with NO sharedProjectId returns the FULL workspace unchanged', async () => {
    platform.handle(IPC.workspaceLoad, async () => threeProjectWorkspace())
    const s = openHostAgainstFakeRelay() // unscoped — legacy behaviour
    await s.openMutually()

    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 9, method: IPC.workspaceLoad, args: [] }))
    await vi.waitFor(() => {
      const res = JSON.parse(s.textFrames.at(-1)!)
      expect(res).toMatchObject({ t: 'res', id: 9, ok: true })
      expect(res.result.projects.map((p: any) => p.id)).toEqual(['proj-0', 'proj-1', 'proj-2'])
      expect(res.result.activeProjectId).toBe('proj-0')
    })
  })
})

describe('relay host — GitHub issue RPCs are scoped to the shared project', () => {
  it('rejects every cross-project request before a GitHub handler can run', async () => {
    const reached: string[] = []
    const methods: Array<[string, unknown[]]> = [
      [IPC.githubIssuesSubscribe, [{ projectId: 'proj-2' }]],
      [IPC.githubIssuesQuery, [{ projectId: 'proj-2', columnId: null, pageSize: 50 }]],
      [IPC.githubIssuesRefresh, ['proj-2', true]],
      [IPC.githubIssuesMove, [{ projectId: 'proj-2', issueNumber: 7, toColumnId: null,
        expectedUpdatedAt: '2026-08-09T00:00:00Z' }]],
      [IPC.githubIssuesCreateLabels, ['proj-2']],
      [IPC.githubIssuesClearCache, ['proj-2']]
    ]
    for (const [method] of methods) platform.handle(method, async () => { reached.push(method) })
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()

    for (let index = 0; index < methods.length; index++) {
      const [method, args] = methods[index]
      s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 100 + index, method, args }))
    }

    await vi.waitFor(() => expect(s.textFrames.filter((frame) => {
      const message = JSON.parse(frame)
      return message.t === 'res' && message.id >= 100
    })).toHaveLength(methods.length))
    const responses = s.textFrames.map((frame) => JSON.parse(frame))
      .filter((message) => message.t === 'res' && message.id >= 100)
    // Refused by the scoped-guest policy (E_ROLE) before the class jail (E_FORBIDDEN) is reached;
    // either way nothing is dispatched.
    expect(responses.every((response) =>
      response.ok === false && ['E_FORBIDDEN', 'E_ROLE'].includes(response.error.code))).toBe(true)
    expect(reached).toEqual([])
  })

  it('drops cross-project unsubscribe casts but permits the shared project', async () => {
    const calls: Array<[number, string]> = []
    platform.onWithSender(IPC.githubIssuesUnsubscribe, (uiId, projectId) => calls.push([uiId, projectId]))
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    const uiId = s.session.clientId()!

    s.peerSendsTunnelText(JSON.stringify({
      t: 'cast', method: IPC.githubIssuesUnsubscribe, args: ['proj-2']
    }))
    s.peerSendsTunnelText(JSON.stringify({
      t: 'cast', method: IPC.githubIssuesUnsubscribe, args: ['proj-1']
    }))

    await vi.waitFor(() => expect(calls).toEqual([[uiId, 'proj-1']]))
  })
})

describe('relay host — project-scoped channel CLASSES fail closed', () => {
  // The jail used to be a per-feature switch whose default arm passed anything it did not list. It
  // is now keyed on channel class (relay-project-scope.ts), so the phone board verbs — label edits
  // included — and any future verb in a scoped class are judged by the shared project.
  const collect = async (s: ReturnType<typeof openHostAgainstFakeRelay>, id: number) => {
    await vi.waitFor(() => expect(s.textFrames.some((f) => JSON.parse(f).id === id)).toBe(true))
    return s.textFrames.map((f) => JSON.parse(f)).find((m) => m.id === id)
  }

  it('refuses a label edit naming another project before any handler runs', async () => {
    const reached: unknown[] = []
    platform.handle('projects.editCardLabels', async (...args: unknown[]) => { reached.push(args) })
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({
      t: 'req', id: 301, method: 'projects.editCardLabels',
      args: [{ projectId: 'proj-2', nodeId: 'n', add: ['klbl-x'] }]
    }))
    const res = await collect(s, 301)
    expect(res).toMatchObject({ ok: false })
    expect(reached).toEqual([])
  })

  it('refuses an UNLISTED method in a scoped class even when it names the shared project', async () => {
    const reached: string[] = []
    platform.handle('githubIssues:future-verb', async () => { reached.push('gh') })
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 302, method: 'githubIssues:future-verb', args: ['proj-1'] }))
    expect(await collect(s, 302)).toMatchObject({ ok: false })
    expect(reached).toEqual([])
  })

  it('lets the shared project through to dispatch', async () => {
    const reached: unknown[] = []
    platform.handle(IPC.githubIssuesRefresh, async (...args: unknown[]) => { reached.push(args); return 'ok' })
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({
      t: 'req', id: 303, method: IPC.githubIssuesRefresh, args: ['proj-1', false]
    }))
    expect(await collect(s, 303)).toMatchObject({ ok: true })
    expect(reached).toHaveLength(1)
  })

  it('an unscoped session is unaffected (legacy behaviour)', async () => {
    const reached: string[] = []
    platform.handle('githubIssues:future-verb', async () => { reached.push('gh'); return 1 })
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 304, method: 'githubIssues:future-verb', args: ['proj-2'] }))
    expect(await collect(s, 304)).toMatchObject({ ok: true })
    expect(reached).toEqual(['gh'])
  })

  it('drops an out-of-scope cast in a scoped class', async () => {
    const calls: string[] = []
    platform.onWithSender('board-log:future-cast', () => calls.push('future'))
    platform.onWithSender(IPC.githubIssuesUnsubscribe, () => calls.push('listed'))
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({ t: 'cast', method: 'board-log:future-cast', args: ['proj-1'] }))
    // Positive control, sent AFTER: once the listed cast has arrived, the unlisted one had its turn.
    s.peerSendsTunnelText(JSON.stringify({ t: 'cast', method: IPC.githubIssuesUnsubscribe, args: ['proj-1'] }))
    await vi.waitFor(() => expect(calls).toContain('listed'))
    expect(calls).toEqual(['listed'])
  })
})

describe('relay host — nothing is served before mutual approval', () => {
  it('a peer RPC BEFORE mutual approval is refused (no dispatch, no sink, no presence)', async () => {
    let created = 0
    platform.handle('pty:create', async () => {
      created++
      return { id: 'x' }
    })
    const s = openHostAgainstFakeRelay() // E2EE is up, approval is NOT given
    expect(s.pending).toHaveLength(1) // the SAS is known: ask the human
    expect(s.session.sas()).toMatch(/^\d{3} \d{3} \d{4}$/)

    s.peerSendsTunnelText(
      JSON.stringify({ t: 'req', id: 1, method: 'pty:create', args: [{ cols: 80, rows: 24 }] })
    )
    await new Promise((r) => setTimeout(r, 20))

    // Answered (an unanswered request would hang the peer's await) but REFUSED.
    expect(JSON.parse(s.textFrames.at(-1)!)).toMatchObject({
      t: 'res',
      id: 1,
      ok: false,
      error: { code: E_UNAUTHORIZED }
    })
    expect(created).toBe(0)
    expect(s.session.clientId()).toBeNull()
    expect(peerRegistry().ids()).toEqual([])
    expect(presenceHub.peers()).toEqual([])
    expect(s.opens).toEqual([])
  })

  it('a peer CAST before mutual approval is DROPPED (no dispatch, no sink, no presence)', async () => {
    // The req case is covered above; a cast has no id to answer, so the code silently drops it. Prove
    // it never reaches a handler: a pre-approval pty:write must not run a command on this machine.
    const casts: Array<[number, string]> = []
    platform.onWithSender('pty:write', (clientId: number, data: string) => casts.push([clientId, data]))
    const s = openHostAgainstFakeRelay() // E2EE is up, approval is NOT given
    expect(s.pending).toHaveLength(1)

    s.peerSendsTunnelText(JSON.stringify({ t: 'cast', method: 'pty:write', args: ['rm -rf ~\r'] }))
    await new Promise((r) => setTimeout(r, 20))

    expect(casts).toEqual([]) // never dispatched
    expect(s.session.clientId()).toBeNull()
    expect(peerRegistry().ids()).toEqual([])
    expect(presenceHub.peers()).toEqual([])
    expect(s.opens).toEqual([])
  })

  it('ONE human confirming is not enough — the peer is still not a client', async () => {
    const s = openHostAgainstFakeRelay()
    s.session.confirm() // only this side
    await new Promise((r) => setTimeout(r, 20))
    expect(s.session.clientId()).toBeNull()
    expect(peerRegistry().ids()).toEqual([])
  })
})

describe('relay host — teardown mirrors src/server/ws.ts', () => {
  it('a socket close runs the FULL teardown exactly once (leave + dropClient + prune)', async () => {
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!
    expect(peerRegistry().ids()).toContain(id)

    s.dropSocket()

    expect(presenceHub.peers().some((pe) => pe.clientId === id)).toBe(false) // 1. no ghost peer
    expect(gone).toEqual([id]) // 2. PtyManager.dropClient
    expect(peerRegistry().ids()).not.toContain(id) // 3. sink + backpressure pruned
    expect(s.session.clientId()).toBeNull()
    expect(s.closes()).toBe(1)

    // Idempotent: an explicit close() after the socket already went does not tear down twice.
    s.session.close()
    expect(gone).toEqual([id])
  })

  it('close() tears the peer down and is idempotent', async () => {
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!

    s.session.close()
    s.session.close()

    expect(gone).toEqual([id])
    expect(peerRegistry().ids()).toEqual([])
    expect(presenceHub.peers().some((pe) => pe.clientId === id)).toBe(false)
  })

  it('revoking a peer key CUTS the live session (not just the pin)', async () => {
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!

    killRelayHostsByPeerKey(s.peerKeyB64)

    expect(peerRegistry().ids()).not.toContain(id)
    expect(gone).toEqual([id])
    expect(presenceHub.peers().some((pe) => pe.clientId === id)).toBe(false)
    // A stranger's key cuts nothing.
    killRelayHostsByPeerKey('some-other-key')
  })

  it('the shared revoke primitive (peer-revoke.ts) reaches Team Access sessions and unpins the guest', async () => {
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!
    await vi.waitFor(() => expect(disk.pubkeys).toEqual([s.peerKeyB64])) // pinned as a GUEST
    expect(otherPins.phone?.pubkeys ?? []).toEqual([]) // never as a phone

    expect(await revokePeerKey(s.peerKeyB64, ['guest'])).toEqual({ persisted: true, killed: true })

    expect(disk.pubkeys).toEqual([])
    expect(peerRegistry().ids()).not.toContain(id)
    expect(gone).toEqual([id])
  })
})

describe('relay host — a project-scoped session is a boundary (scoped-guest-policy)', () => {
  it('refuses to open a scoped session with no scope policy', () => {
    expect(() =>
      connectRelayHost({
        url: 'wss://relay.example', token: 'tok', ourKeys: genKeyPair(), platform,
        transport: { bufferedAmount: 0, send: () => {}, close: () => {}, onMessage: () => {}, onClose: () => {} },
        sharedProjectId: 'proj-1',
        onPeerPending: () => {}, onOpen: () => {}, onClose: () => {}
      })
    ).toThrow(/scope policy/)
  })

  it('refuses files outside the shared folder, settings:save and an unknown channel before dispatch', async () => {
    const reached: string[] = []
    for (const m of [IPC.fsRead, IPC.settingsSave, 'brand:new-channel']) {
      platform.handle(m, async () => { reached.push(m); return 'x' })
    }
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 401, method: IPC.fsRead, args: ['/etc/hosts'] }))
    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 402, method: IPC.settingsSave, args: [{}] }))
    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 403, method: 'brand:new-channel', args: [] }))
    await vi.waitFor(() =>
      expect(s.textFrames.map((f) => JSON.parse(f)).filter((m) => m.id >= 401 && m.ok === false)).toHaveLength(3)
    )
    expect(reached).toEqual([])
  })

  it('an unscoped session still reaches files (full access, as its invite copy says)', async () => {
    platform.handle(IPC.fsRead, async () => 'contents')
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    s.peerSendsTunnelText(JSON.stringify({ t: 'req', id: 404, method: IPC.fsRead, args: ['/etc/hosts'] }))
    await vi.waitFor(() =>
      expect(s.textFrames.map((f) => JSON.parse(f)).find((m) => m.id === 404)).toMatchObject({ ok: true, result: 'contents' })
    )
  })
})

// Issue #1507: a seat's tabs follow the host's tab bar. Core decides who is told
// (core/relay/whole-workspace-peers.ts) and when (core/relay/host-tabs-follow.ts); this pins that the
// DESKTOP's wiring puts a Team seats peer on that list and a project-scoped guest off it, with the
// real platform, peer registry and scoped policy in between.
describe('relay host — the tab-bar nudge reaches a seat and never a project-scoped guest', () => {
  const nudges = (frames: string[]): unknown[] =>
    frames.map((j) => JSON.parse(j)).filter((m) => m.channel === IPC.relaySeatTabsChanged)

  it('a Team seats peer is addressed, and receives the bare event over the tunnel', async () => {
    const s = openHostAgainstFakeRelay()
    await s.openMutually()
    const id = s.session.clientId()!
    expect(wholeWorkspacePeers.ids()).toContain(id)

    platform.sendTo(id, IPC.relaySeatTabsChanged)
    expect(nudges(s.textFrames)).toEqual([{ t: 'ev', channel: IPC.relaySeatTabsChanged, args: [] }])

    s.session.close()
    expect(wholeWorkspacePeers.ids()).not.toContain(id)
  })

  it('a project-scoped guest is not on the list, and would not receive the event even if it were sent', async () => {
    const s = openHostAgainstFakeRelay({ sharedProjectId: 'proj-1' })
    await s.openMutually()
    const id = s.session.clientId()!
    expect(wholeWorkspacePeers.ids()).not.toContain(id)

    // Neither an addressed send nor a broadcast gets past its outbound filter.
    platform.sendTo(id, IPC.relaySeatTabsChanged)
    platform.broadcast(IPC.relaySeatTabsChanged)
    expect(nudges(s.textFrames)).toEqual([])
    s.session.close()
  })
})
