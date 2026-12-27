import axios from 'axios';
import type { LidarrArtistResource } from '@/lib/lidarr/types';
import { getSettings } from '@/lib/settings';

export interface PlexArtistSeed {
  foreignArtistId: string;
  artistName: string;
  playCount: number;
  recentPlayCount: number;
  recencyScore: number;
  lastViewedAt: number | null;
}

export interface PlexTasteSeeds {
  personalSeeds: PlexArtistSeed[];
  serverTopSeeds: PlexArtistSeed[];
}

interface CachedPlexMeta {
  key: string;
  expiresAt: number;
  sectionKey: string | null;
  accounts: Array<{ id: number; name: string }>;
}

const META_TTL_MS = 15 * 60_000;
const TASTE_TTL_MS = 10 * 60_000;
const ONE_DAY_MS = 86_400_000;
const PLAY_HALF_LIFE_DAYS = 14;
const FRESH_BOOST_HALF_LIFE_DAYS = 5;
const SERVER_HALF_LIFE_DAYS = 21;
const RECENT_PLAY_WINDOW_MS = 7 * ONE_DAY_MS;
const UUID_MBID_RE = /^mbid:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Exponential time-decay weight for a single Plex track play (~14-day half-life,
 * tapering toward a 0.20 floor so older favorites still contribute weakly).
 */
export function playRecencyWeight(viewedAtMs: number | null, nowMs = Date.now()): number {
  if (!viewedAtMs || !Number.isFinite(viewedAtMs) || viewedAtMs <= 0) {
    return 0.55;
  }
  const ageDays = Math.max(0, (nowMs - viewedAtMs) / ONE_DAY_MS);
  return 0.2 + 0.8 * Math.pow(2, -ageDays / PLAY_HALF_LIFE_DAYS);
}

/**
 * Multiplier favoring artists spun recently (~5-day half-life from +35% down to 1.0x).
 */
export function artistFreshnessMultiplier(
  lastViewedAtMs: number | null,
  nowMs = Date.now()
): number {
  if (!lastViewedAtMs || !Number.isFinite(lastViewedAtMs) || lastViewedAtMs <= 0) {
    return 1.0;
  }
  const ageDays = Math.max(0, (nowMs - lastViewedAtMs) / ONE_DAY_MS);
  return 1 + 0.35 * Math.pow(2, -ageDays / FRESH_BOOST_HALF_LIFE_DAYS);
}

const globalForPlexHistory = globalThis as unknown as {
  plexMetaCache?: CachedPlexMeta;
  plexTasteCache?: Map<string, { expiresAt: number; value: PlexTasteSeeds }>;
};

export function clearPlexHistoryCache(): void {
  globalForPlexHistory.plexMetaCache = undefined;
  globalForPlexHistory.plexTasteCache?.clear();
}

export function normalizeArtistName(name: string): string {
  return name.replace(/[\u2010-\u2015\u2212]/g, '-').trim().toLowerCase();
}

function extractMbidFromGuids(guids: unknown): string | null {
  if (!Array.isArray(guids)) return null;
  for (const g of guids) {
    if (!g || typeof g !== 'object') continue;
    const rawId = String((g as { id?: unknown }).id ?? '');
    const m = rawId.match(UUID_MBID_RE);
    if (m?.[1]) return m[1].toLowerCase();
  }
  return null;
}

