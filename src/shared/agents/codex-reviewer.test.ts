import { describe, expect, it } from 'vitest'
import {
  CODEX_REVIEWER_DEFAULT,
  codexAutoReviewFrom,
  projectCodexReviewer,
  resolveCodexReviewer,
  withCodexReviewer
} from './codex-reviewer'
import { approvalFlags, withPermissionMode } from './approval-mode'

describe('resolveCodexReviewer', () => {
  it('is the person when nothing is recorded', () => {
    expect(CODEX_REVIEWER_DEFAULT).toBe('user')
    expect(resolveCodexReviewer(undefined, 'p1')).toBe('user')
  })
  it('a project entry beats the machine default', () => {
    const s = { default: 'auto_review' as const, projects: { p1: 'user' as const } }
    expect(resolveCodexReviewer(s, 'p1')).toBe('user')
    expect(resolveCodexReviewer(s, 'p2')).toBe('auto_review')
  })
  it('hand-edited garbage reads as absent, never as the looser policy', () => {
    const s = { default: 'yes', projects: { p1: 'always' } } as never
    expect(resolveCodexReviewer(s, 'p1')).toBe('user')
    expect(resolveCodexReviewer(s, 'constructor')).toBe('user')
    expect(resolveCodexReviewer('nonsense' as never, 'p1')).toBe('user')
  })
})

describe('withCodexReviewer', () => {
  it('sets, clears and prunes entries for projects that no longer exist', () => {
    let s = withCodexReviewer(undefined, { projectId: 'p1', policy: 'auto_review' }, ['p1', 'p2'])
    expect(s).toEqual({ projects: { p1: 'auto_review' } })
    s = withCodexReviewer({ ...s, projects: { ...s.projects, gone: 'user' } }, { projectId: 'p2', policy: 'user' }, ['p1', 'p2'])
    expect(s).toEqual({ projects: { p1: 'auto_review', p2: 'user' } })
    s = withCodexReviewer(s, { projectId: 'p1' }, ['p1', 'p2'])
    expect(projectCodexReviewer(s, 'p1')).toBeUndefined()
    expect(withCodexReviewer(s, { machineDefault: 'auto_review' }, ['p2'])).toEqual({
      default: 'auto_review',
      projects: { p2: 'user' }
    })
  })
})

describe('codexAutoReviewFrom (`codex --help`)', () => {
  it('reads the option header, not prose that mentions it', () => {
    expect(codexAutoReviewFrom('      --approve-for-me\n          Route approval requests')).toBe(true)
    expect(codexAutoReviewFrom('  -a, --ask-for-approval\n          see --approve-for-me')).toBe(false)
    expect(codexAutoReviewFrom(null)).toBeNull()
  })
})

describe('the launch-line override', () => {
  const caps = { codexApprovalValues: ['on-request', 'never'], codexReviewer: 'auto_review' as const }
  it('rides codex on-request, after the approval flag', () => {
    expect(approvalFlags('codex', 'auto', caps)).toEqual([
      '--ask-for-approval', 'on-request', '-c', 'approvals_reviewer=auto_review'
    ])
    expect(withPermissionMode('codex', 'codex', 'auto', caps)).toBe(
      'codex --ask-for-approval on-request -c approvals_reviewer=auto_review'
    )
  })
  it('is absent for never, for the person, for unknown caps and for other agents', () => {
    expect(approvalFlags('codex', 'bypassPermissions', caps)).toEqual(['--ask-for-approval', 'never'])
    expect(approvalFlags('codex', 'auto', { ...caps, codexReviewer: 'user' })).toEqual(['--ask-for-approval', 'on-request'])
    expect(approvalFlags('codex', 'auto', { codexApprovalValues: ['on-request', 'never'] })).toEqual([
      '--ask-for-approval', 'on-request'
    ])
    expect(approvalFlags('gemini', 'auto', caps)).not.toContain('-c')
  })
})
