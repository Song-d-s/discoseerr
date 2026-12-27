'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Loader2, Play, Plus, Sparkles, Square, X } from 'lucide-react';
import { CoverImage } from '@/components/CoverImage';
import { StatusBadge } from '@/components/StatusBadge';
import type { DiscoveryCandidate } from '@/lib/discovery/engine';

export interface DiscoveryArtistCardProps {
  item: DiscoveryCandidate;
  availability?: string | null;
  showFeedbackControls?: boolean;
  badgeLabel?: string;
  previewState: 'idle' | 'loading' | 'playing';
  previewProgress?: number;
  previewTrackTitle?: string | null;
  onTogglePreview: (item: DiscoveryCandidate) => void;
  onRequest: (item: DiscoveryCandidate) => void;
  onFeedback?: (item: DiscoveryCandidate, action: 'TUNE_IN' | 'DISMISS') => void;
  feedbackBusy?: boolean;
}

export function DiscoveryArtistCard({
  item,
  availability,
  showFeedbackControls = false,
  badgeLabel,
  previewState,
  previewProgress = 0,
  previewTrackTitle,
  onTogglePreview,
  onRequest,
  onFeedback,
  feedbackBusy = false,
}: DiscoveryArtistCardProps) {
  const canRequest =
    !availability ||
    availability === 'NONE' ||
    availability === 'PARTIAL' ||
    availability === 'DECLINED' ||
    availability === 'FAILED';

  const pillText =
    badgeLabel ??
    (item.libraryLinkCount && item.libraryLinkCount >= 2
      ? `${item.libraryLinkCount} links`
      : `${item.matchPercent}% match`);

  const subtitle =
    item.comment || item.artistType || 'Artist';

  return (
    <div className="group flex flex-col border border-brand-mid/40 bg-brand-surface/60 transition-colors hover:border-brand-secondary/60 hover:bg-brand-surface">
      <div className="relative aspect-square w-full overflow-hidden bg-brand-surface">
        <Link
          href={`/artist/${item.foreignArtistId}`}
          className="block h-full w-full focus-visible:outline-offset-0"
        >
          <CoverImage
            src={item.coverUrl}
            alt={item.title}
            kind="artist"
            className="transition-transform duration-300 group-hover:scale-[1.02]"
          />
        </Link>

        {/* Top-left match / provenance & optional library status badge */}
        <div className="pointer-events-none absolute top-0 left-0 flex flex-wrap items-center gap-1.5 bg-brand-deep/90 px-2 py-1 backdrop-blur-sm">
          <span className="font-mono text-[10px] font-medium tracking-[0.12em] text-brand-accent uppercase">
            {pillText}
          </span>
          {item.hop === 2 && (
            <span className="border-l border-brand-mid/60 pl-1.5 font-mono text-[9px] tracking-[0.12em] text-brand-neutral-dark uppercase">
              2-Hop
            </span>
          )}
          {availability && availability !== 'NONE' && (
            <span className="border-l border-brand-mid/60 pl-1.5">
              <StatusBadge status={availability} />
            </span>
          )}
        </div>

        {/* Bottom-right 30s audio preview trigger */}
        <button
          type="button"
          onClick={() => onTogglePreview(item)}
          aria-label={
            previewState === 'playing'
              ? `Stop preview for ${item.title}`
              : `Play 30 second preview for ${item.title}`
          }
          title={
            previewState === 'playing'
              ? 'Stop 30s preview'
              : 'Play 30s track preview'
          }
          className={`absolute right-2 bottom-2 flex h-11 w-11 items-center justify-center border transition-colors ${
            previewState === 'playing'
              ? 'border-brand-accent bg-brand-accent text-brand-deep'
              : 'border-brand-mid/70 bg-brand-deep/90 text-white hover:border-brand-accent hover:text-brand-accent'
          }`}
        >
          {previewState === 'loading' ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : previewState === 'playing' ? (
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          ) : (
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
          )}
        </button>

        {/* Live preview progress track bar */}
        {previewState === 'playing' && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-brand-deep/80"
            aria-hidden="true"
          >
            <div
              className="h-full bg-brand-accent transition-[width] duration-150"
              style={{ width: `${Math.min(100, Math.max(0, previewProgress))}%` }}
            />
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col border-t border-brand-mid/30 p-3">
        <Link
          href={`/artist/${item.foreignArtistId}`}
          className="line-clamp-1 py-1 font-display text-sm font-semibold text-white transition-colors group-hover:text-brand-secondary"
          title={item.title}
        >
          {item.title}
        </Link>

        {previewState === 'playing' && previewTrackTitle ? (
          <p
            className="mt-0.5 truncate font-mono text-[10px] tracking-[0.06em] text-brand-accent uppercase"
            title={previewTrackTitle}
          >
            Preview: {previewTrackTitle}
          </p>
        ) : (
          <p className="mt-0.5 line-clamp-1 text-xs text-brand-muted" title={subtitle}>
            {subtitle}
          </p>
        )}

        <p
          className="mt-1.5 line-clamp-2 font-mono text-[10px] tracking-[0.08em] text-brand-secondary-light/95 uppercase"
          title={item.reason}
        >
          {item.reason}
        </p>

        <div className="mt-auto space-y-1.5 pt-3">
          {canRequest ? (
            <button
              type="button"
              onClick={() => onRequest(item)}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 bg-brand-secondary px-3 font-display text-xs font-semibold text-brand-deep transition-colors hover:bg-brand-secondary-light"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Request
            </button>
          ) : (
            <Link
              href={`/artist/${item.foreignArtistId}`}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 border border-brand-mid/50 bg-brand-deep/60 px-3 font-display text-xs font-semibold text-brand-neutral-dark transition-colors hover:border-brand-secondary hover:text-white"
            >
              Open Artist
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          )}

          {showFeedbackControls && onFeedback && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={feedbackBusy}
                onClick={() => onFeedback(item, 'TUNE_IN')}
                aria-label={`More like ${item.title}`}
                title="Dial queue deeper into artists like this"
                className={`inline-flex min-h-11 items-center justify-center gap-1 border px-2 font-mono text-[10px] tracking-[0.1em] uppercase transition-colors disabled:opacity-50 ${
                  item.tunedIn
                    ? 'border-brand-accent/70 bg-brand-accent/15 text-brand-accent'
                    : 'border-brand-mid/50 bg-brand-deep/60 text-brand-neutral-dark hover:border-brand-accent hover:text-brand-accent'
                }`}
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {item.tunedIn ? 'Tuned' : 'More'}
              </button>

              <button
                type="button"
                disabled={feedbackBusy}
                onClick={() => onFeedback(item, 'DISMISS')}
                aria-label={`Not for me: ${item.title}`}
                title="Hide and steer away from this cluster"
                className="inline-flex min-h-11 items-center justify-center gap-1 border border-brand-mid/50 bg-brand-deep/60 px-2 font-mono text-[10px] tracking-[0.1em] text-brand-muted uppercase transition-colors hover:border-brand-danger/60 hover:text-brand-danger-light disabled:opacity-50"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Skip
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
