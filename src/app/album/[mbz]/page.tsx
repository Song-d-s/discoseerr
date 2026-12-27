'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  Check,
  Copy,
  Disc3,
  Download,
  Loader2,
  Music2,
  Plus,
} from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { CoverImage } from '@/components/CoverImage';
import { Eyebrow } from '@/components/Eyebrow';
import { QualityProfileSelect } from '@/components/QualityProfileSelect';
import { StatusBadge } from '@/components/StatusBadge';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';
import { useQualityProfiles } from '@/components/useQualityProfiles';
import type { AlbumMediumItem, AlbumTrackItem } from '@/lib/lidarr/types';

interface AlbumDetailResponse {
  album: {
    foreignAlbumId: string;
    lidarrAlbumId: number | null;
    inLibrary: boolean;
    title: string;
    overview: string | null;
    disambiguation: string | null;
    releaseDate: string | null;
    albumType: string;
    coverUrl: string | null;
    monitored: boolean;
    trackCount: number | null;
    trackFileCount: number;
    totalDurationMs: number | null;
    availability: string;
    queue: {
      status: string | null;
      trackedDownloadState: string | null;
      timeleft: string | null;
    } | null;
    request: {
      id: number;
      status: string;
      error: string | null;
      requestedBy: string | null;
      createdAt: string;
    } | null;
  };
  artist: {
    foreignArtistId: string;
    title: string;
  } | null;
  tracks: AlbumTrackItem[];
  media: AlbumMediumItem[];
  tracksSource: 'library' | 'catalog' | 'none';
}

function formatTrackDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '—';
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatAlbumRuntime(ms: number | null): string | null {
  if (!ms || ms <= 0) return null;
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins}m ${secs}s`;
}

function formatTrackNumber(raw: string, fallbackPos: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return String(fallbackPos).padStart(2, '0');
  if (/^\d+$/.test(trimmed)) {
    return trimmed.length === 1 ? trimmed.padStart(2, '0') : trimmed;
  }
  return trimmed.toUpperCase();
}

function AlbumDetailContent({ mbz }: { mbz: string }) {
  const { refreshAuth } = useAuth();
  const { showToast } = useToast();
  const { profiles, defaultId } = useQualityProfiles();
  const [qualityProfileId, setQualityProfileId] = useState<number | null>(null);
  const effectiveQualityProfileId = qualityProfileId ?? defaultId;

  const [data, setData] = useState<AlbumDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedMbid, setCopiedMbid] = useState(false);

  const loadAlbum = useCallback(async () => {
    if (!mbz) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/album/${encodeURIComponent(mbz)}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as AlbumDetailResponse & { error?: string };
      if (!res.ok) {
        setError(json.error || 'Failed to load album details');
        return;
      }
      setData(json);
    } catch {
      setError('Network error loading album details');
    } finally {
      setLoading(false);
    }
  }, [mbz]);

  useEffect(() => {
    if (!mbz) return;
    let active = true;
    fetch(`/api/album/${encodeURIComponent(mbz)}`, { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json()) as AlbumDetailResponse & { error?: string };
        if (!active) return;
        if (!res.ok) {
          setError(json.error || 'Failed to load album details');
          return;
        }
        setError(null);
        setData(json);
      })
      .catch(() => {
        if (active) setError('Network error loading album details');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mbz]);

  const submitRequest = async () => {
    if (!data) return;
    setSubmitting(true);
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ALBUM',
          foreignArtistId: data.artist?.foreignArtistId,
          foreignAlbumId: data.album.foreignAlbumId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(json.error || 'Request failed', 'error');
        return;
      }
      if (json.request?.status === 'FAILED') {
        showToast(`Lidarr error: ${json.request.error || 'Push failed'}`, 'error');
      } else {
        showToast(`Requested "${data.album.title}"`, 'success');
      }
      await refreshAuth();
      await loadAlbum();
    } finally {
      setSubmitting(false);
    }
  };

  const copyMbid = async () => {
    if (!data) return;
    try {
      await navigator.clipboard?.writeText(data.album.foreignAlbumId);
      setCopiedMbid(true);
      showToast('Copied album MBID', 'success');
      window.setTimeout(() => setCopiedMbid(false), 2000);
    } catch {
      showToast('Could not copy MBID to clipboard', 'error');
    }
  };

  const tracks = data?.tracks ?? [];
  const mediaMap = new Map((data?.media ?? []).map((m) => [m.mediumNumber, m]));

  const discMap = new Map<number, AlbumTrackItem[]>();
  for (const track of tracks) {
    const discNum = track.mediumNumber > 0 ? track.mediumNumber : 1;
    const bucket = discMap.get(discNum) ?? [];
    bucket.push(track);
    discMap.set(discNum, bucket);
  }
  const discGroups = Array.from(discMap.entries()).sort(([a], [b]) => a - b);
  const isMultiDisc = discGroups.length > 1;

  const trackCount = data?.album.trackCount ?? tracks.length;
  const trackFileCount = data?.album.trackFileCount ?? 0;
  const pct =
    trackCount > 0 ? Math.min(100, Math.round((trackFileCount / trackCount) * 100)) : 0;
  const onDiskCount = tracks.filter((t) => t.hasFile === true).length;
  const runtimeLabel = formatAlbumRuntime(data?.album.totalDurationMs ?? null);

  const showDiskBar =
    Boolean(data) &&
    trackCount > 0 &&
    (Boolean(data?.album.inLibrary) || trackFileCount > 0);

  const canRequest =
    data &&
    (data.album.availability === 'NONE' ||
      data.album.availability === 'DECLINED' ||
      data.album.availability === 'FAILED');

  return (
    <AppShell>
      <div className="space-y-8">
        {data?.artist ? (
          <Link
            href={`/artist/${data.artist.foreignArtistId}`}
            className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-brand-muted hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to {data.artist.title}
          </Link>
        ) : (
          <Link
            href="/search"
            className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-brand-muted hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Search
          </Link>
        )}

        {loading ? (
          <div className="flex h-64 items-center justify-center">
            <Loader2 className="h-7 w-7 animate-spin text-brand-secondary-light" />
          </div>
        ) : error || !data ? (
          <div className="border border-brand-danger/30 bg-brand-danger/10 p-6 text-sm text-brand-danger-light">
            {error || 'Album not found'}
          </div>
        ) : (
          <>
            <div className="border border-brand-mid/40 bg-brand-surface/85 p-6 sm:p-8">
              <div className="flex flex-col gap-8 md:flex-row">
                <div className="h-60 w-60 shrink-0 overflow-hidden border border-brand-mid/50">
                  <CoverImage
                    src={data.album.coverUrl}
                    alt={data.album.title}
                    kind="album"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={data.album.availability} />
                    <span className="border border-brand-mid/40 bg-brand-surface px-2.5 py-0.5 text-[11px] font-medium text-brand-neutral-dark">
                      {data.album.albumType}
                    </span>
                    {data.album.releaseDate && (
                      <span className="font-mono text-xs text-brand-muted">
                        {new Date(data.album.releaseDate).toLocaleDateString()}
                      </span>
                    )}
                    {trackCount > 0 && (
                      <span className="font-mono text-xs text-brand-muted">
                        · {trackCount} {trackCount === 1 ? 'track' : 'tracks'}
                      </span>
                    )}
                    {runtimeLabel && (
                      <span className="font-mono text-xs text-brand-muted">
                        · {runtimeLabel}
                      </span>
                    )}
                  </div>

                  <h1 className="mt-3 text-3xl font-bold text-white">
                    {data.album.title}
                  </h1>

                  {data.artist && (
                    <p className="mt-1.5 text-base font-medium text-brand-secondary-light">
                      <Link
                        href={`/artist/${data.artist.foreignArtistId}`}
                        className="hover:underline"
                      >
                        {data.artist.title}
                      </Link>
                    </p>
                  )}

                  {data.album.overview && (
                    <p className="mt-4 max-w-2xl text-sm leading-relaxed text-brand-neutral-dark">
                      {data.album.overview}
                    </p>
                  )}

                  {showDiskBar && (
                    <div className="mt-6 max-w-md">
                      <div className="flex justify-between text-xs text-brand-muted">
                        <span className="inline-flex items-center gap-1.5">
                          <Music2 className="h-3.5 w-3.5" />
                          Tracks on Disk
                        </span>
                        <span className="font-mono tabular-nums">
                          {trackFileCount} / {trackCount} ({pct}%)
                        </span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden bg-brand-mid">
                        <div
                          className="h-full bg-brand-accent-dim transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {data.album.queue && (
                    <div className="mt-4 inline-flex items-center gap-2 border border-brand-accent-dim/30 bg-brand-accent-dim/10 px-3.5 py-2 text-xs text-brand-accent">
                      <Download className="h-4 w-4" />
                      Downloading (
                      {data.album.queue.trackedDownloadState || data.album.queue.status})
                      {data.album.queue.timeleft ? ` · ETA ${data.album.queue.timeleft}` : ''}
                    </div>
                  )}

                  {data.album.request?.error && (
                    <div className="mt-4 border border-brand-danger/35 bg-brand-danger/10 px-4 py-2.5 text-xs text-brand-danger-light">
                      {data.album.request.error}
                    </div>
                  )}

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <QualityProfileSelect
                      profiles={profiles}
                      defaultId={defaultId}
                      value={effectiveQualityProfileId}
                      onChange={setQualityProfileId}
                      selectId="album-page-quality-profile"
                    />
                    {canRequest && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void submitRequest()}
                        className="clip-oblique inline-flex min-h-11 items-center gap-2 bg-brand-secondary px-5 py-2.5 text-sm font-semibold text-brand-deep transition hover:bg-brand-secondary-light disabled:opacity-60"
                      >
                        {submitting ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4" />
                        )}
                        Request Album
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void copyMbid()}
                      title={`Copy MusicBrainz ID: ${data.album.foreignAlbumId}`}
                      className="inline-flex min-h-11 items-center gap-2 border border-brand-mid/50 bg-brand-deep/70 px-3.5 py-2 font-mono text-[11px] tracking-[0.08em] text-brand-neutral-dark transition hover:border-brand-secondary hover:text-white"
                    >
                      {copiedMbid ? (
                        <Check className="h-3.5 w-3.5 text-brand-accent" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-brand-muted" />
                      )}
                      <span>MBID · {data.album.foreignAlbumId.slice(0, 8)}</span>
                    </button>

                    {data.album.request?.requestedBy && (
                      <span className="text-xs text-brand-muted">
                        Requested by {data.album.request.requestedBy}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Eyebrow>Tracklist</Eyebrow>
                {tracks.length > 0 && (
                  <p className="font-mono text-[11px] tracking-[0.14em] text-brand-muted uppercase">
                    {tracks.length} {tracks.length === 1 ? 'TRACK' : 'TRACKS'}
                    {runtimeLabel ? ` · ${runtimeLabel.toUpperCase()}` : ''}
                    {data.tracksSource === 'library'
                      ? ` · ${onDiskCount}/${tracks.length} ON DISK`
                      : ''}
                  </p>
                )}
              </div>

              <div className="border border-brand-mid/40 bg-brand-surface/85">
                {tracks.length === 0 ? (
                  <div className="p-8 text-center text-sm text-brand-muted">
                    No tracklisting metadata available for this release group yet.
                  </div>
                ) : (
                  discGroups.map(([mediumNumber, discTracks]) => {
                    const mediumInfo = mediaMap.get(mediumNumber);
                    return (
                      <div key={mediumNumber}>
                        {isMultiDisc && (
                          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-brand-mid/40 bg-brand-deep/70 px-4 py-2.5 first:border-t-0 sm:px-6">
                            <div className="flex items-center gap-2 font-mono text-[11px] tracking-[0.16em] text-brand-neutral-dark uppercase">
                              <Disc3 className="h-4 w-4 text-brand-secondary" />
                              <span>
                                DISC {String(mediumNumber).padStart(2, '0')}
                              </span>
                              {mediumInfo?.format && (
                                <span className="text-brand-muted">
                                  · {mediumInfo.format}
                                </span>
                              )}
                              {mediumInfo?.name && (
                                <span className="text-white normal-case tracking-normal">
                                  — {mediumInfo.name}
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-[11px] tracking-[0.12em] text-brand-muted uppercase">
                              {discTracks.length}{' '}
                              {discTracks.length === 1 ? 'TRACK' : 'TRACKS'}
                            </span>
                          </div>
                        )}

                        <ol className="divide-y divide-brand-mid/25">
                          {discTracks.map((track) => (
                            <li
                              key={track.id}
                              className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-brand-surface-light/40 sm:gap-4 sm:px-6"
                            >
                              <span className="w-10 shrink-0 font-mono text-xs text-brand-muted tabular-nums">
                                {formatTrackNumber(track.trackNumber, track.position)}
                              </span>

                              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                <span className="truncate text-sm font-medium text-white">
                                  {track.title}
                                </span>
                                {track.explicit && (
                                  <span className="shrink-0 border border-brand-mid/60 bg-brand-deep/60 px-1.5 py-0.5 font-mono text-[10px] tracking-[0.12em] text-brand-muted uppercase">
                                    Explicit
                                  </span>
                                )}
                              </div>

                              {track.hasFile !== null && (
                                <span
                                  className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] uppercase"
                                  title={
                                    track.hasFile
                                      ? 'On disk in Lidarr'
                                      : 'Missing from disk'
                                  }
                                >
                                  <span
                                    className={`h-2 w-2 rounded-full ${
                                      track.hasFile
                                        ? 'bg-brand-accent shadow-[0_0_6px_var(--glow-accent)]'
                                        : 'bg-brand-mid'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span
                                    className={`hidden sm:inline ${
                                      track.hasFile
                                        ? 'text-brand-accent'
                                        : 'text-brand-muted'
                                    }`}
                                  >
                                    {track.hasFile ? 'On Disk' : 'Missing'}
                                  </span>
                                </span>
                              )}

                              <span className="w-14 shrink-0 text-right font-mono text-xs text-brand-neutral-dark tabular-nums">
                                {formatTrackDuration(track.durationMs)}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}

export default function AlbumDetailPage() {
  const params = useParams<{ mbz: string }>();
  const mbz = params?.mbz || '';
  return <AlbumDetailContent key={mbz} mbz={mbz} />;
}
