import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  MANUAL_UPDATE_MODE,
  isManualUpdatePlatform,
  installReadiness,
  mayQuitAndInstall,
  noSelfInstallCopy,
  releaseNotesText,
  shouldEnableUpdater,
  toUpdateAvailablePayload,
  updateDelivery,
  installsItself
} from './update-platform'

describe('isManualUpdatePlatform', () => {
  it('linux with APPIMAGE set → auto (self-installs)', () => {
    expect(isManualUpdatePlatform('linux', true)).toBe(false)
  })

  it('linux without APPIMAGE → manual (.deb/.rpm)', () => {
    expect(isManualUpdatePlatform('linux', false)).toBe(true)
  })

  it('darwin → auto regardless of APPIMAGE', () => {
    expect(isManualUpdatePlatform('darwin', false)).toBe(false)
    expect(isManualUpdatePlatform('darwin', true)).toBe(false)
  })

  it('win32 → auto', () => {
    expect(isManualUpdatePlatform('win32', false)).toBe(false)
  })
})

describe('shouldEnableUpdater', () => {
  it('disables checks in development and in explicitly local packaged builds', () => {
    expect(shouldEnableUpdater(false, undefined)).toBe(false)
    expect(shouldEnableUpdater(true, 'disabled')).toBe(false)
  })

  it('keeps updater behavior unchanged for normal packaged releases', () => {
    expect(shouldEnableUpdater(true, undefined)).toBe(true)
    expect(shouldEnableUpdater(true, 'enabled')).toBe(true)
  })
})

/**
 * `shouldEnableUpdater` is only half the fix — it reads a marker the BUILD has to set. A `dist*`
 * script that forgets it produces a package indistinguishable from a release (`app.isPackaged` is
 * true for both), which then polls the production feed for a version nobody published and logs a
 * 404 on `latest*.yml` every six hours. That is a build-config mistake no unit test of the pure
 * function can catch, so assert it against the real package.json — the same guard-test shape as
 * `src/core/no-electron.test.ts`.
 */
describe('local dist scripts opt out of the production update feed', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')
  ) as { scripts: Record<string, string> }
  const MARKER = '-c.extraMetadata.nodeTermUpdates=disabled'
  const MANUAL = `-c.extraMetadata.nodeTermUpdates=${MANUAL_UPDATE_MODE}`
  // The one dist-named script that is a RELEASE package: the unsigned Windows beta, which checks
  // the feed but never self-installs. Everything else under `dist*` is a local package.
  const WIN_RELEASE = 'dist:win:release'

  it('every local dist script carries the marker — not just the one whose 404 was noticed', () => {
    const dist = Object.keys(pkg.scripts).filter(
      (s) => (s === 'dist' || s.startsWith('dist:')) && s !== WIN_RELEASE
    )
    expect(dist.length).toBeGreaterThanOrEqual(3) // dist, dist:linux, dist:win
    expect(dist.filter((s) => !pkg.scripts[s].includes(MARKER))).toEqual([])
  })

  it('plain dist:win stays a local package that never polls', () => {
    expect(pkg.scripts['dist:win']).toContain(MARKER)
    expect(pkg.scripts['dist:win']).not.toContain(MANUAL)
  })

  it('the Windows release package is stamped manual — feed check, never self-install', () => {
    const cmd = pkg.scripts[WIN_RELEASE]
    expect(cmd).toContain(MANUAL)
    expect(cmd).not.toContain(MARKER)
    expect(cmd).toContain('--win')
    // It still never publishes from the build step; release.yml uploads the assets itself.
    expect(cmd).toContain('--publish never')
  })

  it('release does NOT carry it — a promoted build must keep updating itself', () => {
    expect(pkg.scripts.release).not.toContain(MARKER)
    expect(pkg.scripts.release).not.toContain(MANUAL)
  })
})

