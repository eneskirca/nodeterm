import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

/**
 * Release guard for the Linux packages. `release-linux` builds x64 and arm64, each on a runner of
 * its own architecture. Each leg uploads its own update feed file.
 */
const WORKFLOW = path.resolve(__dirname, '../../.github/workflows/release.yml')

function jobBlock(text: string, job: string): string {
  const start = text.indexOf(`\n  ${job}:\n`)
  expect(start, `job ${job} not found in release.yml`).toBeGreaterThanOrEqual(0)
  const rest = text.slice(start + 1)
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

function commands(block: string): string {
  return block
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n')
}

/** The `key: value` lines of one matrix leg. */
function leg(job: string, arch: string): Record<string, string> {
  const start = job.indexOf(`- arch: ${arch}\n`)
  expect(start, `matrix leg ${arch} not found`).toBeGreaterThanOrEqual(0)
  const out: Record<string, string> = {}
  for (const line of job.slice(start + 2).split('\n')) {
    const m = /^\s+([a-z]+): (\S+)$/.exec(` ${line}`)
    if (!m || (m[1] === 'arch' && out.arch)) break
    out[m[1]] = m[2]
  }
  return out
}

describe('release.yml release-linux', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8')
  const job = commands(jobBlock(text, 'release-linux'))

  it('builds x64 on the pinned x64 runner with the names existing users depend on', () => {
    expect(leg(job, 'x64')).toEqual({
      arch: 'x64',
      runner: 'ubuntu-24.04',
      feed: 'latest-linux.yml',
      appimage: 'nodeterm-VERSION.AppImage',
      deb: 'node-terminal_VERSION_amd64.deb',
      rpm: 'node-terminal-VERSION.x86_64.rpm',
      // The pacman pattern has no arch for x64 (FpmTarget, `${name}-${version}-${arch}.${ext}`).
      pacman: 'node-terminal-VERSION.pacman'
    })
  })

  it('builds arm64 on a native arm64 runner of the same Ubuntu release', () => {
    expect(leg(job, 'arm64')).toEqual({
      arch: 'arm64',
      runner: 'ubuntu-24.04-arm',
      // The name electron-updater reads on Linux arm64 (Provider.getChannelFilePrefix).
      feed: 'latest-linux-arm64.yml',
      appimage: 'nodeterm-VERSION-arm64.AppImage',
      deb: 'node-terminal_VERSION_arm64.deb',
      rpm: 'node-terminal-VERSION.aarch64.rpm',
      pacman: 'node-terminal-VERSION-aarch64.pacman'
    })
    expect(job).toContain('runs-on: ${{ matrix.runner }}')
  })

  it('names the arch for electron-builder and refuses a runner of another arch', () => {
    expect(job).toContain('npx electron-builder --linux --${{ matrix.arch }} --publish never')
    const check = job.indexOf('test "$(node -p process.arch)" = "${{ matrix.arch }}"')
    expect(check).toBeGreaterThanOrEqual(0)
    expect(check).toBeLessThan(job.indexOf('npx electron-builder'))
  })

  it('fails the leg when an expected file is missing', () => {
    expect(job).toContain(
      'for f in "${{ matrix.appimage }}" "${{ matrix.deb }}" "${{ matrix.rpm }}" "${{ matrix.pacman }}" "${{ matrix.feed }}"; do'
    )
    expect(job).toContain('test -f "$f"')
  })

  it('uploads only the feed file of its own leg', () => {
    const upload = job.split('\n').find((l) => l.includes('gh release upload'))
    expect(upload).toBeDefined()
    expect(upload).toContain(
      'dist/*.AppImage dist/*.deb dist/*.rpm dist/*.pacman "dist/${{ matrix.feed }}"'
    )
    expect(upload).toContain('--clobber')
    // A broad glob lets one leg replace the feed file of the other.
    expect(job).not.toContain('dist/*.yml')
    expect(job).not.toContain('softprops')
  })

  it('installs the tools the rpm and pacman targets run', () => {
    // electron-builder bundles fpm. fpm runs the system rpmbuild for rpm and bsdtar for pacman.
    const install = job.split('\n').find((l) => l.includes('apt-get install'))
    expect(install).toBeDefined()
    expect(install).toMatch(/\brpm\b/)
    expect(install).toMatch(/\blibarchive-tools\b/)
    expect(job.indexOf('apt-get install')).toBeLessThan(job.indexOf('npx electron-builder'))
  })

  it('one failed leg does not cancel the other', () => {
    expect(job).toContain('fail-fast: false')
  })
})

describe('release.yml verify-feed, Linux arm64', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8')
  const job = commands(jobBlock(text, 'verify-feed'))

  it('checks the arm64 feed as a warning, whatever the Windows job did', () => {
    expect(job).toMatch(/ADVISORY_LINUX_ARM64: latest-linux-arm64\.yml/)
    const line = 'for f in $ADVISORY_LINUX_ARM64; do check "$f" warning; done'
    expect(job).toContain(line)
    expect(job.indexOf(line)).toBeLessThan(job.indexOf('if [ "$WIN_RESULT" = success ]'))
  })
})
