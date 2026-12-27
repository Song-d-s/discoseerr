import axios from 'axios';
import { isValidMbid } from '@/lib/lidarr/mbid';
import type { AlbumMediumItem, AlbumTrackItem } from '@/lib/lidarr/types';

const TTL_1H = 3_600_000;

interface SkyHookMedium {
  Position?: number;
  Name?: string;
  Format?: string;
}

interface SkyHookTrack {
  Id?: string;
  RecordingId?: string;
  TrackName?: string;
  TrackNumber?: string | number;
  TrackPosition?: number;
  DurationMs?: number;
  MediumNumber?: number;
}

interface SkyHookRelease {
  Id?: string;
  Title?: string;
  Status?: string;
  Disambiguation?: string;
  Country?: string[];
  ReleaseDate?: string;
  Media?: SkyHookMedium[];
  Tracks?: SkyHookTrack[];
}

interface SkyHookAlbumResponse {
  Releases?: SkyHookRelease[];
}

export interface SkyHookTracklistResult {
  tracks: AlbumTrackItem[];
  media: AlbumMediumItem[];
}

interface CacheEntry {
  expiresAt: number;
  value: SkyHookTracklistResult;
}

const globalForSkyHook = globalThis as unknown as {
  skyHookTrackCache?: Map<string, CacheEntry>;
};

export function clearSkyHookCache(): void {
  globalForSkyHook.skyHookTrackCache?.clear();
}

function skyhookBase(): string | null {
  const configured = process.env.LIDARR_SKYHOOK_URL?.trim();
  if (configured) return configured.replace(/\/$/, '');
  if (process.env.VITEST) return null;
  return 'https://api.lidarr.audio';
}

const NON_STANDARD_DISAMBIGUATION_RE =
  /deluxe|bonus|box|immersion|expanded|remaster|anniversary|live|demo|instrument/i;
const PREFERRED_COUNTRY_RE =
  /^(US|United States|GB|United Kingdom|XW|Worldwide|XE|Europe)$/i;

function scoreRelease(rel: SkyHookRelease): number {
  let score = 0;
  if (rel.Status === 'Official') score += 100;
  if ((rel.Media?.length ?? 1) === 1) score += 30;
  if (!rel.Disambiguation || !NON_STANDARD_DISAMBIGUATION_RE.test(rel.Disambiguation)) {
    score += 20;
  }
  if (rel.Country?.some((c) => PREFERRED_COUNTRY_RE.test(c))) {
    score += 15;
  }
  return score;
}

function parseReleaseTime(raw?: string): number {
  if (!raw) return Number.POSITIVE_INFINITY;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : Number.POSITIVE_INFINITY;
}

function pickCanonicalRelease(
  releases: SkyHookRelease[],
  preferredReleaseIds?: string[]
): SkyHookRelease | null {
  const withTracks = releases.filter(
    (rel) => Array.isArray(rel.Tracks) && rel.Tracks.length > 0
  );
  if (withTracks.length === 0) return null;

  if (preferredReleaseIds && preferredReleaseIds.length > 0) {
    const prefSet = new Set(preferredReleaseIds.map((id) => id.trim().toLowerCase()));
    const preferred = withTracks.find(
      (rel) => rel.Id && prefSet.has(rel.Id.trim().toLowerCase())
    );
    if (preferred) return preferred;
  }

  return [...withTracks].sort((a, b) => {
    const scoreDiff = scoreRelease(b) - scoreRelease(a);
    if (scoreDiff !== 0) return scoreDiff;
    return parseReleaseTime(a.ReleaseDate) - parseReleaseTime(b.ReleaseDate);
  })[0];
}

/**
 * Fetches canonical release-group tracklists from Lidarr's SkyHook metadata API
 * for catalog albums that have not yet been added to Lidarr's library.
 */
export async function fetchSkyHookAlbumTracks(
  foreignAlbumId: string,
  preferredReleaseIds?: string[]
): Promise<SkyHookTracklistResult> {
  const base = skyhookBase();
  const cleanMbid = foreignAlbumId.trim().toLowerCase();
  if (!base || !isValidMbid(cleanMbid)) {
    return { tracks: [], media: [] };
  }

  const prefKey = (preferredReleaseIds ?? [])
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(',');
  const cacheKey = `${base}::${cleanMbid}::${prefKey}`;

  if (!globalForSkyHook.skyHookTrackCache) {
    globalForSkyHook.skyHookTrackCache = new Map();
  }
  const hit = globalForSkyHook.skyHookTrackCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value;
  }

  try {
    const res = await axios.get<SkyHookAlbumResponse>(
      `${base}/api/v0.4/album/${encodeURIComponent(cleanMbid)}`,
      {
        headers: { Accept: 'application/json' },
        timeout: 8000,
      }
    );
    const releases = Array.isArray(res.data?.Releases) ? res.data.Releases : [];
    const chosen = pickCanonicalRelease(releases, preferredReleaseIds);
    if (!chosen || !chosen.Tracks) {
      const empty: SkyHookTracklistResult = { tracks: [], media: [] };
      globalForSkyHook.skyHookTrackCache.set(cacheKey, {
        expiresAt: Date.now() + TTL_1H,
        value: empty,
      });
      return empty;
    }

    const orderedTracks = chosen.Tracks
      .map((t, idx) => ({ t, idx }))
      .sort((a, b) => {
        const medDiff = (a.t.MediumNumber ?? 1) - (b.t.MediumNumber ?? 1);
        if (medDiff !== 0) return medDiff;
        const posA =
          typeof a.t.TrackPosition === 'number' && a.t.TrackPosition > 0
            ? a.t.TrackPosition
            : a.idx;
        const posB =
          typeof b.t.TrackPosition === 'number' && b.t.TrackPosition > 0
            ? b.t.TrackPosition
            : b.idx;
        return posA - posB;
      })
      .map(({ t, idx }): AlbumTrackItem => {
        const mediumNumber =
          typeof t.MediumNumber === 'number' && t.MediumNumber > 0 ? t.MediumNumber : 1;
        const position =
          typeof t.TrackPosition === 'number' && t.TrackPosition > 0
            ? t.TrackPosition
            : idx + 1;
        const rawNum =
          t.TrackNumber !== undefined && t.TrackNumber !== null && String(t.TrackNumber).trim()
            ? String(t.TrackNumber).trim()
            : String(position);
        return {
          id: t.Id || `${mediumNumber}-${position}-${idx}`,
          position,
          trackNumber: rawNum,
          mediumNumber,
          title: (t.TrackName || 'Untitled').trim(),
          durationMs:
            typeof t.DurationMs === 'number' && t.DurationMs > 0 ? t.DurationMs : null,
          explicit: false,
          hasFile: null,
        };
      });

    const media: AlbumMediumItem[] = Array.isArray(chosen.Media)
      ? [...chosen.Media]
          .sort((a, b) => (a.Position ?? 1) - (b.Position ?? 1))
          .map((m, idx) => ({
            mediumNumber:
              typeof m.Position === 'number' && m.Position > 0 ? m.Position : idx + 1,
            name: m.Name?.trim() || null,
            format: m.Format?.trim() || null,
          }))
      : [];

    const result: SkyHookTracklistResult = { tracks: orderedTracks, media };
    globalForSkyHook.skyHookTrackCache.set(cacheKey, {
      expiresAt: Date.now() + TTL_1H,
      value: result,
    });
    return result;
  } catch {
    return { tracks: [], media: [] };
  }
}
