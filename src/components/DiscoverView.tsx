'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Disc3,
  RotateCcw,
  Shuffle,
  Sparkles,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import {
  ArtistRequestModal,
  type ArtistRequestTarget,
} from '@/components/ArtistRequestModal';
import { DiscoveryArtistCard } from '@/components/DiscoveryArtistCard';
import { Eyebrow } from '@/components/Eyebrow';
import { MediaCard } from '@/components/MediaCard';
import { MediaCardSkeletonGrid } from '@/components/MediaCardSkeleton';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';
import { useAudioPreview } from '@/components/useAudioPreview';
import type {
  DiscoveryCandidate,
  DiscoveryPayload,
  DiscoverySeedSource,
} from '@/lib/discovery/engine';

interface DiscoverData {
  lidarrConfigured: boolean;
  recentRequests: Array<{
    id: number;
    type: string;
    status: string;
    foreignArtistId: string;
    foreignAlbumId: string | null;
    title: string;
    subtitle: string;
    coverUrl: string | null;
    requestedBy: string;
  }>;
  recentlyAdded: Array<{
    foreignArtistId: string;
    title: string;
    coverUrl: string | null;
    genres: string[];
    trackFileCount: number;
    trackCount: number;
    availability: string;
  }>;
  discovery?: DiscoveryPayload;
}

const SOURCE_BADGE: Record<DiscoverySeedSource, string> = {
  tuned: 'Tuned',
  requested: 'Request',
  plex: 'Plex',
  library: 'Library',
};

