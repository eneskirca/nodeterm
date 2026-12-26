// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { NodeTerminalApi } from '@shared/types'
import { CloneRepoDialog } from './CloneRepoDialog'
import { createSession, resetSessionsForTest, SessionProvider } from '../session/session'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  resetSessionsForTest()
  localStorage.removeItem('nodeterm.cloneParent')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetSessionsForTest()
})

// A relay tab's dialog asks the HOST core for the default folder, and a host that shares a project
// with no folder of its own refuses that question (scoped-guest-policy.ts).
it('opens with an empty folder field when the core refuses to suggest one', async () => {
  const unhandled: unknown[] = []
  const note = (reason: unknown): void => void unhandled.push(reason)
  process.on('unhandledRejection', note)
  try {
    const api = {
      git: {
        cloneDefaultParent: () => Promise.reject(new Error('This shared project has no folder on the host.')),
        onCloneProgress: () => () => {}
      }
    } as unknown as NodeTerminalApi
    const session = createSession('relay', api, 'host')
    await act(async () => {
      root.render(
        <SessionProvider session={session}>
          <CloneRepoDialog open onClose={() => {}} onCloned={() => {}} />
        </SessionProvider>
      )
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(document.querySelector<HTMLInputElement>('input[placeholder="/path/to/projects"]')?.value).toBe('')
    expect(unhandled).toEqual([])
  } finally {
    process.off('unhandledRejection', note)
  }
})
