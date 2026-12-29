// Issue #1498, at source level. A headless launch that RELEASES its client must be handed
// `sendPaneKeys`, or its final Enter is written to the very client it is about to kill (measured
// against a real tmux with other panes printing: 71 of 120 such launches answered `delivered` with
// the line left unsubmitted at the prompt). `sendPaneKeys` is OPTIONAL in `HeadlessLaunchDeps`, so
// a call site that forgets it compiles, passes every launcher test and quietly takes the weaker
// client fallback. The call sites live in the two shells' composition roots, where no unit test
// reaches them, so they are pinned here.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import path from 'path'

const SRC = path.join(__dirname, '..')
const code = (rel: string): string =>
  readFileSync(path.join(SRC, rel), 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n')

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(path.relative(SRC, p).split(path.sep).join('/'))
  }
  return out
}

/**
 * The argument text of every direct `launchHeadless(...)` CALL. Not `x.launchHeadless(...)` (the
 * renderer's bridge method), and not a declaration: the function itself and the bridge's interface
 * member are followed by a return type (`): Promise<...>`).
 */
function launchCalls(src: string): string[] {
  const calls: string[] = []
  for (const m of src.matchAll(/(?<![.\w])launchHeadless\(/g)) {
    let depth = 1
    let i = m.index + m[0].length
    const start = i
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
    }
    if (/^\s*:/.test(src.slice(i))) continue
    calls.push(src.slice(start, i - 1))
  }
  return calls
}

describe('headless launch wiring (#1498)', () => {
  const callers = walk(SRC)
    .map((f) => ({ file: f, calls: launchCalls(code(f)) }))
    .filter((c) => c.calls.length > 0)

  it('the launcher is called from the three places this suite knows', () => {
    // A new caller must decide the same question below, so it has to show up here first.
    expect(callers.map((c) => `${c.file} x${c.calls.length}`).sort()).toEqual([
      'main/index.ts x1',
      'server/headless-node-factory.ts x1',
      'server/index.ts x1'
    ])
  })

  it('every call that releases its client hands the launcher the server-typed Enter', () => {
    const releasing = callers.flatMap((c) =>
      c.calls.filter((args) => !/\brelease:\s*false\b/.test(args)).map((args) => ({ file: c.file, args }))
    )
    // The desktop start and the Server Edition's `team resume`; the factory keeps its client.
    expect(releasing.map((r) => r.file).sort()).toEqual(['main/index.ts', 'server/index.ts'])
    for (const { file, args } of releasing) {
      // Either the PtyManager itself is the deps (it brings `sendPaneKeys`, pinned by typecheck in
      // headless-launch.test.ts), or the deps object names it.
      const passesManager = /^\s*ptyManager\s*,/.test(args)
      const namesIt = /\bsendPaneKeys\s*:/.test(args)
      expect(passesManager || namesIt, `${file}: a releasing launchHeadless call without sendPaneKeys`).toBe(true)
    }
  })
})
