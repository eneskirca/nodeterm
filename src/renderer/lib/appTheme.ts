import { normalizeSystemPreference, resolveSystemPreference } from '@shared/system-preference'

// Also read by theme-first-paint.js, before the app can load settings through the bridge.
export const APP_COLOR_SCHEME_CACHE = 'nt:app-color-scheme'

export function appColorScheme(preference: unknown): 'light' | 'dark' | 'light dark' {
  const mode = normalizeSystemPreference(preference)
  if (mode === 'system') return 'light dark'
  return mode === 'on' ? 'dark' : 'light'
}

export function isLiquidGlass(pref: unknown): boolean {
  return pref === 'liquid-glass'
}

export type ResolvedAppTheme = 'dark' | 'light'

export function resolveAppTheme(preference: unknown, systemPrefersDark: boolean): ResolvedAppTheme {
  return resolveSystemPreference(preference, systemPrefersDark) ? 'dark' : 'light'
}

/**
 * Monaco's built-in theme for an app appearance.
 *
 * Monaco's theme is GLOBAL, not per-editor: the `theme` option on create sets it for every
 * instance. So editor and diff nodes both pass this at create AND re-assert it on change — from
 * whichever of them is mounted — rather than trying to own it individually.
 */
export function monacoTheme(theme: ResolvedAppTheme): 'vs' | 'vs-dark' {
  return theme === 'light' ? 'vs' : 'vs-dark'
}
