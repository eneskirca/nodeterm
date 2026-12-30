import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { fakePlatform } from '../platform-fake'
import { initPlatform, resetPlatformForTests } from '../platform'
import { renderMessageOutcome } from './agent-messaging'
import { RETRYABLE } from './agent-message-decide'
import {
  localTmuxOwnerBinding,
  paneOwnerProject,
  paneOwnershipSettled,
  persistPaneOwner,
  resetPaneOwnershipForTests,
  restorePaneOwner,
  shouldRecordOwnership
} from './pane-ownership'

/**
 * The `unproven-target-owner` refusal told its caller to do something that does not work, and
 * nothing in a 11k-test suite noticed — because no test read the sentence.
 *
 * It said: "Re-open the target node so its owner is recorded, then try again." Ownership is
 * recorded ONLY on a genuine fresh spawn (`shouldRecordOwnership`, `fresh === true`), and after an
 * app restart the session has survived, so re-opening ATTACHES to it and records nothing. A caller
 * that obeyed got the identical refusal, forever.
 *
 * Its replacement then said an app restart leaves a pane unproven and only ending the session
 * helps. The restart record (issue #1152) made THAT half false: an attach still records nothing,
 * but it restores the owner of a session this installation started.
 *
 * These assertions pin the sentence against the MECHANISM rather than against itself: each claim
 * in the prose is paired with the function that makes it true. That is the shape that would have
 * caught both earlier versions — see the repo's rule about claims written ahead of the mechanism.
 */
const refusal = (): string => {
  const r = renderMessageOutcome({
    kind: 'notPermitted',
    reason: 'unproven-target-owner'
  } as Parameters<typeof renderMessageOutcome>[0])
  return r.error ?? ''
}

const SECRET = Buffer.alloc(32, 3)
const SESSION = localTmuxOwnerBinding('4242|$1|1700000000')
const ANOTHER_SESSION = localTmuxOwnerBinding('4242|$2|1700000050')
let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodeterm-unproven-text-'))
  resetPlatformForTests()
  initPlatform(fakePlatform({ userDataDir: dir }))
  resetPaneOwnershipForTests()
})

afterEach(async () => {
  await paneOwnershipSettled()
  resetPaneOwnershipForTests()
  resetPlatformForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the unproven-target-owner refusal describes remedies that exist', () => {
  it('does not tell the caller to re-open the node', () => {
    // The false remedy, in the two spellings it could come back as.
    expect(refusal().toLowerCase()).not.toContain('re-open')
    expect(refusal().toLowerCase()).not.toContain('reopen')
  })

  it('says attaching to a session the app did not start proves nothing — and the mechanism agrees', async () => {
    expect(refusal().toLowerCase()).toContain('attaching to a session the app did not start proves nothing')
    // An attach is `fresh === false`, and the gate refuses to record it; a genuine fresh spawn is
    // what records. If this ever flips, the sentence becomes a lie again and this is what says so.
    expect(shouldRecordOwnership(false, 'nt-x', 'proj-1')).toBe(false)
    expect(shouldRecordOwnership(true, 'nt-x', 'proj-1')).toBe(true)
    // And with no record of a spawn, an attach has nothing to restore from.
    expect(await restorePaneOwner('node-1', 'proj-1', SESSION, SECRET)).toBe(false)
    expect(paneOwnerProject('node-1')).toBeUndefined()
  })

  it('says attaching to the SAME session after an app restart proves it again — and the mechanism agrees', async () => {
    expect(refusal().toLowerCase()).toContain('attaches to that same session after an app restart')
    // The spawn's record, then a restart (the in-memory ledger is gone), then the attach.
    await persistPaneOwner('node-1', 'proj-1', SESSION, SECRET)
    resetPaneOwnershipForTests()
    expect(await restorePaneOwner('node-1', 'proj-1', SESSION, SECRET)).toBe(true)
    expect(paneOwnerProject('node-1')).toBe('proj-1')
    // "That same session" is load-bearing: another session under the node's name is not restored.
    resetPaneOwnershipForTests()
    expect(await restorePaneOwner('node-1', 'proj-1', ANOTHER_SESSION, SECRET)).toBe(false)
  })

  it('names the two remedies that do work, and whose job they are', () => {
    const text = refusal().toLowerCase()
    // Attaching is what restores a recorded owner, and the app attaches when the project is shown…
    expect(text).toMatch(/showing the target's project once/)
    // …and a NEW session is the only thing that records one where there is no usable record.
    expect(text).toContain('"restart agent and shell"')
    expect(text).toMatch(/ends the session and starts a new one/)
    // Both are human actions: the caller is a language model that cannot do either.
    expect(text).toContain('user')
  })

  it('names the menu action by the label the app shows, and warns off the one that looks alike', () => {
    // The sentence quotes a UI label, and a label is renamed without anyone thinking of this file.
    // The renderer owns the string and core cannot import it, so this reads the source: the only
    // claim it backs is "a menu row with this exact label exists" (what the row DOES is measured in
    // pty-pane-ownership.test.ts and pane-ownership-restart.realtmux.test.ts: a recycle and its
    // respawn are a fresh spawn, which records the owner).
    const menu = fs.readFileSync(
      path.join(__dirname, '..', '..', 'renderer', 'lib', 'nodeActionItems.tsx'),
      'utf8'
    )
    expect(menu).toContain("label: 'Restart agent and shell'")
    expect(menu).toContain("label: 'Restart agent',")
    expect(refusal()).toContain('"Restart agent and shell"')
    // "Restart agent" relaunches in the same session; following it would change nothing.
    expect(refusal()).toMatch(/a plain "Restart agent" keeps the old session and changes nothing/)
  })

  it('no longer blames the app restart itself', () => {
    // True before the restart record, false since: a recorded session is proven again on attach.
    expect(refusal().toLowerCase()).not.toContain('an app restart leaves it unproven')
  })

  it('spells out no retry advice of its own — that comes from RETRYABLE', () => {
    // `renderMessageOutcome` appends "Do not retry." / "Retryable — …" from the table. A sentence
    // carrying its own "then try again" both duplicated it and contradicted it.
    expect(RETRYABLE.notPermitted).toBe(false)
    expect(refusal()).toContain('Do not retry.')
    // The refusal's OWN half (before the appended advice) must not invite a retry.
    const own = refusal().split('Do not retry.')[0]
    expect(own.toLowerCase()).not.toContain('try again')
    expect(own.toLowerCase()).not.toContain('retry')
  })
})
