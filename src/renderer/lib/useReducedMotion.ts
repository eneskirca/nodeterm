import { resolveSystemPreference } from '@shared/system-preference'
import { useSettings } from '../state/settings'
import { REDUCED_MOTION_QUERY } from './reducedMotion'
import { useMediaQuery } from './useMediaQuery'

export function useReducedMotion(): boolean {
  const preference = useSettings((state) => state.settings.reduceMotion)
  const system = useMediaQuery(REDUCED_MOTION_QUERY)
  return resolveSystemPreference(preference, system)
}
