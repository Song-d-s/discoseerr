'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, RefreshCw, XCircle } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { CoverImage } from '@/components/CoverImage';
import { StatusBadge } from '@/components/StatusBadge';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';
import { useQualityProfiles } from '@/components/useQualityProfiles';
import { extractCoverFromImagesJson } from '@/lib/lidarr/cover';

interface RequestRow {
  id: number;
  type: 'ARTIST' | 'ALBUM';
  status: string;
  qualityProfileId: number | null;
  error: string | null;
  createdAt: string;
  user: {
    id: number;
    plexUsername: string | null;
  };
  artist: {
    foreignArtistId: string;
    title: string;
    images: string | null;
  };
  album: {
    foreignAlbumId: string;
    title: string;
    images: string | null;
  } | null;
  progress: {
    trackCount: number;
    trackFileCount: number;
    percent: number;
    albumCount: number | null;
    downloading: number;
    queuedBytesLeft: number | null;
  } | null;
}

function formatBytesLeft(bytes: number): string {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
  return `${Math.round(bytes / 1048576)} MB`;
}

export default function RequestsPage() {
  const { user, refreshAuth } = useAuth();
  const { showToast } = useToast();
  const { profiles } = useQualityProfiles();
  const profileName = (id: number) => profiles.find((p) => p.id === id)?.name;

  const [filter, setFilter] = useState<string>('ALL');
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<number | null>(null);

  const loadRequests = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filter !== 'ALL') qs.set('filter', filter);
      if (user?.role === 'ADMIN') qs.set('scope', scope);
      const res = await fetch(`/api/requests?${qs.toString()}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as {
          requests: RequestRow[];
          counts: Record<string, number>;
        };
        setRequests(data.requests);
        setCounts(data.counts);
      }
    } finally {
      setLoading(false);
    }
  }, [filter, scope, user?.role]);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams();
    if (filter !== 'ALL') qs.set('filter', filter);
    if (user?.role === 'ADMIN') qs.set('scope', scope);
    fetch(`/api/requests?${qs.toString()}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const data = (await res.json()) as {
          requests: RequestRow[];
          counts: Record<string, number>;
        };
        if (!active) return;
        setRequests(data.requests);
        setCounts(data.counts);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filter, scope, user?.role]);

  useEffect(() => {
    const hasActive = requests.some(
      (r) => r.status === 'PENDING' || r.status === 'APPROVED'
    );
    if (!hasActive) return;
    const t = setInterval(() => {
      void loadRequests(true);
    }, 30_000);
    return () => clearInterval(t);
  }, [requests, loadRequests]);

  const handleDecision = async (id: number, action: 'approve' | 'decline') => {
    setActingId(id);
    try {
      const res = await fetch(`/api/request/${id}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(data.error || 'Action failed', 'error');
        return;
      }
      if (data.request?.status === 'FAILED') {
        showToast(`Retry failed: ${data.request.error || 'Lidarr error'}`, 'error');
      } else {
        showToast(
          action === 'approve' ? 'Request approved & pushed' : 'Request declined',
          'success'
        );
      }
      await refreshAuth();
      await loadRequests();
    } finally {
      setActingId(null);
    }
  };

  const tabs = ['ALL', 'PENDING', 'APPROVED', 'COMPLETED', 'FAILED', 'DECLINED'];

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white">Requests</h1>
            <p className="mt-1 text-xs text-brand-muted">
              Track artist and album request status from submission to Lidarr completion.
            </p>
          </div>

          {user?.role === 'ADMIN' && (
            <div className="inline-flex border border-brand-mid/40 bg-brand-surface p-1">
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`px-3 py-1.5 text-xs font-semibold transition ${ scope === 'all' ? 'bg-brand-secondary text-brand-deep' : 'text-brand-muted' }`}
              >
                All Family
              </button>
              <button
                type="button"
                onClick={() => setScope('mine')}
                className={`px-3 py-1.5 text-xs font-semibold transition ${ scope === 'mine' ? 'bg-brand-secondary text-brand-deep' : 'text-brand-muted' }`}
              >
                Mine
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilter(t)}
              className={`px-3.5 py-2 text-xs font-semibold transition ${ filter === t ? 'bg-brand-secondary text-brand-deep' : 'border border-brand-mid/40 bg-brand-surface/75 text-brand-neutral-dark hover:bg-brand-surface' }`}
            >
              {t === 'ALL' ? 'All' : t.charAt(0) + t.slice(1).toLowerCase()} (
              {counts[t] ?? 0})
            </button>
          ))}
        </div>

        {loading ? (
          <div className="space-y-3" role="status" aria-label="Loading requests">
            {Array.from({ length: 3 }, (_, i) => (
              <div
                key={i}
                className="flex animate-pulse flex-col gap-4 border border-brand-mid/40 bg-brand-surface/75 p-4 sm:flex-row sm:items-center"
              >
                <div className="h-16 w-16 shrink-0 bg-brand-mid/40" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="h-3 w-24 rounded bg-brand-mid/40" />
                  <div className="h-4 w-48 rounded bg-brand-mid/50" />
                  <div className="h-2.5 w-full max-w-md rounded bg-brand-mid/30" />
                </div>
                <div className="h-8 w-24 shrink-0 bg-brand-mid/30" />
              </div>
            ))}
            <span className="sr-only">Loading&hellip;</span>
          </div>
        ) : requests.length === 0 ? (
          <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-12 text-center">
            <p className="text-sm font-medium text-brand-neutral-dark">No matching requests</p>
            <Link
              href="/search"
              className="mt-3 inline-flex bg-brand-secondary px-4 py-2 text-xs font-semibold text-brand-deep hover:bg-brand-secondary-light"
            >
              Browse &amp; Request Music
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {requests.map((r) => {
              const cover =
                extractCoverFromImagesJson(r.album?.images) ??
                extractCoverFromImagesJson(r.artist.images);
              const href =
                r.type === 'ALBUM' && r.album
                  ? `/album/${r.album.foreignAlbumId}`
                  : `/artist/${r.artist.foreignArtistId}`;

              return (
                <div
                  key={r.id}
                  className="flex flex-col gap-4 border border-brand-mid/40 bg-brand-surface/60 p-4 sm:flex-row sm:items-start"
                >
                  <Link
                    href={href}
                    className="h-16 w-16 shrink-0 overflow-hidden border border-brand-mid/40"
                  >
                    <CoverImage
                      src={cover}
                      alt={r.album?.title || r.artist.title}
                      kind={r.type === 'ALBUM' ? 'album' : 'artist'}
                    />
                  </Link>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={r.status} />
                      <span className="border border-brand-mid/50 px-2 py-0.5 font-mono text-[10px] tracking-[0.15em] text-brand-neutral-dark uppercase">
                        {r.type}
                      </span>
                      {r.qualityProfileId != null && (
                        <span
                          className="border border-brand-mid/50 px-2 py-0.5 font-mono text-[10px] tracking-[0.15em] text-brand-neutral-dark uppercase"
                          title="Lidarr quality profile chosen with this request"
                        >
                          {profileName(r.qualityProfileId) ??
                            `Profile ${r.qualityProfileId}`}
                        </span>
                      )}
                      <span className="text-[11px] text-brand-muted">
                        by {r.user.plexUsername ?? 'Plex User'} ·{' '}
                        {new Date(r.createdAt).toLocaleDateString()}
                      </span>
                    </div>

                    <Link
                      href={href}
                      className="mt-1.5 block truncate font-display text-base font-semibold text-white transition-colors hover:text-brand-secondary"
                    >
                      {r.type === 'ALBUM' && r.album ? r.album.title : r.artist.title}
                    </Link>

                    <p className="text-xs text-brand-muted">
                      {r.type === 'ALBUM' ? (
                        <Link
                          href={`/artist/${r.artist.foreignArtistId}`}
                          className="hover:underline"
                        >
                          {r.artist.title}
                        </Link>
                      ) : (
                        'Full Discography'
                      )}
                    </p>

                    {r.status === 'APPROVED' &&
                      r.progress &&
                      (r.progress.trackCount > 0 || r.progress.downloading > 0) && (
                        <div className="mt-2.5 max-w-xl">
                          <div
                            className="h-1.5 w-full overflow-hidden bg-brand-mid/40"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={r.progress.percent}
                            aria-label={`${r.artist.title} request progress`}
                          >
                            <div
                              className="h-full bg-brand-accent transition-all duration-500"
                              style={{ width: `${r.progress.percent}%` }}
                            />
                          </div>
                          <p className="mt-1.5 font-mono text-[10px] tracking-[0.1em] text-brand-muted uppercase">
                            {r.progress.trackCount > 0 &&
                              `${r.progress.trackFileCount}/${r.progress.trackCount} tracks downloaded`}
                            {r.progress.albumCount != null
                              ? ` · ${r.progress.albumCount} albums`
                              : ''}
                            {r.progress.downloading > 0
                              ? ` · ${r.progress.downloading} downloading${
                                  r.progress.queuedBytesLeft
                                    ? ` (${formatBytesLeft(r.progress.queuedBytesLeft)})`
                                    : ''
                                }`
                              : ''}
                          </p>
                        </div>
                      )}

                    {r.error && (
                      <p className="mt-2 border border-brand-danger/30 bg-brand-danger/10 px-2.5 py-1.5 text-xs text-brand-danger-light">
                        {r.error}
                      </p>
                    )}
                  </div>

                  {user?.role === 'ADMIN' &&
                    (r.status === 'PENDING' ||
                      r.status === 'FAILED' ||
                      r.status === 'APPROVED') && (
                      <div className="flex shrink-0 items-center gap-2">
                        {(r.status === 'PENDING' || r.status === 'FAILED') && (
                          <button
                            type="button"
                            disabled={actingId === r.id}
                            onClick={() => void handleDecision(r.id, 'approve')}
                            className="inline-flex items-center gap-1.5 bg-brand-secondary px-3 py-1.5 text-xs font-semibold text-brand-deep hover:bg-brand-accent-dim disabled:opacity-60"
                          >
                            {r.status === 'FAILED' ? (
                              <RefreshCw className="h-3.5 w-3.5" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            {r.status === 'FAILED' ? 'Retry' : 'Approve'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void handleDecision(r.id, 'decline')}
                          className="inline-flex items-center gap-1.5 border border-brand-danger/35 bg-brand-danger/10 px-3 py-1.5 text-xs font-semibold text-brand-danger-light hover:bg-brand-danger/20 disabled:opacity-60"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Decline
                        </button>
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
