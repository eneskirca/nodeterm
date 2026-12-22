export type SystemPreference = 'on' | 'system' | 'off'

export function normalizeSystemPreference(value: unknown): SystemPreference {
  return value === 'on' || value === 'off' ? value : 'system'
}

export function resolveSystemPreference(value: unknown, system: boolean): boolean {
  const preference = normalizeSystemPreference(value)
  return preference === 'system' ? system : preference === 'on'
}
