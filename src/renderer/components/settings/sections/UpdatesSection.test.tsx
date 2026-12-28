// @vitest-environment jsdom
// The "Download and install updates automatically" switch (issue #898): a desktop row, absent from
// the Server Edition (page and search alike), and only a literal `false` reads as off.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runtime = vi.hoisted(() => ({ browser: false }))
vi.mock('@renderer/bridge/runtime', async (orig) => ({
  ...(await orig<typeof import('@renderer/bridge/runtime')>()),
  isBrowserRuntime: () => runtime.browser
}))

const LABEL = 'Download and install updates automatically'
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

async function mount(autoInstallUpdates: unknown): Promise<typeof import('../../../state/settings')> {
  vi.resetModules() // the row's visibility is decided once, at module load
  const settings = await import('../../../state/settings')
  settings.useSettings.setState({
    settings: { ...DEFAULT_SETTINGS, autoInstallUpdates: autoInstallUpdates as boolean }
  })
  const { UpdatesSection } = await import('./UpdatesSection')
  await act(async () => {
    root = createRoot(container)
    root.render(<UpdatesSection isActive />)
  })
  return settings
}
const control = (): HTMLElement | null => container.querySelector(`[aria-label="${LABEL}"]`)

beforeEach(() => {
  runtime.browser = false
  ;(window as unknown as { nodeTerminal: unknown }).nodeTerminal = {
    updates: { getVersion: () => Promise.resolve('0.5.0'), check: () => {} },
    settings: { save: () => Promise.resolve() }
  }
  container = document.createElement('div')
  document.body.appendChild(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('Settings → Updates', () => {
  it('desktop: on by default, and a click writes a literal false', async () => {
    const s = await mount(undefined)
    expect(control()?.getAttribute('aria-checked')).toBe('true')
    act(() => control()!.click())
    expect(s.useSettings.getState().settings.autoInstallUpdates).toBe(false)
    expect(control()?.getAttribute('aria-checked')).toBe('false')
  })

  it('a hand-edited non-boolean shows what main does with it: on', async () => {
    await mount('no')
    expect(control()?.getAttribute('aria-checked')).toBe('true')
  })

  it('Server Edition: no switch, because there is no updater', async () => {
    runtime.browser = true
    await mount(true)
    expect(container.textContent).toContain('Check for updates')
    expect(control()).toBeNull()
  })
})