describe('toUpdateAvailablePayload', () => {
  it('carries version + string release notes + manual flag', () => {
    expect(toUpdateAvailablePayload({ version: '1.2.0', releaseNotes: 'fixes' }, true)).toEqual({
      version: '1.2.0',
      notes: 'fixes',
      manual: true
    })
  })

  it('coerces non-string / missing release notes to empty string', () => {
    expect(toUpdateAvailablePayload({ version: '1.2.0' }, false)).toEqual({
      version: '1.2.0',
      notes: '',
      manual: false
    })
    expect(toUpdateAvailablePayload({ version: '1.2.0', releaseNotes: 42 }, false).notes).toBe('')
  })

  it('flattens the fullChangelog array form instead of dropping it', () => {
    expect(
      toUpdateAvailablePayload(
        { version: '1.2.0', releaseNotes: [{ version: '1.2.0', note: '- a' }, { note: null }, { version: '1.1.0', note: '- b' }] },
        false
      ).notes
    ).toBe('- a\n- b')
  })

  it('caps very long notes', () => {
    expect(releaseNotesText('x'.repeat(100_000)).length).toBe(16 * 1024)
  })
})

describe('installReadiness', () => {
  it('nothing downloaded is never installable, on any platform', () => {
    for (const p of ['darwin', 'linux', 'win32'])
      expect(installReadiness(p, { downloaded: false, nativeReady: true })).toBe('none')
  })

  it('macOS waits for Squirrel.Mac to stage the download', () => {
    expect(installReadiness('darwin', { downloaded: true, nativeReady: false })).toBe('preparing')
    expect(installReadiness('darwin', { downloaded: true, nativeReady: true })).toBe('ready')
  })

  it('AppImage / NSIS install from the downloaded file: ready at once', () => {
    expect(installReadiness('linux', { downloaded: true, nativeReady: false })).toBe('ready')
    expect(installReadiness('win32', { downloaded: true, nativeReady: false })).toBe('ready')
  })
})


/**
 * Issue #814: a local package carries `nodeTermUpdates=disabled` (no feed), so the updater never
 * wires a feed — and the one thing that branch DID wire was a manual check answering "up to date".
 * These pin the delivery paths apart, and pin that the macOS and Linux release paths are untouched
 * by the Windows `manual` marker.
 */
describe('updateDelivery', () => {
  const pkgd = { isPackaged: true, updateMode: undefined as unknown, hasAppImage: false }

  it('a packaged build with updates switched off has NO CHANNEL — it is not up to date', () => {
    expect(updateDelivery({ ...pkgd, updateMode: 'disabled', platform: 'win32' })).toBe('no-channel')
  })

  it('decides no-channel from the build marker, never from the platform name', () => {
    // The same marker on every platform: `dist`, `dist:linux` and `dist:win` all set it, and the
    // day a Windows RELEASE ships with a feed it carries no marker and takes the ordinary path
    // below with nothing to edit here.
    for (const platform of ['win32', 'darwin', 'linux']) {
      expect(updateDelivery({ ...pkgd, updateMode: 'disabled', platform })).toBe('no-channel')
    }
  })

  it('a future signed Windows release self-installs, by carrying no marker', () => {
    expect(updateDelivery({ ...pkgd, platform: 'win32' })).toBe('self-install')
  })

  it('macOS is unchanged: a release self-installs', () => {
    expect(updateDelivery({ ...pkgd, platform: 'darwin' })).toBe('self-install')
    expect(updateDelivery({ ...pkgd, platform: 'darwin', hasAppImage: true })).toBe('self-install')
  })

  it('Linux is unchanged: .deb/.rpm stays manual, AppImage stays self-installing', () => {
    expect(updateDelivery({ ...pkgd, platform: 'linux' })).toBe('manual-install')
    expect(updateDelivery({ ...pkgd, platform: 'linux', hasAppImage: true })).toBe('self-install')
  })

  it('dev stays its own state — quiet, not a no-channel card in every `npm run dev`', () => {
    for (const platform of ['win32', 'darwin', 'linux']) {
      expect(updateDelivery({ isPackaged: false, updateMode: undefined, platform, hasAppImage: false })).toBe('dev')
      // Even with the marker a dist build would carry, an unpackaged run is dev first.
      expect(updateDelivery({ isPackaged: false, updateMode: 'disabled', platform, hasAppImage: false })).toBe('dev')
    }
  })

  it('the manual marker is a feed check that never self-installs (the unsigned Windows beta)', () => {
    expect(updateDelivery({ ...pkgd, updateMode: 'manual', platform: 'win32' })).toBe('manual-install')
    expect(shouldEnableUpdater(true, 'manual')).toBe(true)
  })

  it('the manual marker wins over the platform — even where self-install would work', () => {
    expect(updateDelivery({ ...pkgd, updateMode: 'manual', platform: 'darwin' })).toBe('manual-install')
    expect(
      updateDelivery({ ...pkgd, updateMode: 'manual', platform: 'linux', hasAppImage: true })
    ).toBe('manual-install')
  })

  it('an unpackaged run with the manual marker is still dev', () => {
    expect(
      updateDelivery({ isPackaged: false, updateMode: 'manual', platform: 'win32', hasAppImage: false })
    ).toBe('dev')
  })

  it('stays composed from the two primitives — no second definition to drift', () => {
    for (const platform of ['win32', 'darwin', 'linux']) {
      for (const hasAppImage of [false, true]) {
        for (const updateMode of [undefined, 'enabled', 'disabled']) {
          const d = updateDelivery({ isPackaged: true, updateMode, platform, hasAppImage })
          expect(d === 'no-channel').toBe(!shouldEnableUpdater(true, updateMode))
          if (d !== 'no-channel') {
            expect(d === 'manual-install').toBe(isManualUpdatePlatform(platform, hasAppImage))
          }
        }
      }
    }
  })
})

