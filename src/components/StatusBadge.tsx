import React from 'react';

/**
 * Status taxonomy in the brand system: teal means "state of the library",
 * coral means "someone acted", amber is pending, red is failure.
 * Every state carries a label and a dot, so colour is never the only signal.
 */
const STYLES: Record<string, { label: string; cls: string; dot: string }> = {
  AVAILABLE: {
    label: 'In library',
    cls: 'border-brand-accent/40 bg-brand-accent/10 text-brand-accent',
    dot: 'bg-brand-accent',
  },
  COMPLETED: {
    label: 'Complete',
    cls: 'border-brand-accent/40 bg-brand-accent/10 text-brand-accent',
    dot: 'bg-brand-accent',
  },
  PARTIAL: {
    // Incomplete library coverage reads as "attention", not success.
    label: 'Partial',
    cls: 'border-brand-warn/40 bg-brand-warn/5 text-brand-warn',
    dot: 'bg-brand-warn/70',
  },
  DOWNLOADING: {
    label: 'Downloading',
    cls: 'border-brand-accent/40 bg-brand-accent/10 text-brand-accent',
    dot: 'bg-brand-accent animate-pulse',
  },
  REQUESTED: {
    label: 'Requested',
    cls: 'border-brand-mid/60 bg-transparent text-brand-neutral-dark',
    dot: 'bg-brand-neutral-dark/50',
  },
  APPROVED: {
    label: 'Approved',
    cls: 'border-brand-accent/40 bg-brand-accent/10 text-brand-accent',
    dot: 'bg-brand-accent',
  },
  PENDING: {
    label: 'Pending',
    cls: 'border-brand-warn/40 bg-brand-warn/10 text-brand-warn',
    dot: 'bg-brand-warn',
  },
  FAILED: {
    label: 'Failed',
    cls: 'border-brand-danger/50 bg-brand-danger/10 text-brand-danger-light',
    dot: 'bg-brand-danger',
  },
  DECLINED: {
    label: 'Declined',
    cls: 'border-brand-mid/60 bg-transparent text-brand-muted',
    dot: 'bg-brand-muted/50',
  },
};

export function StatusBadge({
  status,
  className = '',
}: {
  status?: string | null;
  className?: string;
}) {
  if (!status || status === 'NONE') return null;
  const entry = STYLES[status.toUpperCase()] ?? {
    label: status,
    cls: 'border-brand-mid/60 bg-transparent text-brand-neutral-dark',
    dot: 'bg-brand-muted',
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[10px] tracking-[0.15em] uppercase ${entry.cls} ${className}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${entry.dot}`} aria-hidden="true" />
      {entry.label}
    </span>
  );
}