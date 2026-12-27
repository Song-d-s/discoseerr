'use client';

import type { QualityProfileOption } from '@/components/useQualityProfiles';

/**
 * Controlled quality-profile picker shown wherever a request can be
 * submitted. Renders nothing until the profile list loads (single-profile
 * Lidarr instances still show it — the choice is real, just trivial).
 * The app default profile is marked in the option label so the preselected
 * state reads as a deliberate value, not an empty form field.
 */
export function QualityProfileSelect({
  profiles,
  defaultId,
  value,
  onChange,
  selectId = 'quality-profile-select',
  className = '',
}: {
  profiles: QualityProfileOption[];
  defaultId: number | null;
  value: number | null;
  onChange: (profileId: number | null) => void;
  selectId?: string;
  className?: string;
}) {
  if (profiles.length === 0) return null;

  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <label
        htmlFor={selectId}
        className="font-mono text-[10px] tracking-[0.15em] text-brand-muted uppercase"
      >
        Quality
      </label>
      <select
        id={selectId}
        value={value ?? ''}
        onChange={(e) =>
          onChange(e.target.value === '' ? null : Number(e.target.value))
        }
        aria-label="Quality profile for this request"
        className="h-11 min-h-11 border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
      >
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.id === defaultId ? ' (default)' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}
