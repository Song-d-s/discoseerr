'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Disc3, Loader2, Plus, Shuffle, Volume2 } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { AlbumModal, type AlbumModalItem } from '@/components/AlbumModal';
import {
  ArtistRequestModal,
  type ArtistRequestTarget,
} from '@/components/ArtistRequestModal';
import { CoverImage } from '@/components/CoverImage';
import { DiscoveryArtistCard } from '@/components/DiscoveryArtistCard';
import { Eyebrow } from '@/components/Eyebrow';
import { MediaCard } from '@/components/MediaCard';
import { MediaCardSkeletonGrid } from '@/components/MediaCardSkeleton';
import { StatusBadge } from '@/components/StatusBadge';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';
import { QualityProfileSelect } from '@/components/QualityProfileSelect';
import { useAudioPreview } from '@/components/useAudioPreview';
import { useQualityProfiles } from '@/components/useQualityProfiles';
import type { SimilarArtistItem } from '@/lib/discovery/similar';

interface ArtistDetailResponse {
  artist: {
    foreignArtistId: string;
    lidarrArtistId: number | null;
    inLibrary: boolean;
    title: string;
    overview: string | null;
    disambiguation: string | null;
    artistType: string | null;
    genres: string[];
    coverUrl: string | null;
    backdropUrl: string | null;
    monitored: boolean;
    statistics: {
      trackCount?: number;
      trackFileCount?: number;
      albumCount?: number;
    } | null;
    availability: string;
    request: {
      id: number;
      status: string;
      error: string | null;
      requestedBy: string | null;
    } | null;
  };
  albums: Array<{
    foreignAlbumId: string;
    lidarrAlbumId: number | null;
    title: string;
    albumType: string;
    releaseDate: string | null;
    coverUrl: string | null;
    monitored: boolean;
    trackCount: number | null;
    trackFileCount: number;
    availability: string;
    request: {
      id: number;
      status: string;
      error: string | null;
    } | null;
  }>;
}

interface SimilarResponse {
  similar: SimilarArtistItem[];
  counts: {
    missing: number;
    total: number;
  };
}

