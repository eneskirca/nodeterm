import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gatewayCatalogueKey } from '../lib/modelRefusal'
import { useModelGateway } from './modelGateway'

const settings = { baseUrl: 'https://gw.example', apiKey: '${env:GW_KEY}' }
const discoverModels = vi.fn()

beforeEach(() => {
  vi.stubGlobal('window', { nodeTerminal: { agent: { discoverModels } } })
  discoverModels.mockReset()
  useModelGateway.getState().clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('useModelGateway — whose settings an answer belongs to (issue #519)', () => {
  it('discover records the key from the moment it starts, and clear drops it', async () => {
    discoverModels.mockResolvedValue({ models: [{ id: 'a' }] })
    const p = useModelGateway.getState().discover(settings)
    expect(useModelGateway.getState()).toMatchObject({ status: 'loading', forKey: gatewayCatalogueKey(settings) })
    await p
    expect(useModelGateway.getState()).toMatchObject({ status: 'ready', models: [{ id: 'a' }] })
    useModelGateway.getState().clear()
    expect(useModelGateway.getState().forKey).toBeNull()
  })

  it('reread answers with, and stores, the fresh list', async () => {
    discoverModels.mockResolvedValue({ models: [{ id: 'new' }] })
    const answer = await useModelGateway.getState().reread(settings)
    expect(answer).toEqual({ models: [{ id: 'new' }], status: 'ready', forKey: gatewayCatalogueKey(settings) })
    expect(useModelGateway.getState().models).toEqual([{ id: 'new' }])
  })

  it('a failed reread answers null and leaves the current list alone', async () => {
    useModelGateway.setState({ models: [{ id: 'a' }], status: 'ready' })
    discoverModels.mockResolvedValueOnce({ models: [], error: 'HTTP 500' })
    expect(await useModelGateway.getState().reread(settings)).toBeNull()
    discoverModels.mockRejectedValueOnce(new Error('gone'))
    expect(await useModelGateway.getState().reread(settings)).toBeNull()
    expect(useModelGateway.getState()).toMatchObject({ models: [{ id: 'a' }], status: 'ready' })
  })

  it('a reread that lands after an edit does not overwrite the store', async () => {
    let land!: (v: unknown) => void
    discoverModels.mockReturnValueOnce(new Promise((r) => (land = r)))
    const p = useModelGateway.getState().reread(settings)
    useModelGateway.getState().clear()
    land({ models: [{ id: 'old' }] })
    await p
    expect(useModelGateway.getState()).toMatchObject({ models: [], status: 'idle', forKey: null })
  })
})
