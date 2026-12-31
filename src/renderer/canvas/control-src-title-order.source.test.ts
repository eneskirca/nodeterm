import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

// The canvas-control dispatch declares `const srcTitle` partway down one long handler. A block that
// runs ABOVE that line and reads it throws a temporal-dead-zone error inside the async handler, so
// the request gets no reply at all and the caller waits out the 120 s timeout. TypeScript does not
// flag a read of a later `const` from inside a closure, and no unit test drives that handler, so
// the Claude folder-trust dialog shipped that way and was found only in the live test.
describe('canvas-control dispatch: srcTitle is not read before it is declared', () => {
  it('has no use of srcTitle above its declaration', () => {
    const src = readFileSync(join(__dirname, 'Canvas.tsx'), 'utf8').replace(/\r\n/g, '\n')
    const lines = src.split('\n')
    const decl = lines.findIndex((l) => /\bconst srcTitle\s*=/.test(l))
    expect(decl).toBeGreaterThan(0)
    const early = lines
      .slice(0, decl)
      .map((l, i) => ({ l, n: i + 1 }))
      .filter(({ l }) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      // An object key spelled `srcTitle:` is not a read of the variable.
      .filter(({ l }) => /\bsrcTitle\b(?!\s*:)/.test(l))
    expect(early.map(({ n, l }) => `${n}: ${l.trim()}`)).toEqual([])
  })
})