async function resolvePlexSectionAndAccounts(
  plexUrl: string,
  plexToken: string
): Promise<{ sectionKey: string | null; accounts: Array<{ id: number; name: string }> }> {
  const metaKey = `${plexUrl}::${plexToken.length}:${plexToken.slice(-4)}`;
  const hit = globalForPlexHistory.plexMetaCache;
  if (hit && hit.key === metaKey && hit.expiresAt > Date.now()) {
    return { sectionKey: hit.sectionKey, accounts: hit.accounts };
  }

  const headers = { 'X-Plex-Token': plexToken, Accept: 'application/json' };
  const [secRes, accRes] = await Promise.all([
    axios
      .get(`${plexUrl}/library/sections`, { headers, timeout: 4500 })
      .catch(() => null),
    axios
      .get(`${plexUrl}/accounts`, { headers, timeout: 4500 })
      .catch(() => null),
  ]);

  const dirs =
    (secRes?.data as { MediaContainer?: { Directory?: Array<Record<string, unknown>> } })
      ?.MediaContainer?.Directory ?? [];
  const musicDir = dirs.find((d) => String(d?.type ?? '') === 'artist');
  const sectionKey = musicDir?.key != null ? String(musicDir.key) : null;

  const rawAccounts =
    (accRes?.data as { MediaContainer?: { Account?: Array<Record<string, unknown>> } })
      ?.MediaContainer?.Account ?? [];
  const accounts = rawAccounts
    .map((a) => ({
      id: Number(a?.id),
      name: String(a?.name ?? '').trim(),
    }))
    .filter((a) => Number.isFinite(a.id) && a.id > 0);

  globalForPlexHistory.plexMetaCache = {
    key: metaKey,
    expiresAt: Date.now() + META_TTL_MS,
    sectionKey,
    accounts,
  };

  return { sectionKey, accounts };
}

/**
 * Fetches personal and server-wide Music artist play seeds from Plex without
 * blocking on unbounded library scans (max 15 viewCount + 15 recently-played
 * artists, 300 recent track plays, and 1 comma-batched metadata call), scored
 * with per-play exponential recency decay. Never leaks tokens or throws on outage.
 */
