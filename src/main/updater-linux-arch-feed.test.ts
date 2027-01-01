// Guard: the update feed file name for each Linux CPU architecture.
// The app sets no feed file name. electron-updater derives it from process.arch.
// release.yml uploads a file with the same name for each architecture.
// This test fails when an electron-updater upgrade changes a name.
import { createRequire } from 'module'
import { afterEach, describe, expect, it } from 'vitest'
import { describeCheckFailure } from './updater'

const require = createRequire(import.meta.url)
const { Provider, findFile } = require('electron-updater/out/providers/Provider') as {
  Provider: new (o: { platform: string }) => { getDefaultChannelName(): string }
  findFile: (files: { url: URL; info: { url: string } }[], ext: string) => { url: URL }
}

const feedFile = (arch: string): string => {
  // electron-updater reads this variable before process.arch.
  process.env.TEST_UPDATER_ARCH = arch
  return `${new Provider({ platform: 'linux' }).getDefaultChannelName()}.yml`
}

const file = (name: string) => ({ url: new URL(`https://nodeterm.dev/updates/${name}`), info: { url: name } })

describe('linux update feed per architecture', () => {
  afterEach(() => {
    delete process.env.TEST_UPDATER_ARCH
  })

  it('x64 reads latest-linux.yml', () => {
    expect(feedFile('x64')).toBe('latest-linux.yml')
  })

  it('arm64 reads latest-linux-arm64.yml', () => {
    expect(feedFile('arm64')).toBe('latest-linux-arm64.yml')
  })

  it('reports a 404 on the arm64 feed file as a missing feed', () => {
    expect(describeCheckFailure('HttpError: 404 latest-linux-arm64.yml')).toMatch(/feed is missing/)
  })

  // electron-builder names the arm64 AppImage with an -arm64 suffix and the x64 one with none.
  it.runIf(process.arch === 'arm64')('picks the arm64 AppImage from a feed that lists both', () => {
    const files = [file('nodeterm-1.0.0.AppImage'), file('nodeterm-1.0.0-arm64.AppImage')]
    expect(findFile(files, 'AppImage').url.pathname).toMatch(/-arm64\.AppImage$/)
  })
})
