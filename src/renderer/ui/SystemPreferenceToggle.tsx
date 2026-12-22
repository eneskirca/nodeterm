import { useId } from 'react'
import type { SystemPreference } from '@shared/system-preference'

const POSITIONS = ['off', 'system', 'on'] as const
const LABELS = { off: 'Off', system: 'System Preference', on: 'On' } as const

function SystemIcon(): React.JSX.Element {
  return (
    <svg className="system-preference-monitor" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8m-4-4v4" />
    </svg>
  )
}

export function SystemPreferenceToggle({
  value,
  onChange,
  ariaLabel
}: {
  value: SystemPreference
  onChange: (value: SystemPreference) => void
  ariaLabel: string
}): React.JSX.Element {
  const group = useId()

  return (
    <div className="system-preference-control">
      <svg className="system-preference-off-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 7h10M2 12h17m-5-5 5 5-5 5M5 17h5" />
      </svg>
      <div className="system-preference-switch" role="radiogroup" aria-label={ariaLabel}>
        <span className="system-preference-track" aria-hidden="true"><SystemIcon /></span>
        {POSITIONS.map((position) => (
          <label key={position} title={LABELS[position]}>
            <input
              className="sr-only"
              type="radio"
              name={group}
              value={position}
              checked={value === position}
              onChange={() => onChange(position)}
            />
            <span className="sr-only">{LABELS[position]}</span>
          </label>
        ))}
        <span className="system-preference-knob" aria-hidden="true"><SystemIcon /></span>
      </div>
      <svg className="system-preference-on-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 6v12m6-12v12" />
      </svg>
    </div>
  )
}
