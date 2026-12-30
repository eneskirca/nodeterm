import { useCallback, useSyncExternalStore } from 'react'
import { systemMediaQuery } from './systemMediaQuery'

export function useMediaQuery(query: string, fallback = false): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = systemMediaQuery(query)
    media?.addEventListener?.('change', onChange)
    return () => media?.removeEventListener?.('change', onChange)
  }, [query])
  return useSyncExternalStore(subscribe, () => systemMediaQuery(query)?.matches ?? fallback)
}
