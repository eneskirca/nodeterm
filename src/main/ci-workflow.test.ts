import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

/** CI guard: every pull request builds and tests Linux arm64 on a native arm64 runner. */
const WORKFLOW = path.resolve(__dirname, '../../.github/workflows/ci.yml')

function jobBlock(text: string, job: string): string {
  const start = text.indexOf(`\n  ${job}:\n`)
  expect(start, `job ${job} not found in ci.yml`).toBeGreaterThanOrEqual(0)
  const rest = text.slice(start + 1)
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

const runs = (block: string): string[] =>
  block
    .split('\n')
    .map((l) => /^\s+run: (.+)$/.exec(l)?.[1])
    // `run: |` opens a multi-line script. Those steps have their own assertions.
    .filter((l): l is string => !!l && l !== '|')

describe('ci.yml quality-linux-arm64', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8')
  const arm = jobBlock(text, 'quality-linux-arm64')
  const x64 = jobBlock(text, 'quality')

  it('runs on a native arm64 runner of the same Ubuntu release as `quality`', () => {
    expect(x64).toMatch(/\n {4}runs-on: ubuntu-24\.04\n/)
    expect(arm).toMatch(/\n {4}runs-on: ubuntu-24\.04-arm\n/)
  })

  it('runs every step of `quality`, the full test suite included', () => {
    expect(runs(x64)).toContain('npm test')
    expect(runs(arm).slice(0, runs(x64).length)).toEqual(runs(x64))
  })

  // Many suites skip when a host tool is missing. Without this step a missing tool gives a green
  // job that tested less.
  it('fails before the tests when a host tool the suites use is missing', () => {
    const line = 'for t in sh tmux git curl ssh ssh-keygen python3 ss lsof cksum gcc g++ make; do'
    expect(arm).toContain(line)
    expect(arm).toContain('exit "$missing"')
    expect(arm.indexOf(line)).toBeLessThan(arm.indexOf('run: npm test'))
  })

  it('compiles the native modules for Electron after the tests', () => {
    expect(runs(arm).at(-1)).toBe('npx electron-rebuild -f -o node-pty,smart-whisper')
  })

  it('leaves `quality` a plain job, so its check name does not change', () => {
    expect(x64).not.toContain('strategy:')
  })
})
