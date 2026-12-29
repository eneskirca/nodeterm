import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ServerPlatform } from '../../src/server/platform-server'
import { initPlatform, resetPlatformForTests } from '../../src/core/platform'
import { registerClaudeAccountsSource, resetClaudeAccountsSourceForTests } from '../../src/core/claude-config-dir'
import { connectRelayHost, type PeerAttach } from '../../src/core/relay/relay-host'
import { connectRelayClient } from '../../src/core/relay/relay-client'
import { transportPair } from '../../src/core/relay/transport-pair'
import { genKeyPair, publicKeyToB64 } from '../../src/core/relay/e2ee'
import { startUsageService, type UsageService } from '../../src/core/usage/usage-service'
import type { RenewalOutcome } from '../../src/core/usage/claude-login-renewal'
import { HOST_ONLY_REFUSAL } from '../../src/shared/host-control'
import { IPC } from '../../src/shared/ipc'

/**
 * `usage:refresh` STARTS A PROCESS on the machine that owns the account: it has the Claude CLI
 * renew an expired managed/linked login (core/usage/claude-login-renewal.ts). Only that machine's
 * own user may cause that. A relay peer — a paired phone, a Team Access seat, a hosted Editor on
 * the Server Edition — is a first-class client of the same handler table, so the refusal has to
 * hold on the peer's door, before the handler.
 *
 * Wired as the Server Edition wires its hosted peers (src/server/index.ts: `attach.dispatch` is
 * `platform.dispatch`), with the real usage service registered on the real ServerPlatform. The
 * peer here is the MOST permissive one there is: unscoped, auto-approved, no role policy.
 */
describe('a relay peer cannot make the host start the Claude CLI through usage:refresh', () => {
  let tmp: string
  let platform: ServerPlatform
  let service: UsageService | undefined
  const renewLogin = vi.fn<(dir: string) => Promise<RenewalOutcome>>()
  const fetchStub = vi.fn(async () => new Response(JSON.stringify({ five_hour: { utilization: 1, resets_at: null } })))

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-usage-peer-'))
    const linked = path.join(tmp, 'linked')
    fs.mkdirSync(linked)
    fs.writeFileSync(path.join(linked, '.credentials.json'), JSON.stringify({
      claudeAiOauth: { accessToken: 'fixture-expired-token', expiresAt: Date.now() - 60_000 }
    }))
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux') // no Keychain leg
    vi.stubGlobal('fetch', fetchStub)
    platform = new ServerPlatform({ userDataDir: path.join(tmp, 'data'), appVersion: '0.0.0' })
    initPlatform(platform)
    registerClaudeAccountsSource(() => [{ id: 'linked', label: 'Linked', createdAt: 0, configDir: linked }])
    renewLogin.mockReset()
    renewLogin.mockResolvedValue('attempted')
    fetchStub.mockClear()
    service = startUsageService({ shouldPoll: () => false, renewLogin })
  })

  afterEach(() => {
    service?.dispose()
    service = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    resetClaudeAccountsSourceForTests()
    resetPlatformForTests()
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  /** An open relay session whose requests land on the server platform, as a hosted peer's do. */
  const openPeer = async (): Promise<{ send: (frame: object) => void; frames: string[] }> => {
    const hostKeys = genKeyPair()
    const { hostT, peerT } = transportPair()
    const attach: PeerAttach = {
      attach: (sink) => platform.attach(sink),
      detach: (id) => platform.detach(id),
      dispatch: (id, req) => platform.dispatch(id, req),
      cast: (id, method, args) => platform.cast(id, method, args)
    }
    const opened: string[] = []
    const frames: string[] = []
    connectRelayHost({
      url: 'ws://127.0.0.1/x', token: 't', ourKeys: hostKeys, attach, transport: hostT,
      autoApprove: () => true, onPeerPending: () => {}, onOpen: () => opened.push('host'), onClose: () => {}
    })
    const client = connectRelayClient({
      url: 'ws://127.0.0.1/x', token: 't', hostKeyB64: publicKeyToB64(hostKeys.publicKey), ourKeys: genKeyPair(),
      transport: peerT, autoApprove: true, onSas: () => {}, onApproved: () => opened.push('peer'),
      onFrame: (j) => frames.push(j), onPtyData: () => {}, onClose: () => {}
    })
    await vi.waitFor(() => expect(opened.sort()).toEqual(['host', 'peer']))
    return { send: (frame) => client.send(JSON.stringify(frame)), frames }
  }

  it('refuses the request and the cast before the handler; nothing is renewed, no token is sent', async () => {
    const peer = await openPeer()
    peer.send({ t: 'req', id: 41, method: IPC.usageRefresh, args: ['linked'] })
    peer.send({ t: 'cast', method: IPC.usageRefresh, args: ['linked'] })
    peer.send({ t: 'req', id: 42, method: IPC.usageFetch, args: ['linked'] })
    await vi.waitFor(() => expect(peer.frames.filter((f) => /"id":4[12]/.test(f))).toHaveLength(2))
    for (const id of [41, 42]) {
      const res = JSON.parse(peer.frames.find((f) => f.includes(`"id":${id}`))!)
      expect(res).toMatchObject({ t: 'res', ok: false, error: { code: 'E_FORBIDDEN', message: HOST_ONLY_REFUSAL } })
    }
    expect(renewLogin).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('control: the same request from the owner’s own socket does reach the handler and renews', async () => {
    const owner = platform.attach({ sendText: () => {}, sendBinary: () => {}, bufferedAmount: () => 0 }, { owner: true })
    const res = await platform.dispatch(owner, { t: 'req', id: 1, method: IPC.usageRefresh, args: ['linked'] })
    expect(res).toMatchObject({ ok: true, result: { status: 'error', loginExpired: 'sign-in' } })
    expect(renewLogin.mock.calls).toEqual([[path.join(tmp, 'linked')]])
  })
})
