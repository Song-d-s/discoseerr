import React from 'react';

/**
 * Brand signature device: a 32px coral hairline followed by an uppercase
 * monospace label at 0.3em tracking. Opens every section.
 */
export function Eyebrow({
  children,
  className = '',
  tone = 'secondary',
}: {
  children: React.ReactNode;
  className?: string;
  tone?: 'secondary' | 'muted';
}) {
  const rule = tone === 'secondary' ? 'bg-brand-secondary' : 'bg-brand-mid';
  const text = tone === 'secondary' ? 'text-brand-secondary' : 'text-brand-muted';
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <span className={`h-px w-8 ${rule}`} aria-hidden="true" />
      <span className={`font-mono text-[11px] tracking-[0.3em] uppercase ${text}`}>{children}</span>
    </div>
  );
}