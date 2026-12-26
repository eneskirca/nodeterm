import { useId } from 'react'
import type { SystemPreference } from '@shared/system-preference'

const POSITIONS = ['off', 'system', 'on'] as const
const LABELS = {
  theme: { off: 'Light', system: 'System Preference', on: 'Dark' },
  motion: { off: 'Off', system: 'System Preference', on: 'On' }
} as const

function SystemIcon(): React.JSX.Element {
  return (
    <svg className="system-preference-monitor" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8m-4-4v4" />
    </svg>
  )
}

export function SystemPreferenceToggle({
  kind,
  value,
  onChange,
  ariaLabel
}: {
  kind: 'theme' | 'motion'
  value: SystemPreference
  onChange: (value: SystemPreference) => void
  ariaLabel: string
}): React.JSX.Element {
  const group = useId()
  const labels = LABELS[kind]

  return (
    <div className="system-preference-control" data-kind={kind}>
      <svg className="system-preference-off-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {kind === 'theme' ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </>
        ) : (
          <path d="M3 7h10M2 12h17m-5-5 5 5-5 5M5 17h5" />
        )}
      </svg>
      <div className="system-preference-switch" role="radiogroup" aria-label={ariaLabel}>
        <span className="system-preference-track" aria-hidden="true"><SystemIcon /></span>
        {POSITIONS.map((position) => (
          <label key={position} title={labels[position]}>
            <input
              className="sr-only"
              type="radio"
              name={group}
              value={position}
              checked={value === position}
              onChange={() => onChange(position)}
            />
            <span className="sr-only">{labels[position]}</span>
          </label>
        ))}
        <span className="system-preference-knob" aria-hidden="true"><SystemIcon /></span>
      </div>
      <svg className="system-preference-on-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {kind === 'theme' ? (
          <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
        ) : (
          <path d="M9 6v12m6-12v12" />
        )}
      </svg>
    </div>
  )
}
