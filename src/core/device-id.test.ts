import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import path from 'path'

let userData: string

beforeEach(async () => {
  vi.resetModules()
  const { initPlatform } = await import('./platform')
  const { fakePlatform, makeFakeUserDataDir } = await import('./platform-fake')
  userData = makeFakeUserDataDir()
  initPlatform(fakePlatform({ userDataDir: userData }))
})

afterEach(async () => {
  const { resetPlatformForTests } = await import('./platform')
  resetPlatformForTests()
  rmSync(userData, { recursive: true, force: true })
})

/** Wait until the minted id has reached the disk. */
async function persisted(file: string): Promise<string> {
  await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, 'utf-8').trim()).toBeTruthy())
  return readFileSync(file, 'utf-8').trim()
}

describe('getDeviceId', () => {
  it('returns the stored id when the file exists', async () => {
    writeFileSync(path.join(userData, 'device-id'), 'stored-id\n')
    const { getDeviceId } = await import('./device-id')
    expect(getDeviceId()).toBe('stored-id')
  })

  // The bug: on a fresh install every call before the async write landed minted ANOTHER uuid. The
  // license kept the first one for the checkout URL, while the file (last write wins) held a later
  // one, so a Pro purchase made in the first session was bound to an id nothing else used.
  it('on a fresh install, calls before the write lands all get the same id, and it is the one stored', async () => {
    const { getDeviceId } = await import('./device-id')
    const ids = [getDeviceId(), getDeviceId(), getDeviceId()]
    expect(new Set(ids).size).toBe(1)
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(await persisted(path.join(userData, 'device-id'))).toBe(ids[0])
    expect(getDeviceId()).toBe(ids[0])
  })

  it('still re-reads the file, so an id written by someone else wins once it is on disk', async () => {
    const { getDeviceId } = await import('./device-id')
    const minted = getDeviceId()
    await persisted(path.join(userData, 'device-id'))
    writeFileSync(path.join(userData, 'device-id'), 'replaced-id')
    expect(getDeviceId()).toBe('replaced-id')
    expect(minted).not.toBe('replaced-id')
  })

  it('a failed write keeps the minted id for the rest of the session', async () => {
    rmSync(userData, { recursive: true, force: true }) // no directory: the write fails
    const { getDeviceId } = await import('./device-id')
    const first = getDeviceId()
    await new Promise((r) => setTimeout(r, 50))
    expect(getDeviceId()).toBe(first)
  })
})