export function DiscoverView() {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [data, setData] = useState<DiscoverData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyFeedbackId, setBusyFeedbackId] = useState<string | null>(null);
  const [requestTarget, setRequestTarget] = useState<ArtistRequestTarget | null>(null);

  const seenQueueIdsRef = useRef<Set<string>>(new Set());
  const {
    previewArtistId,
    previewStatus,
    previewTrackTitle,
    previewProgress,
    stopPreview,
    togglePreview,
  } = useAudioPreview();

  useEffect(() => {
    fetch('/api/discover', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json) setData(json as DiscoverData);
      })
      .finally(() => setLoading(false));
  }, []);

  const reloadDiscover = useCallback(async (forceRefresh = false) => {
    setRefreshing(true);
    try {
      const url = forceRefresh ? '/api/discover?refresh=1' : '/api/discover';
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as DiscoverData);
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  const reshuffleDiscover = useCallback(async () => {
    const currentQueue = data?.discovery?.queue ?? [];
    const totalPool = data?.discovery?.totalPoolCount ?? 0;

    if (totalPool > 0 && seenQueueIdsRef.current.size + 6 >= totalPool) {
      seenQueueIdsRef.current.clear();
    }
    for (const item of currentQueue.slice(0, 6)) {
      seenQueueIdsRef.current.add(item.foreignArtistId.toLowerCase());
    }
    while (seenQueueIdsRef.current.size > 48) {
      const firstKey = seenQueueIdsRef.current.values().next().value;
      if (!firstKey) break;
      seenQueueIdsRef.current.delete(firstKey);
    }

    setRefreshing(true);
    try {
      const qs = new URLSearchParams({ refresh: '1', shuffle: '1' });
      if (seenQueueIdsRef.current.size > 0) {
        qs.set('exclude', Array.from(seenQueueIdsRef.current).join(','));
      }
      const res = await fetch(`/api/discover?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as DiscoverData);
      }
    } finally {
      setRefreshing(false);
    }
  }, [data?.discovery?.queue, data?.discovery?.totalPoolCount]);

  const handleFeedback = async (
    item: DiscoveryCandidate,
    action: 'TUNE_IN' | 'DISMISS'
  ) => {
    setBusyFeedbackId(item.foreignArtistId);
    try {
      if (action === 'DISMISS') {
        if (previewArtistId === item.foreignArtistId) {
          stopPreview();
        }
        let remainingAfter = 0;
        setData((prev) => {
          if (!prev?.discovery) return prev;
          const nextQueue = prev.discovery.queue.filter(
            (c) => c.foreignArtistId !== item.foreignArtistId
          );
          remainingAfter = nextQueue.length;
          return {
            ...prev,
            discovery: {
              ...prev.discovery,
              queue: nextQueue,
              spotlightShelves: prev.discovery.spotlightShelves.map((s) => ({
                ...s,
                items: s.items.filter(
                  (c) => c.foreignArtistId !== item.foreignArtistId
                ),
              })),
              libraryBlindSpots: prev.discovery.libraryBlindSpots.filter(
                (c) => c.foreignArtistId !== item.foreignArtistId
              ),
              dismissedCount: prev.discovery.dismissedCount + 1,
            },
          };
        });

        const res = await fetch('/api/discover/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            foreignArtistId: item.foreignArtistId,
            artistName: item.title,
            action: 'DISMISS',
          }),
        });
        if (!res.ok) {
          showToast('Failed to save feedback', 'error');
          await reloadDiscover(true);
          return;
        }
        if (remainingAfter < 6) {
          await reloadDiscover(true);
        }
        return;
      }

      // TUNE_IN: steer queue deeper into this artist's Markov neighborhood
      const res = await fetch('/api/discover/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          foreignArtistId: item.foreignArtistId,
          artistName: item.title,
          action: 'TUNE_IN',
        }),
      });
      if (!res.ok) {
        showToast('Failed to tune discovery seed', 'error');
        return;
      }
      showToast(`Tuning queue toward artists like ${item.title}`, 'success');
      await reloadDiscover(true);
    } finally {
      setBusyFeedbackId(null);
    }
  };

  const removeTunedSeed = async (mbid: string, name: string) => {
    setRefreshing(true);
    try {
      const res = await fetch(
        `/api/discover/feedback?mbid=${encodeURIComponent(mbid)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        showToast(`Removed ${name} from active seeds`, 'info');
        await reloadDiscover(true);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const resetDismissed = async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/api/discover/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESET_DISMISSED' }),
      });
      if (res.ok) {
        showToast('Restored dismissed recommendations', 'info');
        await reloadDiscover(true);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenRequest = (item: DiscoveryCandidate) => {
    setRequestTarget({
      foreignArtistId: item.foreignArtistId,
      title: item.title,
      coverUrl: item.coverUrl,
      subtitle: item.comment ?? item.artistType,
      reason: item.reason,
    });
  };

  const handleRequested = (foreignArtistId: string) => {
    if (previewArtistId === foreignArtistId) {
      stopPreview();
    }
    setData((prev) => {
      if (!prev?.discovery) return prev;
      return {
        ...prev,
        discovery: {
          ...prev.discovery,
          queue: prev.discovery.queue.filter(
            (c) => c.foreignArtistId !== foreignArtistId
          ),
          spotlightShelves: prev.discovery.spotlightShelves.map((s) => ({
            ...s,
            items: s.items.filter((c) => c.foreignArtistId !== foreignArtistId),
          })),
          libraryBlindSpots: prev.discovery.libraryBlindSpots.filter(
            (c) => c.foreignArtistId !== foreignArtistId
          ),
        },
      };
    });
    void reloadDiscover(true);
  };

  const discovery = data?.discovery;
  const visibleQueue = (discovery?.queue ?? []).slice(0, 6);

  return (
    <AppShell>
      <div className="space-y-10">
        {data && !data.lidarrConfigured && (
          <div className="flex flex-col gap-4 border border-brand-warn/35 bg-brand-warn/10 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-brand-text">
                Lidarr is not configured yet
              </h2>
              <p className="mt-1 text-xs text-brand-muted/80">
                {user?.role === 'ADMIN'
                  ? 'Add your Lidarr API key and select default quality profiles in the Setup Wizard to enable music search and discovery.'
                  : 'An administrator needs to finish configuring the Lidarr API key before music discovery is enabled.'}
              </p>
            </div>
            {user?.role === 'ADMIN' && (
              <Link
                href="/setup"
                className="inline-flex min-h-11 shrink-0 items-center gap-2 bg-brand-warn px-4 py-2 text-xs font-bold text-brand-deep hover:bg-brand-warn"
              >
                <Wand2 className="h-4 w-4" />
                Open Setup Wizard
              </Link>
            )}
          </div>
        )}

        {/* Hero + Active Markov Taste Seeds */}
        <section className="bg-dot-grid relative overflow-hidden border border-brand-mid/40 bg-brand-primary/40 p-5 sm:p-8">
          <span
            className="pointer-events-none absolute -top-24 -right-16 hidden h-72 w-72 rotate-45 bg-brand-secondary/5 sm:block"
            aria-hidden="true"
          />
          <span
            className="pointer-events-none absolute -bottom-20 -left-10 hidden h-40 w-40 rotate-12 bg-brand-accent/[0.03] sm:block"
            aria-hidden="true"
          />
          <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <Eyebrow className="hidden sm:flex">Markov music discovery</Eyebrow>
              <h1 className="text-2xl font-bold tracking-tight text-white sm:mt-4 sm:text-4xl">
                Discover and request music
              </h1>
              <p className="mt-1.5 text-sm text-brand-muted sm:mt-3 sm:text-base">
                {discovery?.personalized
                  ? 'Personalized from your recent Plex plays and requests via ListenBrainz co-listening walks — dial it in as you preview and steer.'
                  : 'Seeded from top plays across your family Plex & Lidarr library. Request or tune an artist to personalize your queue.'}
              </p>
            </div>

            {data?.lidarrConfigured && (
              <div className="flex flex-wrap items-center gap-2">
                {previewStatus === 'playing' && previewTrackTitle && (
                  <button
                    type="button"
                    onClick={stopPreview}
                    className="inline-flex min-h-11 items-center gap-2 border border-brand-accent/60 bg-brand-accent/15 px-3.5 font-mono text-[11px] tracking-[0.1em] text-brand-accent uppercase transition-colors hover:bg-brand-accent/25"
                  >
                    <Volume2 className="h-4 w-4" aria-hidden="true" />
                    Stop: {previewTrackTitle}
                  </button>
                )}

                {discovery && discovery.dismissedCount > 0 && (
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void resetDismissed()}
                    className="inline-flex min-h-11 items-center gap-2 border border-brand-mid/50 bg-brand-surface px-3.5 font-mono text-[11px] tracking-[0.1em] text-brand-neutral-dark uppercase transition-colors hover:border-brand-secondary hover:text-white disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reset skipped ({discovery.dismissedCount})
                  </button>
                )}

                <button
                  type="button"
                  disabled={loading || refreshing}
                  onClick={() => void reshuffleDiscover()}
                  className="inline-flex min-h-11 items-center gap-2 border border-brand-mid/60 bg-brand-surface px-4 font-mono text-[11px] tracking-[0.12em] text-white uppercase transition-colors hover:border-brand-secondary hover:text-brand-secondary disabled:opacity-50"
                >
                  <Shuffle
                    className={`h-3.5 w-3.5 ${refreshing ? 'animate-pulse text-brand-secondary' : ''}`}
                    aria-hidden="true"
                  />
                  Reshuffle All
                </button>
              </div>
            )}
          </div>

          {discovery && discovery.activeSeeds.length > 0 && (
            <div className="relative mt-5 flex flex-wrap items-center gap-2 border-t border-brand-mid/35 pt-4">
              <span className="mr-1 font-mono text-[10px] tracking-[0.18em] text-brand-muted uppercase">
                Active seeds:
              </span>
              {discovery.activeSeeds.map((seed) => (
                <div
                  key={seed.foreignArtistId}
                  className={`inline-flex items-center border bg-brand-deep/75 ${
                    seed.source === 'tuned'
                      ? 'border-brand-accent/60 text-brand-accent'
                      : 'border-brand-mid/50 text-brand-neutral'
                  }`}
                >
                  <Link
                    href={`/artist/${seed.foreignArtistId}`}
                    className="inline-flex min-h-8 items-center gap-1.5 px-2.5 text-xs font-medium hover:text-brand-secondary"
                  >
                    {seed.source === 'plex' && seed.recent && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-brand-secondary"
                        title="Played in the last 7 days"
                        aria-hidden="true"
                      />
                    )}
                    <span className="font-mono text-[9px] tracking-[0.12em] text-brand-muted uppercase">
                      {SOURCE_BADGE[seed.source]}
                    </span>
                    <span>{seed.name}</span>
                  </Link>
                  {seed.source === 'tuned' && (
                    <button
                      type="button"
                      onClick={() => void removeTunedSeed(seed.foreignArtistId, seed.name)}
                      aria-label={`Remove tuned seed ${seed.name}`}
                      className="flex h-8 w-8 items-center justify-center border-l border-brand-accent/30 text-brand-accent hover:bg-brand-accent/20"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {loading ? (
          <div className="space-y-10">
            <section>
              <div className="mb-4">
                <Eyebrow>Discovery queue</Eyebrow>
                <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                  Picked for you (missing from Lidarr)
                </h2>
              </div>
              <MediaCardSkeletonGrid count={6} />
            </section>
            <section>
              <div className="mb-4">
                <Eyebrow>Requests</Eyebrow>
                <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                  Recent family requests
                </h2>
              </div>
              <MediaCardSkeletonGrid count={6} />
            </section>
          </div>
        ) : (
          <>
            {/* Personal Discovery Queue */}
            {data?.lidarrConfigured && (
              <section>
                <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <Eyebrow>Discovery queue</Eyebrow>
                    <h2 className="mt-2 flex items-center gap-2 text-lg font-bold text-white sm:text-xl">
                      <Sparkles className="h-4.5 w-4.5 text-brand-secondary" aria-hidden="true" />
                      {discovery?.personalized
                        ? 'Your personalized queue'
                        : 'Recommended for the family library'}
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="hidden font-mono text-[10px] tracking-[0.15em] text-brand-muted uppercase sm:inline">
                      Missing from Lidarr &middot; 30s previews &middot; Album or discography
                    </span>
                    <button
                      type="button"
                      disabled={loading || refreshing}
                      onClick={() => void reshuffleDiscover()}
                      className="inline-flex min-h-11 items-center gap-2 border border-brand-secondary/60 bg-brand-secondary/10 px-3.5 font-mono text-[11px] tracking-[0.12em] text-brand-secondary uppercase transition-colors hover:bg-brand-secondary hover:text-brand-deep disabled:opacity-50"
                    >
                      <Shuffle
                        className={`h-3.5 w-3.5 ${refreshing ? 'animate-pulse' : ''}`}
                        aria-hidden="true"
                      />
                      New Draw
                    </button>
                  </div>
                </div>

                {visibleQueue.length === 0 ? (
                  <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-8 text-center">
                    <Disc3 className="mx-auto h-8 w-8 text-brand-mid" />
                    <p className="mt-2 text-sm font-medium text-brand-neutral-dark">
                      No queued recommendations right now
                    </p>
                    <p className="mt-1 text-xs text-brand-muted">
                      Request an artist from search or reset skipped artists to build a fresh Markov
                      walk.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                    {visibleQueue.map((item) => (
                      <DiscoveryArtistCard
                        key={item.foreignArtistId}
                        item={item}
                        showFeedbackControls
                        previewState={
                          previewArtistId === item.foreignArtistId ? previewStatus : 'idle'
                        }
                        previewProgress={
                          previewArtistId === item.foreignArtistId ? previewProgress : 0
                        }
                        previewTrackTitle={
                          previewArtistId === item.foreignArtistId ? previewTrackTitle : null
                        }
                        onTogglePreview={togglePreview}
                        onRequest={handleOpenRequest}
                        onFeedback={handleFeedback}
                        feedbackBusy={busyFeedbackId === item.foreignArtistId}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Spotlight Rows ("Because you listen to X" / "Because you requested Y") */}
            {discovery?.spotlightShelves.map((shelf) => (
              <section key={shelf.id}>
                <div className="mb-4">
                  <Eyebrow>{shelf.eyebrow}</Eyebrow>
                  <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                    {shelf.title}
                  </h2>
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {shelf.items.map((item) => (
                    <DiscoveryArtistCard
                      key={`${shelf.id}-${item.foreignArtistId}`}
                      item={item}
                      previewState={
                        previewArtistId === item.foreignArtistId ? previewStatus : 'idle'
                      }
                      previewProgress={
                        previewArtistId === item.foreignArtistId ? previewProgress : 0
                      }
                      previewTrackTitle={
                        previewArtistId === item.foreignArtistId ? previewTrackTitle : null
                      }
                      onTogglePreview={togglePreview}
                      onRequest={handleOpenRequest}
                    />
                  ))}
                </div>
              </section>
            ))}

            {/* Library Blind Spots */}
            {discovery && discovery.libraryBlindSpots.length > 0 && (
              <section>
                <div className="mb-4">
                  <Eyebrow>Library blind spots</Eyebrow>
                  <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                    Missing neighbors across your collection
                  </h2>
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {discovery.libraryBlindSpots.map((item) => (
                    <DiscoveryArtistCard
                      key={`blindspot-${item.foreignArtistId}`}
                      item={item}
                      previewState={
                        previewArtistId === item.foreignArtistId ? previewStatus : 'idle'
                      }
                      previewProgress={
                        previewArtistId === item.foreignArtistId ? previewProgress : 0
                      }
                      previewTrackTitle={
                        previewArtistId === item.foreignArtistId ? previewTrackTitle : null
                      }
                      onTogglePreview={togglePreview}
                      onRequest={handleOpenRequest}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Recent Requests */}
            <section>
              <div className="mb-4 flex items-end justify-between gap-4">
                <div>
                  <Eyebrow>Requests</Eyebrow>
                  <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                    Recent family requests
                  </h2>
                </div>
                <Link
                  href="/requests"
                  className="inline-flex min-h-11 shrink-0 items-center gap-1 font-mono text-[11px] tracking-[0.15em] text-brand-secondary uppercase transition-colors hover:text-brand-secondary-light"
                >
                  View all &rarr;
                </Link>
              </div>

              {!data || data.recentRequests.length === 0 ? (
                <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-8 text-center">
                  <Disc3 className="mx-auto h-8 w-8 text-brand-mid" />
                  <p className="mt-2 text-sm font-medium text-brand-neutral-dark">
                    No music requests yet
                  </p>
                  <p className="mt-1 text-xs text-brand-muted">
                    Search above to make the first request for the family library.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {data.recentRequests.map((req) => (
                    <MediaCard
                      key={req.id}
                      kind={req.type === 'ALBUM' ? 'album' : 'artist'}
                      title={req.title}
                      subtitle={req.subtitle}
                      meta={`Requested by ${req.requestedBy}`}
                      coverUrl={req.coverUrl}
                      availability={req.status}
                      href={
                        req.type === 'ALBUM' && req.foreignAlbumId
                          ? `/album/${req.foreignAlbumId}`
                          : `/artist/${req.foreignArtistId}`
                      }
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Recently Added in Lidarr Library */}
            <section>
              <div className="mb-4 flex items-end justify-between gap-4">
                <div>
                  <Eyebrow>Library</Eyebrow>
                  <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">In the library</h2>
                </div>
                <Link
                  href="/search"
                  className="inline-flex min-h-11 shrink-0 items-center gap-1 font-mono text-[11px] tracking-[0.15em] text-brand-secondary uppercase transition-colors hover:text-brand-secondary-light"
                >
                  Explore &rarr;
                </Link>
              </div>

              {!data || data.recentlyAdded.length === 0 ? (
                <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-8 text-center">
                  <p className="text-sm text-brand-muted">
                    {data?.lidarrConfigured
                      ? 'No artists with downloaded tracks in Lidarr yet.'
                      : 'Connect Lidarr to display library artists.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {data.recentlyAdded.map((artist) => (
                    <MediaCard
                      key={artist.foreignArtistId}
                      kind="artist"
                      title={artist.title}
                      subtitle={artist.genres.slice(0, 2).join(' · ') || 'Artist'}
                      meta={`${artist.trackFileCount} / ${artist.trackCount} tracks`}
                      coverUrl={artist.coverUrl}
                      availability={artist.availability}
                      href={`/artist/${artist.foreignArtistId}`}
                    />
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      <ArtistRequestModal
        artist={requestTarget}
        onClose={() => setRequestTarget(null)}
        onRequested={handleRequested}
      />
    </AppShell>
  );
}
