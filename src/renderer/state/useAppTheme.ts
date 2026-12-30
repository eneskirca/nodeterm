import { useSettings } from './settings'
import { resolveAppTheme, type ResolvedAppTheme } from '../lib/appTheme'
import { useMediaQuery } from '../lib/useMediaQuery'

/** The resolved app palette, shared by CSS chrome, Monaco and other JS consumers. */
export function useAppTheme(): ResolvedAppTheme {
  const preference = useSettings((s) => s.settings.appDarkMode)
  const systemPrefersDark = useMediaQuery('(prefers-color-scheme: dark)', true)
  return resolveAppTheme(preference, systemPrefersDark)
}
