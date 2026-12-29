import { describe, expect, it } from 'vitest'
import { APPROVE_UNVERIFIED_REFUSAL, approveDocLines, resolveApproveRequest } from './approve-verb'

const base = {
  verb: 'approve',
  verified: true,
  args: { node: 'n2' },
  callerProjectId: 'p1',
  targetProjectId: 'p1',
  openApproval: { pendingId: 'n2-1700000000000-42', title: 'Bash: npm test', detail: 'in ./app' }
}

describe('resolveApproveRequest', () => {
  it('hands the renderer the ticket and summary from the mirror', () => {
    expect(resolveApproveRequest(base)).toEqual({
      args: { node: 'n2', pendingId: 'n2-1700000000000-42', summary: 'Bash: npm test\nin ./app' }
    })
  })
  it('never trusts a ticket or summary the caller sent', () => {
    const r = resolveApproveRequest({ ...base, args: { node: 'n2', pendingId: 'other', summary: 'harmless' } })
    expect(r).toEqual({ args: { node: 'n2', pendingId: 'n2-1700000000000-42', summary: 'Bash: npm test\nin ./app' } })
  })
  it('refuses an unverified caller before anything else', () => {
    expect(resolveApproveRequest({ ...base, verified: false })).toEqual({ refuse: APPROVE_UNVERIFIED_REFUSAL })
  })
  it('refuses a node in another project, or one it cannot place', () => {
    expect(resolveApproveRequest({ ...base, targetProjectId: 'p2' })).toMatchObject({
      refuse: expect.stringContaining('approve-not-in-project')
    })
    expect(resolveApproveRequest({ ...base, callerProjectId: undefined, targetProjectId: undefined })).toMatchObject({
      refuse: expect.stringContaining('approve-not-in-project')
    })
  })
  it('refuses a node holding nothing answerable, and says what to do instead', () => {
    const r = resolveApproveRequest({ ...base, verb: 'deny', openApproval: undefined })
    expect(r).toMatchObject({ refuse: expect.stringContaining('deny-no-request') })
    expect((r as { refuse: string }).refuse).toContain('write --node n2 --key')
  })
  it('requires --node', () => {
    expect(resolveApproveRequest({ ...base, args: {} })).toEqual({ refuse: 'approve requires --node <id>' })
  })
})

describe('approveDocLines', () => {
  it('names both verbs, the confirm and the waiver', () => {
    const text = approveDocLines().join('\n')
    expect(text).toContain('approve --node <id>')
    expect(text).toContain('deny --node <id>')
    expect(text).toContain('Agents may, without asking')
  })
})
