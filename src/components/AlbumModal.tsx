'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Loader2, Music2, X } from 'lucide-react';
import { CoverImage } from '@/components/CoverImage';
import { StatusBadge } from '@/components/StatusBadge';
import { QualityProfileSelect } from '@/components/QualityProfileSelect';
import { useQualityProfiles } from '@/components/useQualityProfiles';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';

export interface AlbumModalItem {
  foreignAlbumId: string;
  foreignArtistId?: string | null;
  title: string;
  artistName?: string | null;
  releaseDate?: string | null;
  albumType?: string | null;
  coverUrl?: string | null;
  availability?: string | null;
  trackCount?: number | null;
  trackFileCount?: number | null;
  requestError?: string | null;
}

export function AlbumModal({
  album,
  onClose,
  onRequested,
}: {
  album: AlbumModalItem | null;
  onClose: () => void;
  onRequested?: () => void;
}) {
  const { refreshAuth } = useAuth();
  const { showToast } = useToast();
  const { profiles, defaultId } = useQualityProfiles();
  const [qualityProfileId, setQualityProfileId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [fetchedDetail, setFetchedDetail] = useState<AlbumModalItem | null>(null);

  const effectiveQualityProfileId = qualityProfileId ?? defaultId;

  useEffect(() => {
    if (!album) return;
    let active = true;
    fetch(`/api/album/${encodeURIComponent(album.foreignAlbumId)}`, {
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.album) return;
        setFetchedDetail({
          foreignAlbumId: data.album.foreignAlbumId,
          foreignArtistId: data.artist?.foreignArtistId ?? album.foreignArtistId,
          title: data.album.title,
          artistName: data.artist?.title ?? album.artistName,
          releaseDate: data.album.releaseDate,
          albumType: data.album.albumType,
          coverUrl: data.album.coverUrl ?? album.coverUrl,
          availability: data.album.availability,
          trackCount: data.album.trackCount,
          trackFileCount: data.album.trackFileCount,
          requestError: data.album.request?.error ?? null,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [album]);

  const detail =
    album && fetchedDetail?.foreignAlbumId === album.foreignAlbumId
      ? fetchedDetail
      : album;

  if (!album || !detail) return null;

  const canRequest =
    !detail.availability ||
    detail.availability === 'NONE' ||
    detail.availability === 'DECLINED' ||
    detail.availability === 'FAILED';

  const year = detail.releaseDate
    ? new Date(detail.releaseDate).getFullYear()
    : null;
  const trackCount = detail.trackCount ?? 0;
  const trackFileCount = detail.trackFileCount ?? 0;
  const pct = trackCount > 0 ? Math.min(100, Math.round((trackFileCount / trackCount) * 100)) : 0;

  const submitRequest = async () => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ALBUM',
          foreignArtistId: detail.foreignArtistId ?? undefined,
          foreignAlbumId: detail.foreignAlbumId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(data.error || 'Failed to submit request', 'error');
        return;
      }
      if (data.request?.status === 'FAILED') {
        showToast(
          `Request failed in Lidarr: ${data.request.error || 'Unknown error'}`,
          'error'
        );
        setFetchedDetail((d) =>
          d
            ? { ...d, availability: 'FAILED', requestError: data.request?.error }
            : { ...detail, availability: 'FAILED', requestError: data.request?.error }
        );
      } else {
        showToast(`Requested "${detail.title}"`, 'success');
        setFetchedDetail((d) => ({
          ...(d ?? detail),
          availability:
            data.request?.status === 'PENDING' ? 'PENDING' : 'REQUESTED',
          requestError: null,
        }));
      }
      await refreshAuth();
      onRequested?.();
    } catch {
      showToast('Network error submitting request', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg overflow-hidden border border-brand-mid/50 bg-brand-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 z-10 flex h-8 w-8 items-center justify-center bg-black/50 text-brand-neutral-dark transition hover:bg-black/80 hover:text-white"
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex flex-col gap-5 p-6 sm:flex-row">
          <div className="h-40 w-40 shrink-0 overflow-hidden border border-brand-mid/40">
            <CoverImage src={detail.coverUrl} alt={detail.title} kind="album" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={detail.availability} />
              {detail.albumType && (
                <span className="border border-brand-mid/40 bg-brand-surface px-2.5 py-0.5 text-[11px] font-medium text-brand-neutral-dark">
                  {detail.albumType}
                </span>
              )}
              {year && !Number.isNaN(year) && (
                <span className="text-xs text-brand-muted">{year}</span>
              )}
            </div>

            <h3 className="mt-2.5 text-xl font-bold text-white">{detail.title}</h3>

            {detail.artistName && (
              <p className="mt-1 text-sm text-brand-secondary-light">
                {detail.foreignArtistId ? (
                  <Link
                    href={`/artist/${detail.foreignArtistId}`}
                    onClick={onClose}
                    className="hover:underline"
                  >
                    {detail.artistName}
                  </Link>
                ) : (
                  detail.artistName
                )}
              </p>
            )}

            {trackCount > 0 && (
              <div className="mt-4">
                <div className="flex justify-between text-xs text-brand-muted">
                  <span className="inline-flex items-center gap-1">
                    <Music2 className="h-3.5 w-3.5" />
                    Library tracks
                  </span>
                  <span>
                    {trackFileCount} / {trackCount} ({pct}%)
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden bg-brand-mid">
                  <div
                    className="h-full bg-brand-accent-dim transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}

            {detail.requestError && (
              <div className="mt-3 border border-brand-danger/30 bg-brand-danger/10 px-3 py-2 text-xs text-brand-danger-light">
                {detail.requestError}
              </div>
            )}

            {canRequest && (
              <QualityProfileSelect
                className="mt-4"
                profiles={profiles}
                defaultId={defaultId}
                value={effectiveQualityProfileId}
                onChange={setQualityProfileId}
                selectId="album-modal-quality-profile"
              />
            )}

            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {canRequest && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={submitRequest}
                  className="inline-flex items-center gap-2 bg-brand-secondary px-4 py-2 text-sm font-semibold text-brand-deep transition hover:bg-brand-secondary-light disabled:opacity-60 clip-oblique min-h-11"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  Request Album
                </button>
              )}

              <Link
                href={`/album/${detail.foreignAlbumId}`}
                onClick={onClose}
                className="inline-flex items-center gap-1.5 border border-brand-mid/40 bg-brand-surface px-3.5 py-2 text-sm font-medium text-brand-text transition hover:bg-brand-mid/40"
              >
                Full Page
                <ArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