export async function getPlexTasteSeeds(
  user: { id: number; plexId: number | null; plexUsername: string | null },
  libraryArtists: LidarrArtistResource[]
): Promise<PlexTasteSeeds> {
  const empty: PlexTasteSeeds = { personalSeeds: [], serverTopSeeds: [] };

  try {
    const settings = await getSettings();
    const plexUrl = settings.plexUrl.trim().replace(/\/$/, '');
    const plexToken = settings.plexToken.trim();
    if (!plexUrl || !plexToken) return empty;

    if (!globalForPlexHistory.plexTasteCache) {
      globalForPlexHistory.plexTasteCache = new Map();
    }
    const cacheKey = `${plexUrl}::${user.id}::${user.plexId ?? ''}::${user.plexUsername ?? ''}`;
    const cached = globalForPlexHistory.plexTasteCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const { sectionKey, accounts } = await resolvePlexSectionAndAccounts(plexUrl, plexToken);
    if (!sectionKey) return empty;

    const nowMs = Date.now();
    const matchedAccount =
      (user.plexUsername
        ? accounts.find(
            (a) => a.name && a.name.toLowerCase() === user.plexUsername!.toLowerCase()
          )
        : undefined) ??
      (user.plexId != null
        ? accounts.find((a) => a.id === user.plexId)
        : undefined);
    const accountId = matchedAccount?.id ?? null;

    const headers = { 'X-Plex-Token': plexToken, Accept: 'application/json' };
    const sectionUrl = `${plexUrl}/library/sections/${encodeURIComponent(sectionKey)}/all`;
    const [topRes, recentServerRes, historyRes] = await Promise.all([
      axios
        .get(sectionUrl, {
          params: {
            type: 8,
            includeGuids: 1,
            sort: 'viewCount:desc',
            'X-Plex-Container-Start': 0,
            'X-Plex-Container-Size': 15,
          },
          headers,
          timeout: 4500,
        })
        .catch(() => null),
      axios
        .get(sectionUrl, {
          params: {
            type: 8,
            includeGuids: 1,
            sort: 'lastViewedAt:desc',
            'X-Plex-Container-Start': 0,
            'X-Plex-Container-Size': 15,
          },
          headers,
          timeout: 4500,
        })
        .catch(() => null),
      accountId != null
        ? axios
            .get(`${plexUrl}/status/sessions/history/all`, {
              params: {
                librarySectionID: sectionKey,
                accountID: accountId,
                sort: 'viewedAt:desc',
                'X-Plex-Container-Start': 0,
                'X-Plex-Container-Size': 300,
              },
              headers,
              timeout: 4500,
            })
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    const lidarrByName = new Map<string, string>();
    for (const artist of libraryArtists) {
      if (artist.foreignArtistId && artist.artistName) {
        lidarrByName.set(
          normalizeArtistName(artist.artistName),
          artist.foreignArtistId.toLowerCase()
        );
      }
    }

    const mbidByRatingKey = new Map<string, string>();
    const serverSeedMap = new Map<string, PlexArtistSeed>();

    const topMeta =
      (topRes?.data as { MediaContainer?: { Metadata?: Array<Record<string, unknown>> } })
        ?.MediaContainer?.Metadata ?? [];
    const recentServerMeta =
      (
        recentServerRes?.data as {
          MediaContainer?: { Metadata?: Array<Record<string, unknown>> };
        }
      )?.MediaContainer?.Metadata ?? [];

    for (const item of [...topMeta, ...recentServerMeta]) {
      const title = String(item?.title ?? '').trim();
      if (!title) continue;
      const mbid =
        extractMbidFromGuids(item?.Guid) ??
        lidarrByName.get(normalizeArtistName(title)) ??
        null;
      const rk = item?.ratingKey != null ? String(item.ratingKey) : null;
      if (rk && mbid) {
        mbidByRatingKey.set(rk, mbid);
      }
      if (!mbid) continue;

      const viewCount = Number(item?.viewCount ?? 1);
      const safePlayCount = Number.isFinite(viewCount) && viewCount > 0 ? viewCount : 1;
      const lastViewedAtSec = Number(item?.lastViewedAt ?? 0);
      const lastViewedAt =
        Number.isFinite(lastViewedAtSec) && lastViewedAtSec > 0
          ? lastViewedAtSec * 1000
          : null;
      const prev = serverSeedMap.get(mbid);
      const mergedPlayCount = Math.max(prev?.playCount ?? 0, safePlayCount);
      const mergedLastViewed =
        lastViewedAt && prev?.lastViewedAt
          ? Math.max(lastViewedAt, prev.lastViewedAt)
          : lastViewedAt ?? prev?.lastViewedAt ?? null;
      const ageDays = mergedLastViewed
        ? Math.max(0, (nowMs - mergedLastViewed) / ONE_DAY_MS)
        : 30;
      const serverDecay = 0.35 + 0.65 * Math.pow(2, -ageDays / SERVER_HALF_LIFE_DAYS);
      const recencyScore = Number(
        (
          Math.max(0.5, Math.log2(1 + mergedPlayCount)) *
          serverDecay *
          artistFreshnessMultiplier(mergedLastViewed, nowMs)
        ).toFixed(4)
      );

      serverSeedMap.set(mbid, {
        foreignArtistId: mbid,
        artistName: title,
        playCount: mergedPlayCount,
        recentPlayCount:
          mergedLastViewed && nowMs - mergedLastViewed <= RECENT_PLAY_WINDOW_MS ? 1 : 0,
        recencyScore,
        lastViewedAt: mergedLastViewed,
      });
    }

    const serverTopSeeds = Array.from(serverSeedMap.values())
      .sort((a, b) => b.recencyScore - a.recencyScore)
      .slice(0, 20);

    const histMeta =
      (historyRes?.data as { MediaContainer?: { Metadata?: Array<Record<string, unknown>> } })
        ?.MediaContainer?.Metadata ?? [];

    const grouped = new Map<
      string,
      {
        ratingKey: string | null;
        artistName: string;
        playCount: number;
        recentPlayCount: number;
        decayedPlays: number;
        lastViewedAt: number | null;
      }
    >();

    for (const item of histMeta) {
      const artistName = String(item?.grandparentTitle ?? '').trim();
      if (!artistName) continue;
      const rkFromKey = String(item?.grandparentKey ?? '').match(
        /\/library\/metadata\/(\d+)/
      )?.[1];
      const rk =
        rkFromKey ??
        (item?.grandparentRatingKey != null ? String(item.grandparentRatingKey) : null);

      const groupKey = rk || `name:${normalizeArtistName(artistName)}`;
      const viewedAtSec = Number(item?.viewedAt ?? 0);
      const viewedAtMs =
        Number.isFinite(viewedAtSec) && viewedAtSec > 0 ? viewedAtSec * 1000 : null;
      const isRecentPlay = Boolean(
        viewedAtMs && nowMs - viewedAtMs <= RECENT_PLAY_WINDOW_MS
      );
      const playWeight = playRecencyWeight(viewedAtMs, nowMs);

      const existing = grouped.get(groupKey);
      if (existing) {
        existing.playCount += 1;
        if (isRecentPlay) existing.recentPlayCount += 1;
        existing.decayedPlays += playWeight;
        if (viewedAtMs && (!existing.lastViewedAt || viewedAtMs > existing.lastViewedAt)) {
          existing.lastViewedAt = viewedAtMs;
        }
      } else {
        grouped.set(groupKey, {
          ratingKey: rk,
          artistName,
          playCount: 1,
          recentPlayCount: isRecentPlay ? 1 : 0,
          decayedPlays: playWeight,
          lastViewedAt: viewedAtMs,
        });
      }
    }

    const topPersonalRaw = Array.from(grouped.values())
      .map((entry) => ({
        ...entry,
        recencyScore:
          entry.decayedPlays * artistFreshnessMultiplier(entry.lastViewedAt, nowMs),
      }))
      .sort((a, b) => {
        if (Math.abs(b.recencyScore - a.recencyScore) > 1e-6) {
          return b.recencyScore - a.recencyScore;
        }
        const timeDiff = (b.lastViewedAt ?? 0) - (a.lastViewedAt ?? 0);
        if (timeDiff !== 0) return timeDiff;
        return b.playCount - a.playCount;
      })
      .slice(0, 14);

    const unresolvedKeys: string[] = [];
    for (const entry of topPersonalRaw) {
      if (!entry.ratingKey) continue;
      if (mbidByRatingKey.has(entry.ratingKey)) continue;
      if (lidarrByName.has(normalizeArtistName(entry.artistName))) continue;
      if (!unresolvedKeys.includes(entry.ratingKey) && unresolvedKeys.length < 12) {
        unresolvedKeys.push(entry.ratingKey);
      }
    }

    if (unresolvedKeys.length > 0) {
      const batchRes = await axios
        .get(`${plexUrl}/library/metadata/${unresolvedKeys.join(',')}`, {
          params: { includeGuids: 1 },
          headers,
          timeout: 4500,
        })
        .catch(() => null);
      const items =
        (batchRes?.data as { MediaContainer?: { Metadata?: Array<Record<string, unknown>> } })
          ?.MediaContainer?.Metadata ?? [];
      for (const item of items) {
        const rk = item?.ratingKey != null ? String(item.ratingKey) : null;
        const mbid = extractMbidFromGuids(item?.Guid);
        if (rk && mbid) {
          mbidByRatingKey.set(rk, mbid);
        }
      }
    }

    const personalSeeds: PlexArtistSeed[] = [];
    for (const entry of topPersonalRaw) {
      const mbid =
        (entry.ratingKey ? mbidByRatingKey.get(entry.ratingKey) : undefined) ??
        lidarrByName.get(normalizeArtistName(entry.artistName));
      if (!mbid) continue;
      personalSeeds.push({
        foreignArtistId: mbid,
        artistName: entry.artistName,
        playCount: entry.playCount,
        recentPlayCount: entry.recentPlayCount,
        recencyScore: Number(entry.recencyScore.toFixed(4)),
        lastViewedAt: entry.lastViewedAt,
      });
    }

    const result: PlexTasteSeeds = { personalSeeds, serverTopSeeds };
    globalForPlexHistory.plexTasteCache.set(cacheKey, {
      expiresAt: Date.now() + TASTE_TTL_MS,
      value: result,
    });
    return result;
  } catch {
    return empty;
  }
}
