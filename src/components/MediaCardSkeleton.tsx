import React from 'react';

/**
 * Layout-shaped placeholder for MediaCard grids. Renders art + two text lines so
 * the page keeps its shape while data loads instead of collapsing to a spinner.
 */
export function MediaCardSkeleton({ className = '' }: { className?: string }) {
  return (
    <div className={`animate-pulse ${className}`} aria-hidden="true">
      <div className="aspect-square w-full border border-brand-mid/30 bg-brand-mid/30" />
      <div className="mt-3 h-3.5 w-3/4 rounded bg-brand-mid/40" />
      <div className="mt-2 h-3 w-1/2 rounded bg-brand-mid/40" />
      <div className="mt-1.5 h-3 w-1/3 rounded bg-brand-mid/20" />
    </div>
  );
}

export function MediaCardSkeletonGrid({
  count = 6,
  className = 'grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6',
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div className={className} role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <MediaCardSkeleton key={i} />
      ))}
      <span className="sr-only">Loading&hellip;</span>
    </div>
  );
}