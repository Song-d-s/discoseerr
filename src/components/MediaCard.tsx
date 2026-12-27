'use client';

import React from 'react';
import Link from 'next/link';
import { Loader2, Plus } from 'lucide-react';
import { CoverImage } from '@/components/CoverImage';
import { StatusBadge } from '@/components/StatusBadge';

export interface MediaCardProps {
  kind: 'artist' | 'album';
  title: string;
  subtitle?: string | null;
  meta?: string | null;
  coverUrl?: string | null;
  availability?: string | null;
  href?: string;
  onClick?: () => void;
  onRequest?: () => void;
  requesting?: boolean;
}

export function MediaCard({
  kind,
  title,
  subtitle,
  meta,
  coverUrl,
  availability,
  href,
  onClick,
  onRequest,
  requesting,
}: MediaCardProps) {
  const canRequest =
    Boolean(onRequest) &&
    (!availability ||
      availability === 'NONE' ||
      availability === 'DECLINED' ||
      availability === 'FAILED');

  // Scrim behind the badge keeps the label legible on light artwork.
  const artBlock = (
    <div className="relative aspect-square w-full overflow-hidden bg-brand-surface">
      <CoverImage
        src={coverUrl}
        alt={title}
        kind={kind}
        className="transition-transform duration-300 group-hover:scale-[1.02]"
      />
      {availability && availability !== 'NONE' && (
        <div className="absolute top-0 left-0 bg-brand-deep/85 px-2 py-1 backdrop-blur-sm">
          <StatusBadge status={availability} />
        </div>
      )}
    </div>
  );

  return (
    <div className="group flex flex-col border border-brand-mid/40 bg-brand-surface/60 transition-colors hover:border-brand-secondary/60 hover:bg-brand-surface">
      {href ? (
        <Link href={href} className="block focus-visible:outline-offset-0">
          {artBlock}
        </Link>
      ) : (
        <button type="button" onClick={onClick} className="block w-full text-left">
          {artBlock}
        </button>
      )}

      <div className="flex flex-1 flex-col border-t border-brand-mid/30 p-3">
        {href ? (
          <Link
            href={href}
            className="line-clamp-1 py-2 font-display text-sm font-semibold text-white transition-colors group-hover:text-brand-secondary"
            title={title}
          >
            {title}
          </Link>
        ) : (
          <button
            type="button"
            onClick={onClick}
            className="line-clamp-1 py-2 text-left font-display text-sm font-semibold text-white transition-colors group-hover:text-brand-secondary"
            title={title}
          >
            {title}
          </button>
        )}

        {subtitle && (
          <p className="mt-1 line-clamp-1 text-xs text-brand-muted" title={subtitle}>
            {subtitle}
          </p>
        )}
        {meta && (
          <p
            className="mt-1 truncate font-mono text-[10px] tracking-[0.1em] text-brand-neutral-dark/80 uppercase"
            title={meta}
          >
            {meta}
          </p>
        )}

        {canRequest && (
          <button
            type="button"
            disabled={requesting}
            onClick={onRequest}
            className="mt-3 inline-flex w-full items-center justify-center gap-1.5 bg-brand-secondary px-3 font-display text-xs font-semibold text-brand-deep transition-colors hover:bg-brand-secondary-light disabled:opacity-60"
          >
            {requesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {requesting ? 'Requesting' : 'Request'}
          </button>
        )}
      </div>
    </div>
  );
}