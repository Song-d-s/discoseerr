'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowUpRight,
  Fingerprint,
  Loader2,
  Search as SearchIcon,
  Wand2,
} from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { AlbumModal, type AlbumModalItem } from '@/components/AlbumModal';
import { QualityProfileSelect } from '@/components/QualityProfileSelect';
import { useQualityProfiles } from '@/components/useQualityProfiles';
import { Eyebrow } from '@/components/Eyebrow';
import { MediaCard } from '@/components/MediaCard';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';
import { parseMbidSearchQuery, type ParsedMbidQuery } from '@/lib/lidarr/mbid';

interface SearchArtist {
  foreignArtistId: string;
  title: string;
  disambiguation: string | null;
  genres: string[];
  coverUrl: string | null;
  availability: string;
}

interface SearchAlbum {
  foreignAlbumId: string;
  title: string;
  artistName: string;
  foreignArtistId: string | null;
  releaseDate: string | null;
  albumType: string;
  coverUrl: string | null;
  availability: string;
  statistics: {
    trackCount?: number;
    trackFileCount?: number;
  } | null;
  request: {
    id: number;
    status: string;
    error: string | null;
  } | null;
}

interface SearchApiResponse {
  mbidQuery?: ParsedMbidQuery | null;
  artists?: SearchArtist[];
  albums?: SearchAlbum[];
  lidarrConfigured?: boolean;
  error?: string;
}

