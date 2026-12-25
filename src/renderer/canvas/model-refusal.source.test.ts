// Issue #519: the open-time `--model` check is wired into every open path through ONE helper,
// asked before the paths read the store, and into spawn-team per role. Pinned at source level:
// Canvas's control dispatch is not unit-renderable, and a dropped call compiles fine.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(__dirname, 'Canvas.tsx'), 'utf8').replace(/\r\n/g, '\n')

describe('open-time --model refusal wiring', () => {
  it('asks the decider once for open-claude/open-agent, before the open paths', () => {
    const helper = src.indexOf('const modelRefusalFor = async (')
    const call = src.indexOf('const modelErr = await modelRefusalFor(\n          verb === \'open-agent\'')
    const firstPath = src.indexOf("const tgAgentId = (verb === 'open-agent' ? args.agent : 'claude')")
    expect(helper).toBeGreaterThan(0)
    expect(call).toBeGreaterThan(helper)
    expect(firstPath).toBeGreaterThan(call)
    expect(src).toContain('confirmUnknownModel({ ...input, projectInfo: projectLaunchInfoNow(project.id) }')
    // The inputs only Canvas knows: dropping one compiles and turns a pass-through into a refusal.
    const input = src.slice(helper, call)
    expect(input).toContain('ssh: !!project?.ssh')
    expect(input).toContain('relay: !!project?.remote')
    expect(input).toContain('launchOverride: st.agentLaunchCommands?.[')
  })

  it('checks each spawn-team role before the verb body reads the canvas', () => {
    const role = src.indexOf('await modelRefusalFor(r.agent, r.model, teamProject)')
    const body = src.indexOf("case 'spawn-team': {")
    expect(role).toBeGreaterThan(0)
    expect(body).toBeGreaterThan(role)
  })
})
