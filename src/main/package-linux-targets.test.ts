import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

/**
 * Release guard for `build.linux` in package.json.
 *
 * electron-builder adds the arch list of a target to the arch flag on the command line
 * (app-builder-lib `computeArchToTargetNamesMap`). A target that lists x64 and arm64 makes each
 * release leg build both, one of them with native modules for the wrong CPU.
 * So the targets list no arch, and each release leg names its arch (`--x64`, `--arm64`).
 */
const PKG = path.resolve(__dirname, '../../package.json')

describe('package.json build.linux', () => {
  const build = JSON.parse(fs.readFileSync(PKG, 'utf8')).build
  const targets: unknown[] = build.linux.target

  it('lists AppImage first, then deb, rpm and pacman', () => {
    // The first target is the one the update feed names. Only the AppImage can install an update.
    expect(targets).toEqual(['AppImage', 'deb', 'rpm', 'pacman'])
  })

  it('lists no arch on a target', () => {
    for (const t of targets) expect(typeof t, JSON.stringify(t)).toBe('string')
  })

  it('sets no artifactName for Linux', () => {
    // The default patterns keep the x64 names and give arm64 its own names. A custom pattern
    // without ${arch} makes the two architectures write the same file name.
    expect(build.artifactName).toBeUndefined()
    expect(build.linux.artifactName).toBeUndefined()
    for (const key of ['appImage', 'deb', 'rpm', 'pacman']) {
      expect(build[key]?.artifactName).toBeUndefined()
    }
  })

  it('names pacman dependencies that the Arch repositories have', () => {
    // The electron-builder default list names http-parser and libappindicator-gtk3. Arch has
    // neither package, so pacman refuses to install a package that depends on them.
    const depends: string[] = build.pacman.depends
    expect(depends).not.toContain('http-parser')
    expect(depends).not.toContain('libappindicator-gtk3')
    for (const dep of ['gtk3', 'nss', 'alsa-lib', 'libxss', 'libxtst']) expect(depends).toContain(dep)
  })
})
