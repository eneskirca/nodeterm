import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Reduce Motion in the notch panel, enforced by scan — the same rule
 * `styles.reduced-motion.test.ts` holds the app window to, for the same reason: the panel's
 * animations were gated one selector at a time, so with the setting on the brand marks stopped
 * breathing while the mascots kept walking and the dots kept pulsing.
 *
 * The rule: every REPEATING animation in hud.css (`infinite`, or an iteration count of 2 or more)
 * is turned off (`animation: none`) by a `@scope (:root[data-nt-reduce-motion='on'])` rule that
 * names its selector. The panel has no progress spinner, so there is no exemption list; add one,
 * with a reason per entry, the day it gets one.
 *
 * And the sheet never asks the OS directly: the panel resolves Settings → Appearance → Reduce
 * Motion against the OS itself and writes the result to that attribute, so a raw
 * `prefers-reduced-motion` query would ignore the setting.
 */

const css = fs
  .readFileSync(path.join(__dirname, 'hud.css'), 'utf8')
  .replace(/\r\n/g, '\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')

const REDUCE = "@scope (:root[data-nt-reduce-motion='on'])"

function reduceBlocks(): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let i = 0
  while ((i = css.indexOf(REDUCE, i)) >= 0) {
    const open = css.indexOf('{', i)
    let depth = 0
    let j = open
    for (; j < css.length; j++) {
      if (css[j] === '{') depth++
      else if (css[j] === '}' && --depth === 0) break
    }
    out.push([open, j])
    i = j
  }
  return out
}

const reduce = reduceBlocks()
const inReduce = (at: number): boolean => reduce.some(([a, b]) => at > a && at < b)
const selectorsOf = (head: string): string[] => head.split(',').map((s) => s.trim().replace(/\s+/g, ' '))

/** `infinite`, or a bare iteration count of 2+ (parenthesised arguments such as steps(6) aside). */
function repeats(body: string): boolean {
  const value = body.match(/animation:\s*([^;]+)/)?.[1]
  if (!value) return false
  return value
    .replace(/\([^)]*\)/g, '')
    .split(/[\s,]+/)
    .some((t) => t === 'infinite' || (/^\d+$/.test(t) && Number(t) >= 2))
}

function repeating(): string[] {
  const out: string[] = []
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!repeats(m[2]) || inReduce(m.index ?? 0)) continue
    out.push(...selectorsOf(m[1]))
  }
  return out
}

function stopped(): Set<string> {
  const out = new Set<string>()
  for (const [a, b] of reduce) {
    for (const m of css.slice(a + 1, b).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/animation(-name)?:\s*none/.test(m[2])) for (const s of selectorsOf(m[1])) out.add(s)
    }
  }
  return out
}

describe('Reduce Motion stops every repeating animation in the notch panel', () => {
  it('finds the repeating animations and the reduce blocks at all (non-vacuous)', () => {
    expect(reduce.length).toBeGreaterThan(0)
    // Every kind of thing the collapsed strip draws: the two walking mascots, the breathing brand
    // mark, the generic working dot, the done blob and the needs-you dot.
    expect(repeating()).toEqual(
      expect.arrayContaining(['.done-blob', '.mascot--claude', '.mascot--codex', '.mascot--dot', '.mascot--pulse', '.needs-dot'])
    )
  })

  it('names every repeating animation in a reduce rule', () => {
    const off = stopped()
    expect(
      repeating().filter((sel) => !off.has(sel)),
      'These keep moving in the notch panel for a Reduce Motion user. Add the selector to a\n' +
        "`@scope (:root[data-nt-reduce-motion='on'])` rule in hud.css with `animation: none`\n" +
        '(and a static look if the resting frame is not readable).\n'
    ).toEqual([])
  })

  it('never asks the OS directly, which would ignore the setting', () => {
    expect(css).not.toContain('prefers-reduced-motion')
  })
})
