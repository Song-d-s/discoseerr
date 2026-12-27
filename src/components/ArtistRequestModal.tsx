'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Disc,
  Disc3,
  Loader2,
  Plus,
  X,
} from 'lucide-react';
import { CoverImage } from '@/components/CoverImage';
import { StatusBadge } from '@/components/StatusBadge';
import { QualityProfileSelect } from '@/components/QualityProfileSelect';
import { useQualityProfiles } from '@/components/useQualityProfiles';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';

export interface ArtistRequestTarget {
  foreignArtistId: string;
  title: string;
  coverUrl?: string | null;
  subtitle?: string | null;
  reason?: string | null;
}

interface ModalAlbumItem {
  foreignAlbumId: string;
  title: string;
  albumType: string;
  secondaryTypes: string[];
  releaseDate: string | null;
  coverUrl: string | null;
  trackCount: number | null;
  trackFileCount: number;
  availability: string;
}

interface ArtistLookupResponse {
  artist: {
    foreignArtistId: string;
    title: string;
    coverUrl: string | null;
    availability: string;
    overview: string | null;
    genres: string[];
  };
  albums: ModalAlbumItem[];
}

function ArtistRequestModalBody({
  artist,
  onClose,
  onRequested,
}: {
  artist: ArtistRequestTarget;
  onClose: () => void;
  onRequested?: (foreignArtistId: string, kind: 'ARTIST' | 'ALBUM') => void;
}) {
  const { refreshAuth } = useAuth();
  const { showToast } = useToast();

  const { profiles, defaultId } = useQualityProfiles();
  const [qualityProfileId, setQualityProfileId] = useState<number | null>(null);
  const effectiveQualityProfileId = qualityProfileId ?? defaultId;

  const [mode, setMode] = useState<'albums' | 'discography'>('albums');
  const [releaseFilter, setReleaseFilter] = useState<'studio' | 'all'>('studio');
  const [loadingAlbums, setLoadingAlbums] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ArtistLookupResponse | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    fetch(`/api/artist/${encodeURIComponent(artist.foreignArtistId)}`, {
      cache: 'no-store',
    })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (ArtistLookupResponse & { error?: string })
          | null;
        if (!active) return;
        if (!res.ok || !json?.artist) {
          setLoadError(json?.error || 'Could not load albums from Lidarr');
          return;
        }
        setDetail(json);
      })
      .catch(() => {
        if (active) setLoadError('Network error loading artist discography');
      })
      .finally(() => {
        if (active) setLoadingAlbums(false);
      });

    return () => {
      active = false;
    };
  }, [artist.foreignArtistId]);

  const albums = detail?.albums ?? [];
  const studioCount = albums.filter(
    (a) => a.albumType === 'Album' || a.albumType === 'EP'
  ).length;
  const visibleAlbums =
    releaseFilter === 'studio' && studioCount > 0
      ? albums.filter((a) => a.albumType === 'Album' || a.albumType === 'EP')
      : albums;

  const canRequestStatus = (avail?: string | null) =>
    !avail || avail === 'NONE' || avail === 'DECLINED' || avail === 'FAILED';

  const requestAlbum = async (album: ModalAlbumItem) => {
    setSubmittingId(album.foreignAlbumId);
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ALBUM',
          foreignArtistId: artist.foreignArtistId,
          foreignAlbumId: album.foreignAlbumId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(data.error || 'Failed to request album', 'error');
        return;
      }
      if (data.request?.status === 'FAILED') {
        showToast(
          `Request failed in Lidarr: ${data.request.error || 'Unknown error'}`,
          'error'
        );
      } else {
        showToast(`Requested "${album.title}" by ${artist.title}`, 'success');
      }
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              albums: prev.albums.map((a) =>
                a.foreignAlbumId === album.foreignAlbumId
                  ? {
                      ...a,
                      availability:
                        data.request?.status === 'FAILED'
                          ? 'FAILED'
                          : data.request?.status === 'PENDING'
                            ? 'PENDING'
                            : 'REQUESTED',
                    }
                  : a
              ),
            }
          : prev
      );
      await refreshAuth();
      onRequested?.(artist.foreignArtistId, 'ALBUM');
    } catch {
      showToast('Network error submitting request', 'error');
    } finally {
      setSubmittingId(null);
    }
  };

  const requestFullDiscography = async () => {
    setSubmittingId('__ARTIST__');
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ARTIST',
          foreignArtistId: artist.foreignArtistId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(data.error || 'Failed to request artist', 'error');
        return;
      }
      if (data.request?.status === 'FAILED') {
        showToast(
          `Request failed in Lidarr: ${data.request.error || 'Unknown error'}`,
          'error'
        );
        return;
      }
      showToast(`Requested full discography for ${artist.title}`, 'success');
      await refreshAuth();
      onRequested?.(artist.foreignArtistId, 'ARTIST');
      onClose();
    } catch {
      showToast('Network error submitting request', 'error');
    } finally {
      setSubmittingId(null);
    }
  };

  const resolvedCover = detail?.artist.coverUrl ?? artist.coverUrl ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="artist-req-modal-title"
    >
      <div
        className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden border border-brand-mid/50 bg-brand-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-3 right-3 z-10 flex h-11 w-11 items-center justify-center bg-black/50 text-brand-neutral-dark transition hover:bg-black/80 hover:text-white"
          aria-label="Close request modal"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Header */}
        <div className="flex items-start gap-4 border-b border-brand-mid/40 p-5 pr-14">
          <div className="h-18 w-18 shrink-0 overflow-hidden border border-brand-mid/40">
            <CoverImage src={resolvedCover} alt={artist.title} kind="artist" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[10px] tracking-[0.2em] text-brand-secondary uppercase">
              Request Artist or Album
            </p>
            <h3
              id="artist-req-modal-title"
              className="mt-1 truncate font-display text-xl font-bold text-white"
            >
              {detail?.artist.title ?? artist.title}
            </h3>
            {artist.reason && (
              <p className="mt-1 font-mono text-[10px] tracking-[0.1em] text-brand-muted uppercase">
                {artist.reason}
              </p>
            )}
          </div>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 border-b border-brand-mid/40 bg-brand-deep/50">
          <button
            type="button"
            onClick={() => setMode('albums')}
            className={`flex min-h-11 items-center justify-center gap-2 border-b-2 px-4 text-xs font-semibold transition-colors ${
              mode === 'albums'
                ? 'border-brand-secondary bg-brand-surface text-white'
                : 'border-transparent text-brand-muted hover:text-white'
            }`}
          >
            <Disc className="h-4 w-4" aria-hidden="true" />
            Pick Specific Album
          </button>
          <button
            type="button"
            onClick={() => setMode('discography')}
            className={`flex min-h-11 items-center justify-center gap-2 border-b-2 px-4 text-xs font-semibold transition-colors ${
              mode === 'discography'
                ? 'border-brand-secondary bg-brand-surface text-white'
                : 'border-transparent text-brand-muted hover:text-white'
            }`}
          >
            <Disc3 className="h-4 w-4" aria-hidden="true" />
            Full Discography
          </button>
        </div>

        {/* Quality profile — shared by both tabs of this modal */}
        <div className="flex items-center justify-end border-b border-brand-mid/40 bg-brand-deep/70 px-5 py-2">
          <QualityProfileSelect
            profiles={profiles}
            defaultId={defaultId}
            value={effectiveQualityProfileId}
            onChange={setQualityProfileId}
            selectId="artist-modal-quality-profile"
          />
        </div>

        {/* Body */}
        {mode === 'albums' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between gap-3 border-b border-brand-mid/30 px-5 py-2.5">
              <span className="font-mono text-[10px] tracking-[0.15em] text-brand-muted uppercase">
                {loadingAlbums
                  ? 'Loading releases from Lidarr...'
                  : `${visibleAlbums.length} release${visibleAlbums.length === 1 ? '' : 's'}`}
              </span>
              {studioCount > 0 && studioCount < albums.length && (
                <div className="inline-flex border border-brand-mid/40 bg-brand-deep/70 p-0.5">
                  <button
                    type="button"
                    onClick={() => setReleaseFilter('studio')}
                    className={`min-h-8 px-2.5 text-[11px] font-semibold transition ${
                      releaseFilter === 'studio'
                        ? 'bg-brand-secondary text-brand-deep'
                        : 'text-brand-muted hover:text-white'
                    }`}
                  >
                    Albums &amp; EPs ({studioCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReleaseFilter('all')}
                    className={`min-h-8 px-2.5 text-[11px] font-semibold transition ${
                      releaseFilter === 'all'
                        ? 'bg-brand-secondary text-brand-deep'
                        : 'text-brand-muted hover:text-white'
                    }`}
                  >
                    All ({albums.length})
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto p-5">
              {loadingAlbums ? (
                <div className="flex h-44 items-center justify-center">
                  <Loader2 className="h-5 w-5 animate-spin text-brand-secondary" />
                </div>
              ) : loadError ? (
                <div className="border border-brand-danger/40 bg-brand-danger/10 p-4 text-xs text-brand-danger-light">
                  {loadError}
                </div>
              ) : visibleAlbums.length === 0 ? (
                <div className="border border-dashed border-brand-mid/40 bg-brand-deep/40 p-6 text-center text-xs text-brand-muted">
                  No matching releases returned by Lidarr. Try the Full Discography tab or open
                  the artist page.
                </div>
              ) : (
                visibleAlbums.map((alb) => {
                  const year = alb.releaseDate
                    ? new Date(alb.releaseDate).getFullYear()
                    : null;
                  const requestable = canRequestStatus(alb.availability);
                  const busy = submittingId === alb.foreignAlbumId;

                  return (
                    <div
                      key={alb.foreignAlbumId}
                      className="flex items-center gap-3 border border-brand-mid/40 bg-brand-deep/50 p-2.5"
                    >
                      <div className="h-12 w-12 shrink-0 overflow-hidden border border-brand-mid/40">
                        <CoverImage src={alb.coverUrl} alt={alb.title} kind="album" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/album/${alb.foreignAlbumId}`}
                            onClick={onClose}
                            className="truncate font-display text-sm font-semibold text-white hover:text-brand-secondary"
                          >
                            {alb.title}
                          </Link>
                          {alb.availability !== 'NONE' && (
                            <StatusBadge status={alb.availability} />
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] tracking-[0.1em] text-brand-muted uppercase">
                          {alb.albumType}
                          {year && !Number.isNaN(year) ? ` · ${year}` : ''}
                          {alb.trackCount ? ` · ${alb.trackCount} tracks` : ''}
                        </p>
                      </div>

                      {requestable ? (
                        <button
                          type="button"
                          disabled={busy || submittingId !== null}
                          onClick={() => void requestAlbum(alb)}
                          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 bg-brand-secondary px-3.5 text-xs font-semibold text-brand-deep transition hover:bg-brand-secondary-light disabled:opacity-60"
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          Request
                        </button>
                      ) : (
                        <Link
                          href={`/album/${alb.foreignAlbumId}`}
                          onClick={onClose}
                          className="inline-flex min-h-11 shrink-0 items-center gap-1 border border-brand-mid/40 px-3 text-xs font-medium text-brand-neutral-dark hover:text-white"
                        >
                          View
                        </Link>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4 p-6">
            <div className="border border-brand-mid/40 bg-brand-deep/60 p-4 text-sm text-brand-text">
              <p className="font-display font-semibold text-white">
                Add all studio releases by {detail?.artist.title ?? artist.title}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-brand-muted">
                Lidarr will add the artist, monitor every album under your default profile, and
                immediately trigger a missing-album search. This counts as 1 request against your
                rolling quota.
              </p>
            </div>

            {detail?.artist.availability && detail.artist.availability !== 'NONE' && (
              <div className="flex items-center gap-2 text-xs text-brand-neutral-dark">
                <span>Current status:</span>
                <StatusBadge status={detail.artist.availability} />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={submittingId !== null}
                onClick={() => void requestFullDiscography()}
                className="clip-oblique inline-flex min-h-11 items-center gap-2 bg-brand-secondary px-5 font-display text-sm font-semibold text-brand-deep transition hover:bg-brand-secondary-light disabled:opacity-60"
              >
                {submittingId === '__ARTIST__' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Disc3 className="h-4 w-4" />
                )}
                Request Full Discography
              </button>

              <Link
                href={`/artist/${artist.foreignArtistId}`}
                onClick={onClose}
                className="inline-flex min-h-11 items-center gap-1.5 border border-brand-mid/40 bg-brand-deep/70 px-4 text-xs font-semibold text-brand-text transition hover:bg-brand-mid/40"
              >
                Open Artist Page
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ArtistRequestModal({
  artist,
  onClose,
  onRequested,
}: {
  artist: ArtistRequestTarget | null;
  onClose: () => void;
  onRequested?: (foreignArtistId: string, kind: 'ARTIST' | 'ALBUM') => void;
}) {
  if (!artist) return null;
  return (
    <ArtistRequestModalBody
      key={artist.foreignArtistId}
      artist={artist}
      onClose={onClose}
      onRequested={onRequested}
    />
  );
}