describe('mayQuitAndInstall', () => {
  it('only a self-installing build (or dev, unchanged) may reach quitAndInstall', () => {
    expect(mayQuitAndInstall('self-install')).toBe(true)
    expect(mayQuitAndInstall('dev')).toBe(true)
    expect(mayQuitAndInstall('manual-install')).toBe(false)
    expect(mayQuitAndInstall('no-channel')).toBe(false)
  })

  it('the unsigned Windows beta can never install from the feed', () => {
    const d = updateDelivery({ isPackaged: true, updateMode: 'manual', platform: 'win32', hasAppImage: false })
    expect(mayQuitAndInstall(d)).toBe(false)
  })
})

describe('noSelfInstallCopy', () => {
  const manual = noSelfInstallCopy('manual-install', '0.3.8')
  const none = noSelfInstallCopy('no-channel')

  it('the Linux .deb sentence is byte-identical to the one that shipped', () => {
    expect(manual).toEqual({
      title: 'Update available',
      body: 'nodeterm v0.3.8 is available. Download it to update.',
      action: 'Download'
    })
  })

  it('the no-channel card names the reason and the remedy, and claims no version', () => {
    expect(none.title).toBe('No update channel')
    expect(none.body).toBe(
      'This build has no update channel, so it cannot tell you when a new version is out. ' +
        'Download the latest installer to update.'
    )
    expect(none.action).toBe('Open download page')
  })

  it('never says "up to date", and never promises a self-install', () => {
    const words = `${none.title} ${none.body} ${none.action}`.toLowerCase()
    expect(words).not.toContain('up to date')
    expect(words).not.toContain('latest version')
    expect(words).not.toContain('restart')
    expect(words).not.toContain('install itself')
  })

  it('the two reasons never collapse into one sentence — the remedies differ', () => {
    expect(none.title).not.toBe(manual.title)
    expect(none.body).not.toBe(manual.body)
    // `manual` knows which version is out; `no-channel` structurally cannot.
    expect(manual.body).toContain('0.3.8')
    expect(none.body).not.toMatch(/\bv?\d+\.\d+/)
  })

  it('names no platform — the state decides the copy, not an OS typed into a string', () => {
    for (const copy of [manual, none]) {
      const words = `${copy.title} ${copy.body} ${copy.action}`.toLowerCase()
      for (const os of ['windows', 'win32', 'macos', 'linux', 'deb', 'rpm']) {
        expect(words).not.toContain(os)
      }
    }
  })
})

describe('installsItself — the autoInstallUpdates setting (issue #898)', () => {
  it('self-installs only on a self-install build with the setting on (the default)', () => {
    expect(installsItself('self-install', true)).toBe(true)
    expect(installsItself('self-install', undefined)).toBe(true) // a settings.json from before
  })

  it('does not download or install when the user switched it off', () => {
    expect(installsItself('self-install', false)).toBe(false)
  })

  it('never turns a build that cannot self-install into one that does', () => {
    expect(installsItself('manual-install', true)).toBe(false)
    expect(installsItself('manual-install', false)).toBe(false)
  })

  it('only a literal false switches it off: a hand-edited value keeps the default', () => {
    expect(installsItself('self-install', 'no')).toBe(true)
    expect(installsItself('self-install', 0)).toBe(true)
  })
})