function ArtistDetailContent({ mbz }: { mbz: string }) {
  const { refreshAuth } = useAuth();
  const { showToast } = useToast();

  const { profiles, defaultId } = useQualityProfiles();
  const [qualityProfileId, setQualityProfileId] = useState<number | null>(null);
  const effectiveQualityProfileId = qualityProfileId ?? defaultId;

  const [data, setData] = useState<ArtistDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>('All');
  const [confirmArtistModal, setConfirmArtistModal] = useState(false);
  const [submittingArtist, setSubmittingArtist] = useState(false);
  const [requestingAlbumId, setRequestingAlbumId] = useState<string | null>(null);
  const [selectedAlbum, setSelectedAlbum] = useState<AlbumModalItem | null>(null);

  // Similar Artists shelf state
  const [similarItems, setSimilarItems] = useState<SimilarArtistItem[]>([]);
  const [similarCounts, setSimilarCounts] = useState({ missing: 0, total: 0 });
  const [loadingSimilar, setLoadingSimilar] = useState(true);
  const [reshufflingSimilar, setReshufflingSimilar] = useState(false);
  const [similarFilter, setSimilarFilter] = useState<'missing' | 'all' | null>(null);
  const [busyFeedbackId, setBusyFeedbackId] = useState<string | null>(null);
  const [similarRequestTarget, setSimilarRequestTarget] =
    useState<ArtistRequestTarget | null>(null);

  const seenSimilarRef = useRef<Set<string>>(new Set());
  const {
    previewArtistId,
    previewStatus,
    previewTrackTitle,
    previewProgress,
    stopPreview,
    togglePreview,
  } = useAudioPreview();

  const loadArtist = useCallback(async () => {
    if (!mbz) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/artist/${encodeURIComponent(mbz)}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as ArtistDetailResponse & { error?: string };
      if (!res.ok) {
        setError(json.error || 'Failed to load artist details');
        return;
      }
      setData(json);
    } catch {
      setError('Network error loading artist details');
    } finally {
      setLoading(false);
    }
  }, [mbz]);

  const loadSimilar = useCallback(
    async (opts?: { shuffle?: boolean; artistName?: string }) => {
      if (!mbz) return;
      if (opts?.shuffle) setReshufflingSimilar(true);
      try {
        const qs = new URLSearchParams();
        if (opts?.artistName) qs.set('name', opts.artistName);
        if (opts?.shuffle) {
          qs.set('shuffle', '1');
          if (seenSimilarRef.current.size > 0) {
            qs.set('exclude', Array.from(seenSimilarRef.current).join(','));
          }
        }
        const query = qs.toString();
        const res = await fetch(
          `/api/artist/${encodeURIComponent(mbz)}/similar${query ? `?${query}` : ''}`,
          { cache: 'no-store' }
        );
        if (res.ok) {
          const sim = (await res.json()) as SimilarResponse;
          setSimilarItems(sim.similar ?? []);
          setSimilarCounts(sim.counts ?? { missing: 0, total: 0 });
        }
      } finally {
        setLoadingSimilar(false);
        setReshufflingSimilar(false);
      }
    },
    [mbz]
  );

  useEffect(() => {
    if (!mbz) return;
    let active = true;

    const artistPromise = fetch(`/api/artist/${encodeURIComponent(mbz)}`, {
      cache: 'no-store',
    }).then(async (res) => ({
      ok: res.ok,
      json: (await res.json().catch(() => null)) as
        | (ArtistDetailResponse & { error?: string })
        | null,
    }));

    const similarPromise = fetch(`/api/artist/${encodeURIComponent(mbz)}/similar`, {
      cache: 'no-store',
    }).then(async (res) =>
      res.ok ? ((await res.json().catch(() => null)) as SimilarResponse | null) : null
    );

    artistPromise
      .then((res) => {
        if (!active) return;
        if (!res.ok || !res.json?.artist) {
          setError(res.json?.error || 'Failed to load artist details');
          return;
        }
        setError(null);
        setData(res.json);
      })
      .catch(() => {
        if (active) setError('Network error loading artist details');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    Promise.all([artistPromise, similarPromise])
      .then(async ([artistRes, simRes]) => {
        if (!active) return;
        if (simRes && simRes.similar.length > 0) {
          setSimilarItems(simRes.similar);
          setSimilarCounts(simRes.counts);
          return;
        }
        const fallbackName = artistRes.json?.artist?.title;
        if (fallbackName) {
          const retry = await fetch(
            `/api/artist/${encodeURIComponent(mbz)}/similar?name=${encodeURIComponent(fallbackName)}`,
            { cache: 'no-store' }
          );
          if (active && retry.ok) {
            const retryJson = (await retry.json()) as SimilarResponse;
            setSimilarItems(retryJson.similar ?? []);
            setSimilarCounts(retryJson.counts ?? { missing: 0, total: 0 });
            return;
          }
        }
        if (simRes) {
          setSimilarItems(simRes.similar);
          setSimilarCounts(simRes.counts);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingSimilar(false);
      });

    return () => {
      active = false;
    };
  }, [mbz]);

  const requestFullArtist = async () => {
    if (!data) return;
    setSubmittingArtist(true);
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ARTIST',
          foreignArtistId: data.artist.foreignArtistId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const resJson = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(resJson.error || 'Artist request failed', 'error');
        return;
      }
      if (resJson.request?.status === 'FAILED') {
        showToast(
          `Lidarr error: ${resJson.request.error || 'Push failed'}`,
          'error'
        );
      } else {
        showToast(`Requested full discography for ${data.artist.title}`, 'success');
      }
      setConfirmArtistModal(false);
      await refreshAuth();
      await loadArtist();
    } finally {
      setSubmittingArtist(false);
    }
  };

  const requestSingleAlbum = async (albumId: string, title: string) => {
    if (!data) return;
    setRequestingAlbumId(albumId);
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ALBUM',
          foreignArtistId: data.artist.foreignArtistId,
          foreignAlbumId: albumId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const resJson = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(resJson.error || 'Album request failed', 'error');
        return;
      }
      if (resJson.request?.status === 'FAILED') {
        showToast(
          `Lidarr error: ${resJson.request.error || 'Push failed'}`,
          'error'
        );
      } else {
        showToast(`Requested "${title}"`, 'success');
      }
      await refreshAuth();
      await loadArtist();
    } finally {
      setRequestingAlbumId(null);
    }
  };

  const missingStatuses = new Set(['NONE', 'DECLINED', 'FAILED']);
  const effectiveSimilarFilter =
    similarFilter ?? (similarCounts.missing > 0 ? 'missing' : 'all');
  const filteredSimilar =
    effectiveSimilarFilter === 'missing'
      ? similarItems.filter((s) => missingStatuses.has(s.availability))
      : similarItems;
  const visibleSimilar = filteredSimilar.slice(0, 6);

  const reshuffleSimilar = async () => {
    const poolCount =
      effectiveSimilarFilter === 'missing' ? similarCounts.missing : similarCounts.total;
    if (poolCount > 0 && seenSimilarRef.current.size + 6 >= poolCount) {
      seenSimilarRef.current.clear();
    }
    for (const item of visibleSimilar) {
      seenSimilarRef.current.add(item.foreignArtistId.toLowerCase());
    }
    while (seenSimilarRef.current.size > 48) {
      const firstKey = seenSimilarRef.current.values().next().value;
      if (!firstKey) break;
      seenSimilarRef.current.delete(firstKey);
    }
    await loadSimilar({ shuffle: true, artistName: data?.artist.title });
  };

  const handleSimilarFeedback = async (
    item: { foreignArtistId: string; title: string },
    action: 'TUNE_IN' | 'DISMISS'
  ) => {
    setBusyFeedbackId(item.foreignArtistId);
    try {
      const res = await fetch('/api/discover/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          foreignArtistId: item.foreignArtistId,
          artistName: item.title,
          action,
        }),
      });
      if (!res.ok) {
        showToast('Failed to save discovery feedback', 'error');
        return;
      }
      if (action === 'DISMISS') {
        if (previewArtistId === item.foreignArtistId) stopPreview();
        setSimilarItems((prev) =>
          prev.filter((s) => s.foreignArtistId !== item.foreignArtistId)
        );
        setSimilarCounts((prev) => ({
          missing: Math.max(0, prev.missing - 1),
          total: Math.max(0, prev.total - 1),
        }));
      } else {
        setSimilarItems((prev) =>
          prev.map((s) =>
            s.foreignArtistId === item.foreignArtistId ? { ...s, tunedIn: true } : s
          )
        );
        showToast(`Added ${item.title} to your Discover seeds`, 'success');
      }
    } finally {
      setBusyFeedbackId(null);
    }
  };

  const albumTypes = ['All', 'Album', 'EP', 'Single'];
  const filteredAlbums = (data?.albums ?? []).filter((a) => {
    if (typeFilter === 'All') return true;
    return a.albumType.toLowerCase() === typeFilter.toLowerCase();
  });

  const hasActiveArtistRequest =
    data?.artist.request?.status === 'PENDING' ||
    data?.artist.request?.status === 'APPROVED';

  const canRequestArtist =
    Boolean(data) &&
    !hasActiveArtistRequest &&
    (data!.artist.availability === 'NONE' ||
      data!.artist.availability === 'PARTIAL' ||
      data!.artist.availability === 'DECLINED' ||
      data!.artist.availability === 'FAILED');

  return (
    <AppShell>
      <div className="space-y-8">
        <Link
          href="/search"
          className="inline-flex min-h-11 items-center gap-2 font-mono text-[10px] tracking-[0.15em] text-brand-muted uppercase transition-colors hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Search
        </Link>

        {loading ? (
          <div className="space-y-8" role="status" aria-label="Loading artist">
            <div className="animate-pulse border border-brand-mid/40 bg-brand-surface/70 p-6 sm:p-8">
              <div className="flex flex-col gap-6 sm:flex-row sm:items-end">
                <div className="h-44 w-44 shrink-0 bg-brand-mid/40" />
                <div className="flex-1 space-y-3 pb-2">
                  <div className="h-4 w-40 bg-brand-mid/40" />
                  <div className="h-8 w-64 bg-brand-mid/50" />
                  <div className="h-3 w-32 bg-brand-mid/30" />
                  <div className="h-9 w-44 bg-brand-mid/40" />
                </div>
              </div>
            </div>
            <div>
              <div className="mb-4 h-5 w-36 bg-brand-mid/40" />
              <MediaCardSkeletonGrid
                count={5}
                className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5"
              />
            </div>
            <span className="sr-only">Loading&hellip;</span>
          </div>
        ) : error || !data ? (
          <div className="border border-brand-danger/30 bg-brand-danger/10 p-6 text-sm text-brand-danger-light">
            {error || 'Artist not found'}
          </div>
        ) : (
          <>
            {/* Header Hero */}
            <section className="relative overflow-hidden border border-brand-mid/40 bg-brand-surface/90 p-6 sm:p-8">
              {data.artist.backdropUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={data.artist.backdropUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 blur-md"
                />
              )}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-brand-deep via-brand-deep/75 to-brand-deep/50" />

              <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end">
                <div className="h-44 w-44 shrink-0 overflow-hidden border border-brand-mid/50">
                  <CoverImage
                    src={data.artist.coverUrl}
                    alt={data.artist.title}
                    kind="artist"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={data.artist.availability} />
                    {data.artist.artistType && (
                      <span className="border border-brand-mid/40 bg-brand-surface px-2.5 py-0.5 text-[11px] font-medium text-brand-neutral-dark">
                        {data.artist.artistType}
                      </span>
                    )}
                    {data.artist.genres.slice(0, 4).map((g) => (
                      <span
                        key={g}
                        className="border border-brand-mid/50 bg-brand-mid/20 px-2 py-0.5 font-mono text-[10px] tracking-[0.1em] text-brand-neutral-dark uppercase"
                      >
                        {g}
                      </span>
                    ))}
                  </div>

                  <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                    {data.artist.title}
                  </h1>
                  {data.artist.disambiguation && (
                    <p className="mt-1 text-sm text-brand-muted">
                      {data.artist.disambiguation}
                    </p>
                  )}
                  {data.artist.overview && (
                    <p className="mt-3 line-clamp-3 max-w-3xl text-sm leading-relaxed text-brand-neutral-dark">
                      {data.artist.overview}
                    </p>
                  )}

                  {data.artist.request?.error && (
                    <div className="mt-3 max-w-xl border border-brand-danger/35 bg-brand-danger/10 px-3 py-2 text-xs text-brand-danger-light">
                      {data.artist.request.error}
                    </div>
                  )}

                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <QualityProfileSelect
                      profiles={profiles}
                      defaultId={defaultId}
                      value={effectiveQualityProfileId}
                      onChange={setQualityProfileId}
                      selectId="artist-page-quality-profile"
                    />
                    {canRequestArtist && (
                      <button
                        type="button"
                        onClick={() => setConfirmArtistModal(true)}
                        className="clip-oblique inline-flex min-h-11 items-center gap-2 bg-brand-secondary px-5 py-2.5 text-sm font-semibold text-brand-deep transition hover:bg-brand-secondary-light"
                      >
                        <Plus className="h-4 w-4" />
                        Request Full Artist
                      </button>
                    )}

                    {data.artist.statistics && (
                      <span className="text-xs font-medium text-brand-neutral-dark">
                        {data.artist.statistics.trackFileCount ?? 0} /{' '}
                        {data.artist.statistics.trackCount ?? 0} tracks in library
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Discography */}
            <section>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-white">
                  Discography ({filteredAlbums.length})
                </h2>
                <div className="flex flex-wrap gap-2">
                  {albumTypes.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTypeFilter(t)}
                      className={`min-h-11 px-3 py-1.5 text-xs font-semibold transition ${
                        typeFilter === t
                          ? 'bg-brand-secondary text-brand-deep'
                          : 'border border-brand-mid/40 bg-brand-surface/70 text-brand-neutral-dark hover:bg-brand-surface'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              {filteredAlbums.length === 0 ? (
                <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-8 text-center">
                  <Disc3 className="mx-auto h-8 w-8 text-brand-mid" />
                  <p className="mt-2 text-sm text-brand-muted">
                    No releases match this filter.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {filteredAlbums.map((alb) => {
                    const yr = alb.releaseDate
                      ? new Date(alb.releaseDate).getFullYear()
                      : null;
                    const trackMeta =
                      alb.trackCount && alb.trackCount > 0
                        ? `${alb.trackFileCount}/${alb.trackCount} tracks`
                        : alb.albumType;

                    return (
                      <MediaCard
                        key={alb.foreignAlbumId}
                        kind="album"
                        title={alb.title}
                        subtitle={
                          yr && !Number.isNaN(yr)
                            ? `${alb.albumType} · ${yr}`
                            : alb.albumType
                        }
                        meta={trackMeta}
                        coverUrl={alb.coverUrl}
                        availability={alb.availability}
                        onClick={() =>
                          setSelectedAlbum({
                            foreignAlbumId: alb.foreignAlbumId,
                            foreignArtistId: data.artist.foreignArtistId,
                            title: alb.title,
                            artistName: data.artist.title,
                            releaseDate: alb.releaseDate,
                            albumType: alb.albumType,
                            coverUrl: alb.coverUrl,
                            availability: alb.availability,
                            trackCount: alb.trackCount,
                            trackFileCount: alb.trackFileCount,
                            requestError: alb.request?.error ?? null,
                          })
                        }
                        onRequest={() =>
                          void requestSingleAlbum(alb.foreignAlbumId, alb.title)
                        }
                        requesting={requestingAlbumId === alb.foreignAlbumId}
                      />
                    );
                  })}
                </div>
              )}
            </section>

            {/* Similar Artists */}
            <section className="border-t border-brand-mid/35 pt-8">
              <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <Eyebrow>Similar artists</Eyebrow>
                  <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                    Fans of {data.artist.title} also like
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {previewStatus === 'playing' && previewTrackTitle && (
                    <button
                      type="button"
                      onClick={stopPreview}
                      className="inline-flex min-h-11 items-center gap-2 border border-brand-accent/60 bg-brand-accent/15 px-3 font-mono text-[11px] tracking-[0.1em] text-brand-accent uppercase transition-colors hover:bg-brand-accent/25"
                    >
                      <Volume2 className="h-4 w-4" aria-hidden="true" />
                      Stop: {previewTrackTitle}
                    </button>
                  )}

                  {similarCounts.total > 0 && (
                    <div className="inline-flex border border-brand-mid/40 bg-brand-surface p-0.5">
                      <button
                        type="button"
                        onClick={() => setSimilarFilter('missing')}
                        className={`min-h-10 px-3 text-xs font-semibold transition ${
                          effectiveSimilarFilter === 'missing'
                            ? 'bg-brand-secondary text-brand-deep'
                            : 'text-brand-muted hover:text-white'
                        }`}
                      >
                        Missing ({similarCounts.missing})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSimilarFilter('all')}
                        className={`min-h-10 px-3 text-xs font-semibold transition ${
                          effectiveSimilarFilter === 'all'
                            ? 'bg-brand-secondary text-brand-deep'
                            : 'text-brand-muted hover:text-white'
                        }`}
                      >
                        All ({similarCounts.total})
                      </button>
                    </div>
                  )}

                  {similarCounts.total > 0 && (
                    <button
                      type="button"
                      disabled={loadingSimilar || reshufflingSimilar}
                      onClick={() => void reshuffleSimilar()}
                      className="inline-flex min-h-11 items-center gap-2 border border-brand-secondary/60 bg-brand-secondary/10 px-3.5 font-mono text-[11px] tracking-[0.12em] text-brand-secondary uppercase transition-colors hover:bg-brand-secondary hover:text-brand-deep disabled:opacity-50"
                    >
                      <Shuffle
                        className={`h-3.5 w-3.5 ${reshufflingSimilar ? 'animate-pulse' : ''}`}
                        aria-hidden="true"
                      />
                      New Draw
                    </button>
                  )}
                </div>
              </div>

              {loadingSimilar ? (
                <MediaCardSkeletonGrid count={6} />
              ) : visibleSimilar.length === 0 ? (
                <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-8 text-center">
                  <p className="text-sm text-brand-muted">
                    {similarCounts.total > 0
                      ? 'All similar artists returned are already in Lidarr — switch to "All" to browse them.'
                      : 'No similar artist matches found for this artist yet.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {visibleSimilar.map((sim) => (
                    <DiscoveryArtistCard
                      key={sim.foreignArtistId}
                      item={sim}
                      availability={sim.availability}
                      showFeedbackControls={!sim.inLibrary}
                      previewState={
                        previewArtistId === sim.foreignArtistId ? previewStatus : 'idle'
                      }
                      previewProgress={
                        previewArtistId === sim.foreignArtistId ? previewProgress : 0
                      }
                      previewTrackTitle={
                        previewArtistId === sim.foreignArtistId ? previewTrackTitle : null
                      }
                      onTogglePreview={togglePreview}
                      onRequest={(candidate) =>
                        setSimilarRequestTarget({
                          foreignArtistId: candidate.foreignArtistId,
                          title: candidate.title,
                          coverUrl: candidate.coverUrl,
                          subtitle: candidate.comment ?? candidate.artistType,
                          reason: candidate.reason,
                        })
                      }
                      onFeedback={handleSimilarFeedback}
                      feedbackBusy={busyFeedbackId === sim.foreignArtistId}
                    />
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Artist Confirmation Modal */}
      {confirmArtistModal && data && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setConfirmArtistModal(false)}
        >
          <div
            className="w-full max-w-md border border-brand-mid/50 bg-brand-surface p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-bold text-white">
              Request Full Artist?
            </h3>
            <p className="mt-2 text-sm text-brand-neutral-dark">
              This will add <span className="font-semibold text-white">{data.artist.title}</span>{' '}
              to Lidarr with all studio albums monitored and start searching for missing releases.
            </p>
            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmArtistModal(false)}
                className="min-h-11 border border-brand-mid/40 px-4 py-2 text-sm text-brand-neutral-dark hover:bg-brand-surface"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingArtist}
                onClick={() => void requestFullArtist()}
                className="clip-oblique inline-flex min-h-11 items-center gap-2 bg-brand-secondary px-4 py-2 text-sm font-semibold text-brand-deep hover:bg-brand-secondary-light disabled:opacity-60"
              >
                {submittingArtist && <Loader2 className="h-4 w-4 animate-spin" />}
                Confirm Request
              </button>
            </div>
          </div>
        </div>
      )}

      <AlbumModal
        album={selectedAlbum}
        onClose={() => setSelectedAlbum(null)}
        onRequested={() => void loadArtist()}
      />

      <ArtistRequestModal
        artist={similarRequestTarget}
        onClose={() => setSimilarRequestTarget(null)}
        onRequested={() => void loadSimilar({ artistName: data?.artist.title })}
      />
    </AppShell>
  );
}

export default function ArtistDetailPage() {
  const params = useParams<{ mbz: string }>();
  const mbz = params?.mbz || '';
  if (!mbz) return null;
  return <ArtistDetailContent key={mbz} mbz={mbz} />;
}
