import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initPlatform, resetPlatformForTests } from './platform'
import { fakePlatform, type FakePlatform } from './platform-fake'
import { WorkspaceStore } from './workspace-store'
import { wholeWorkspacePeers } from './relay/whole-workspace-peers'
import { connectRelayHost, type PeerAttach } from './relay/relay-host'
import { connectRelayClient } from './relay/relay-client'
import { transportPair } from './relay/transport-pair'
import { genKeyPair, publicKeyToB64 } from './relay/e2ee'
import type { UiSink } from './ui-sink-registry'
import { IPC } from '../shared/ipc'
import type { Project, Workspace } from '../shared/types'

// #1507 live follow, through the REAL store's IPC: the host's own renderer saves, and the peers
// served its whole workspace are nudged when the set of projects a seat would open changed. Nobody
// else is: the event is addressed (sendTo), never broadcast.

const project = (id: string, over: Partial<Project> = {}): Project => ({
  id, name: id, color: '#7aa2f7', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], ...over
})
const ws = (projects: Project[], active = projects[0]?.id ?? ''): Workspace =>
  ({ version: 2, activeProjectId: active, projects })

let fake: FakePlatform
// The host's own renderer: `workspace:save` is sender-scoped (issue #1468), so every save names the
// client it came from. `async`, as the IPC layer answers a handler that throws with a rejection.
const HOST = 1
let save: (w: Workspace, sender?: number) => Promise<void>
const bindSave = (): typeof save => {
  const handler = fake.handlers[IPC.workspaceSave] as (sender: number, w: Workspace) => Promise<void>
  return async (w, sender = HOST) => handler(sender, w)
}
const nudges = (): Array<number | 'broadcast'> =>
  fake.sent.filter((s) => s.channel === IPC.relaySeatTabsChanged).map((s) => s.to)

beforeEach(() => {
  fake = fakePlatform()
  initPlatform(fake)
  new WorkspaceStore().registerIpc()
  save = bindSave()
})
afterEach(() => {
  for (const id of wholeWorkspacePeers.ids()) wholeWorkspacePeers.delete(id)
  resetPlatformForTests()
})

describe('workspace store — a seat hears when the host’s tab bar changes', () => {
  it('nudges each whole-workspace peer when a save opens or closes a project, with no payload', async () => {
    await save(ws([project('a')]))
    wholeWorkspacePeers.add(41)
    wholeWorkspacePeers.add(42)
    await save(ws([project('a'), project('b')]))
    expect(nudges()).toEqual([41, 42])
    await save(ws([project('a'), project('b', { closed: true })]))
    expect(nudges()).toEqual([41, 42, 41, 42])
    // Nothing in it but the fact: the peer reloads the workspace through its own scoped request.
    expect(fake.sent.filter((s) => s.channel === IPC.relaySeatTabsChanged).every((s) => s.args.length === 0)).toBe(true)
  })

  it('says nothing for the saves in between: a moved node, another tab on screen', async () => {
    await save(ws([project('a'), project('b')]))
    wholeWorkspacePeers.add(41)
    await save(ws([project('a', { viewport: { x: 5, y: 5, zoom: 1 } }), project('b')]))
    await save(ws([project('a'), project('b')], 'b'))
    expect(nudges()).toEqual([])
  })

  it('never broadcasts it and never tells a client that is not on the list', async () => {
    fake.clients.push(1, 41, 77)
    wholeWorkspacePeers.add(41)
    await save(ws([project('a')]))
    await save(ws([project('a'), project('b')]))
    expect(new Set(nudges())).toEqual(new Set([41]))
  })

  it('does not call a project closed because a second window that never held it saved', async () => {
    // What a seat loads is what the save WROTE, and a save keeps every project its sender never
    // held (issue #1468). Compared by what the renderer sent instead, the two windows' alternating
    // saves would nudge every seat on each one.
    const OTHER = 2
    await save(ws([project('a')]), OTHER)
    await save(ws([project('a'), project('b')]))
    wholeWorkspacePeers.add(41)
    await save(ws([project('a')]), OTHER)
    await save(ws([project('a'), project('b')]))
    expect(nudges()).toEqual([])
    // The window that does hold it closing it is a change.
    await save(ws([project('a')]))
    expect(nudges()).toEqual([41])
  })

  it('a save that fails tells nobody', async () => {
    await save(ws([project('a')]))
    wholeWorkspacePeers.add(41)
    await expect(save({ version: 2, activeProjectId: '', projects: null } as unknown as Workspace)).rejects.toThrow()
    expect(nudges()).toEqual([])
  })
})

// The whole host chain, with only the socket replaced by an in-process pair: a REAL relay session
// decides who is on the list, the REAL store decides when to nudge, and the frame is read where the
// seat's renderer would read it.
describe('workspace store — the nudge over a real relay session', () => {
  it('reaches a seat, and never a guest invited to one project', async () => {
    const sinks = new Map<number, UiSink>()
    let next = 100
    const attach: PeerAttach = {
      attach: (sink) => { const id = next++; sinks.set(id, sink); return id },
      detach: (id) => { sinks.delete(id) },
      dispatch: async (_id, req) => ({ t: 'res', id: req.id, ok: true, result: null }),
      cast: () => {}
    }
    // This core's platform delivers `sendTo` the way both shells do: an `ev` frame down the sink.
    resetPlatformForTests()
    fake = fakePlatform({
      sendTo: (id, channel, ...args) => sinks.get(id)?.sendText(JSON.stringify({ t: 'ev', channel, args }))
    })
    initPlatform(fake)
    new WorkspaceStore().registerIpc()
    save = bindSave()

    const join = (sharedProjectId?: string) => {
      const hostKeys = genKeyPair()
      const { hostT, peerT } = transportPair()
      const frames: string[] = []
      let opened = 0
      const session = connectRelayHost({
        url: 'ws://127.0.0.1/x', token: 't', ourKeys: hostKeys, attach, transport: hostT, autoApprove: () => true,
        onPeerPending: () => {}, onOpen: () => opened++, onClose: () => {},
        ...(sharedProjectId ? { sharedProjectId } : {})
      })
      connectRelayClient({
        url: 'ws://127.0.0.1/x', token: 't', hostKeyB64: publicKeyToB64(hostKeys.publicKey), ourKeys: genKeyPair(),
        transport: peerT, autoApprove: true, onSas: () => {}, onApproved: () => opened++,
        onFrame: (j) => frames.push(j), onPtyData: () => {}, onClose: () => {}
      })
      return { session, frames, isOpen: () => opened === 2 }
    }
    const nudged = (frames: string[]): number =>
      frames.filter((f) => (JSON.parse(f) as { channel?: string }).channel === IPC.relaySeatTabsChanged).length

    const seat = join()
    const guest = join('a')
    await vi.waitFor(() => expect(seat.isOpen() && guest.isOpen()).toBe(true))

    await save(ws([project('a')]))
    await save(ws([project('a'), project('b')]))
    await vi.waitFor(() => expect(nudged(seat.frames)).toBeGreaterThan(0))
    expect(JSON.parse(seat.frames.find((f) => f.includes(IPC.relaySeatTabsChanged))!)).toEqual({
      t: 'ev', channel: IPC.relaySeatTabsChanged, args: []
    })
    expect(nudged(guest.frames)).toBe(0)

    // The seat leaves: the next change is told to nobody.
    const before = nudged(seat.frames)
    seat.session.close()
    await save(ws([project('a')]))
    expect(nudged(seat.frames)).toBe(before)
    expect(nudged(guest.frames)).toBe(0)
    guest.session.close()
  })
})