function SearchContent({ initialQ }: { initialQ: string }) {
  const router = useRouter();
  const { user, refreshAuth } = useAuth();
  const { showToast } = useToast();

  const [input, setInput] = useState(initialQ);
  const [tab, setTab] = useState<'all' | 'artists' | 'albums'>('all');
  const [loading, setLoading] = useState(Boolean(initialQ.trim()));
  const [lidarrConfigured, setLidarrConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mbidQuery, setMbidQuery] = useState<ParsedMbidQuery | null>(null);
  const [artists, setArtists] = useState<SearchArtist[]>([]);
  const [albums, setAlbums] = useState<SearchAlbum[]>([]);
  const [requestingKey, setRequestingKey] = useState<string | null>(null);

  const { profiles, defaultId } = useQualityProfiles();
  const [qualityProfileId, setQualityProfileId] = useState<number | null>(null);
  const effectiveQualityProfileId = qualityProfileId ?? defaultId;
  const [selectedAlbum, setSelectedAlbum] = useState<AlbumModalItem | null>(null);

  const liveParsedMbid = parseMbidSearchQuery(input);

  const runSearch = useCallback(async (term: string) => {
    const clean = term.trim();
    if (!clean) {
      setArtists([]);
      setAlbums([]);
      setMbidQuery(null);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/search?term=${encodeURIComponent(clean)}`,
        { cache: 'no-store' }
      );
      const data = (await res.json()) as SearchApiResponse;
      if (data.lidarrConfigured === false) {
        setLidarrConfigured(false);
        setMbidQuery(null);
        setArtists([]);
        setAlbums([]);
        return;
      }
      setLidarrConfigured(true);
      if (!res.ok) {
        setError(data.error || 'Search failed');
        return;
      }
      setMbidQuery(data.mbidQuery ?? null);
      setArtists(data.artists ?? []);
      setAlbums(data.albums ?? []);
    } catch {
      setError('Network error while searching Lidarr');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const clean = initialQ.trim();
    if (!clean) return;
    let active = true;
    fetch(`/api/search?term=${encodeURIComponent(clean)}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = (await res.json()) as SearchApiResponse;
        if (!active) return;
        if (data.lidarrConfigured === false) {
          setLidarrConfigured(false);
          setMbidQuery(null);
          setArtists([]);
          setAlbums([]);
          return;
        }
        setLidarrConfigured(true);
        if (!res.ok) {
          setError(data.error || 'Search failed');
          return;
        }
        setError(null);
        setMbidQuery(data.mbidQuery ?? null);
        setArtists(data.artists ?? []);
        setAlbums(data.albums ?? []);
      })
      .catch(() => {
        if (active) setError('Network error while searching Lidarr');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialQ]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = input.trim();
    if (!clean) return;
    router.push(`/search?q=${encodeURIComponent(clean)}`);
  };

  const quickRequestArtist = async (artist: SearchArtist) => {
    setRequestingKey(`artist:${artist.foreignArtistId}`);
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
        showToast(data.error || 'Request failed', 'error');
        return;
      }
      if (data.request?.status === 'FAILED') {
        showToast(`Lidarr error: ${data.request.error || 'Failed'}`, 'error');
      } else {
        showToast(`Requested "${artist.title}"`, 'success');
      }
      await refreshAuth();
      await runSearch(initialQ);
    } finally {
      setRequestingKey(null);
    }
  };

  const quickRequestAlbum = async (album: SearchAlbum) => {
    setRequestingKey(`album:${album.foreignAlbumId}`);
    try {
      const res = await fetch('/api/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ALBUM',
          foreignArtistId: album.foreignArtistId ?? undefined,
          foreignAlbumId: album.foreignAlbumId,
          qualityProfileId: effectiveQualityProfileId ?? undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        request?: { status: string; error?: string | null };
      };
      if (!res.ok) {
        showToast(data.error || 'Request failed', 'error');
        return;
      }
      if (data.request?.status === 'FAILED') {
        showToast(`Lidarr error: ${data.request.error || 'Failed'}`, 'error');
      } else {
        showToast(`Requested "${album.title}"`, 'success');
      }
      await refreshAuth();
      await runSearch(initialQ);
    } finally {
      setRequestingKey(null);
    }
  };

  const singleExactArtist =
    mbidQuery && artists.length === 1 && albums.length === 0 ? artists[0] : null;
  const singleExactAlbum =
    mbidQuery && albums.length === 1 && artists.length === 0 ? albums[0] : null;

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white">Search music</h1>
            <p className="mt-1 text-xs text-brand-muted">
              Search by name, MusicBrainz ID (MBID), or MusicBrainz URL — powered directly by your Lidarr lookup cache.
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          <form onSubmit={handleSubmit} className="flex gap-2.5">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-4 h-4.5 w-4.5 -translate-y-1/2 text-brand-muted" />
              <input
                type="search"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Search artists, albums, MusicBrainz ID (MBID), or MusicBrainz URL..."
                className="h-12 w-full border border-brand-mid/40 bg-brand-surface/90 pr-4 pl-11 text-sm text-white placeholder-brand-muted outline-none focus:border-brand-secondary"
              />
            </div>
            <button
              type="submit"
              className="clip-oblique h-12 min-h-11 bg-brand-secondary px-6 text-sm font-semibold text-brand-deep transition hover:bg-brand-secondary-light"
            >
              Search
            </button>
          </form>

          {liveParsedMbid && (
            <div className="flex flex-wrap items-center gap-2 border border-brand-secondary/35 bg-brand-secondary/10 px-3.5 py-2 font-mono text-[11px] tracking-[0.12em] text-brand-secondary-light uppercase">
              <Fingerprint
                className="h-3.5 w-3.5 shrink-0 text-brand-secondary"
                aria-hidden="true"
              />
              <span>Exact MusicBrainz Target</span>
              <span>
                · {liveParsedMbid.entityHint ? liveParsedMbid.entityHint.toUpperCase() : 'AUTO-DETECT'}
              </span>
              <span className="truncate text-white lowercase">· {liveParsedMbid.mbid}</span>
            </div>
          )}
        </div>

        {!lidarrConfigured && (
          <div className="flex flex-col gap-4 border border-brand-warn/35 bg-brand-warn/10 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-brand-warn" />
              <div>
                <h2 className="text-sm font-bold text-brand-text">
                  Lidarr API Key Required
                </h2>
                <p className="mt-1 text-xs text-brand-muted/80">
                  Music search requires an active Lidarr connection.
                </p>
              </div>
            </div>
            {user?.role === 'ADMIN' && (
              <Link
                href="/setup"
                className="inline-flex min-h-11 items-center gap-2 bg-brand-warn px-4 py-2 text-xs font-bold text-brand-deep hover:bg-brand-warn"
              >
                <Wand2 className="h-4 w-4" />
                Configure Lidarr
              </Link>
            )}
          </div>
        )}

        {error && (
          <div className="border border-brand-danger/35 bg-brand-danger/10 px-4 py-3 text-sm text-brand-danger-light">
            {error}
          </div>
        )}

        {initialQ && lidarrConfigured && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {[
                { id: 'all', label: `All (${artists.length + albums.length})` },
                { id: 'artists', label: `Artists (${artists.length})` },
                { id: 'albums', label: `Albums (${albums.length})` },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as 'all' | 'artists' | 'albums')}
                  className={`min-h-11 px-4 py-2 text-xs font-semibold transition ${
                    tab === item.id
                      ? 'bg-brand-secondary text-brand-deep'
                      : 'border border-brand-mid/40 bg-brand-surface/70 text-brand-neutral-dark hover:bg-brand-surface'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <QualityProfileSelect
              profiles={profiles}
              defaultId={defaultId}
              value={effectiveQualityProfileId}
              onChange={setQualityProfileId}
              selectId="search-quality-profile"
            />
          </div>
        )}

        {loading ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 className="h-7 w-7 animate-spin text-brand-secondary-light" />
          </div>
        ) : !initialQ ? (
          <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-12 text-center">
            <SearchIcon className="mx-auto h-9 w-9 text-brand-mid" />
            <p className="mt-3 text-sm font-medium text-brand-neutral-dark">
              Start typing an artist, album name, or MusicBrainz ID / URL
            </p>
          </div>
        ) : lidarrConfigured && artists.length === 0 && albums.length === 0 && !error ? (
          <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-12 text-center">
            {mbidQuery ? (
              <div className="space-y-2">
                <p className="text-sm font-medium text-white">
                  No MusicBrainz match found for{' '}
                  <span className="font-mono text-brand-secondary-light">
                    {mbidQuery.mbid}
                  </span>
                </p>
                <p className="text-xs text-brand-muted">
                  Lidarr resolves MusicBrainz Artist, Release Group, and Release MBIDs. Double-check the ID or prefix with{' '}
                  <span className="font-mono text-brand-neutral-dark">artist:</span> or{' '}
                  <span className="font-mono text-brand-neutral-dark">album:</span>.
                </p>
              </div>
            ) : (
              <p className="text-sm font-medium text-brand-neutral-dark">
                No results found for &ldquo;{initialQ}&rdquo;
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-8">
            {mbidQuery && (artists.length > 0 || albums.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-3 border border-brand-mid/40 bg-brand-surface/75 px-4 py-3">
                <Eyebrow>Exact MusicBrainz Match</Eyebrow>
                {singleExactArtist && (
                  <Link
                    href={`/artist/${singleExactArtist.foreignArtistId}`}
                    className="inline-flex min-h-11 items-center gap-1.5 border border-brand-mid/50 bg-brand-surface px-4 text-xs font-semibold text-white transition hover:border-brand-secondary"
                  >
                    Open Artist Page
                    <ArrowUpRight className="h-4 w-4" />
                  </Link>
                )}
                {singleExactAlbum && (
                  <Link
                    href={`/album/${singleExactAlbum.foreignAlbumId}`}
                    className="inline-flex min-h-11 items-center gap-1.5 border border-brand-mid/50 bg-brand-surface px-4 text-xs font-semibold text-white transition hover:border-brand-secondary"
                  >
                    Open Album Page &amp; Tracklist
                    <ArrowUpRight className="h-4 w-4" />
                  </Link>
                )}
              </div>
            )}

            {(tab === 'all' || tab === 'artists') && artists.length > 0 && (
              <section>
                <h2 className="mb-4 text-lg font-bold text-white">Artists</h2>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {artists.map((artist) => (
                    <MediaCard
                      key={artist.foreignArtistId}
                      kind="artist"
                      title={artist.title}
                      subtitle={
                        artist.disambiguation ||
                        artist.genres.slice(0, 2).join(' · ') ||
                        'Artist'
                      }
                      coverUrl={artist.coverUrl}
                      availability={artist.availability}
                      href={`/artist/${artist.foreignArtistId}`}
                      onRequest={() => void quickRequestArtist(artist)}
                      requesting={
                        requestingKey === `artist:${artist.foreignArtistId}`
                      }
                    />
                  ))}
                </div>
              </section>
            )}

            {(tab === 'all' || tab === 'albums') && albums.length > 0 && (
              <section>
                <h2 className="mb-4 text-lg font-bold text-white">Albums</h2>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {albums.map((album) => {
                    const yr = album.releaseDate
                      ? new Date(album.releaseDate).getFullYear()
                      : null;
                    return (
                      <MediaCard
                        key={album.foreignAlbumId}
                        kind="album"
                        title={album.title}
                        subtitle={album.artistName}
                        meta={[
                          album.albumType,
                          yr && !Number.isNaN(yr) ? String(yr) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        coverUrl={album.coverUrl}
                        availability={album.availability}
                        onClick={() =>
                          setSelectedAlbum({
                            foreignAlbumId: album.foreignAlbumId,
                            foreignArtistId: album.foreignArtistId,
                            title: album.title,
                            artistName: album.artistName,
                            releaseDate: album.releaseDate,
                            albumType: album.albumType,
                            coverUrl: album.coverUrl,
                            availability: album.availability,
                            trackCount: album.statistics?.trackCount ?? null,
                            trackFileCount: album.statistics?.trackFileCount ?? 0,
                            requestError: album.request?.error ?? null,
                          })
                        }
                        onRequest={() => void quickRequestAlbum(album)}
                        requesting={
                          requestingKey === `album:${album.foreignAlbumId}`
                        }
                      />
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      <AlbumModal
        album={selectedAlbum}
        onClose={() => setSelectedAlbum(null)}
        onRequested={() => void runSearch(initialQ)}
      />
    </AppShell>
  );
}

function SearchPageInner() {
  const searchParams = useSearchParams();
  const initialQ = searchParams.get('q') ?? searchParams.get('term') ?? '';
  return <SearchContent key={initialQ} initialQ={initialQ} />;
}

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <AppShell>
          <div className="flex h-64 items-center justify-center">
            <Loader2 className="h-7 w-7 animate-spin text-brand-secondary-light" />
          </div>
        </AppShell>
      }
    >
      <SearchPageInner />
    </Suspense>
  );
}
