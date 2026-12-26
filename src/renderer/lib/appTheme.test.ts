import { describe, it, expect } from 'vitest'
import { isLiquidGlass, resolveAppTheme } from './appTheme'

describe('resolveAppTheme', () => {
  it('follows the system color scheme', () => {
    expect(resolveAppTheme('system', true)).toBe('dark')
    expect(resolveAppTheme('system', false)).toBe('light')
  })

  it('honors an explicit override in either system appearance', () => {
    expect(resolveAppTheme('on', false)).toBe('dark')
    expect(resolveAppTheme('off', true)).toBe('light')
  })

  it('follows the system for missing or unrecognized preferences', () => {
    expect(resolveAppTheme('sepia', true)).toBe('dark')
    expect(resolveAppTheme(undefined, false)).toBe('light')
  })
})

it('enables Liquid Glass only for the liquid-glass value', () => {
  expect(isLiquidGlass('liquid-glass')).toBe(true)
  for (const v of ['auto', 'dark', 'light', undefined, true]) expect(isLiquidGlass(v)).toBe(false)
})
