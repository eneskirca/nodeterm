// Three call sites that cannot be mounted in a test (Canvas, and the two shells' bootstraps), each
// one line that nothing else would miss. The rules themselves are behaviour-tested in
// lib/nodeActionItems.test.tsx and core/agent-status-mirror.test.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string): string => readFileSync(join(__dirname, '../..', rel), 'utf8')

describe('system login names — wiring', () => {
  it('the new-Codex menu names the system row of the machine the project runs on', () => {
    const src = read('renderer/canvas/Canvas.tsx')
    expect(src).toMatch(/const codexSystemLabel = systemCodexDisplayFor\(codexHostKey\)/)
    expect(src).toMatch(/refreshSystemCodexFor\(codexHostKey, connectedProjectIdForHost\)/)
    expect(src).toMatch(/label: codexSystemLabel,/)
  })

  it.each([
    ['desktop', 'main/index.ts'],
    ['Server Edition', 'server/handlers/index.ts']
  ])('the %s shell gives the phone mirror the Claude system label', (_name, file) => {
    const call = read(file).match(/setMirrorUsageProvider\(\(\) =>\s*buildMirrorUsage\(([\s\S]*?)\n {2,4}\)\n/)
    expect(call?.[1]).toMatch(/Date\.now\(\),\s*\S+\.systemAccountLabel/)
  })
})
