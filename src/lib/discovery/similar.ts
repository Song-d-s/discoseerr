import { prisma } from '@/lib/db';
import {
  fetchDeezerRelatedArtistNames,
  resolveArtistMediaBatch,
} from '@/lib/discovery/deezer';
import type { DiscoveryCandidate } from '@/lib/discovery/engine';
import { artistVariantStem, weightedSampleOrder } from '@/lib/discovery/utils';
import {
  getArtistNeighborsBatch,
  type NeighborEdge,
} from '@/lib/discovery/listenbrainz';
import { normalizeArtistName } from '@/lib/discovery/plex-history';
import {
  listUserDiscoveryFeedback,
  upsertSimilarityCacheRow,
} from '@/lib/discovery/store';
import {
  computeArtistAvailability,
  pickLatestRequest,
} from '@/lib/lidarr/availability';
import { extractCoverUrl, lidarrClient } from '@/lib/lidarr/client';

export interface SimilarArtistItem extends DiscoveryCandidate {
  availability: string;
  inLibrary: boolean;
}

export interface SimilarArtistsPayload {
  similar: SimilarArtistItem[];
  counts: {
    missing: number;
    total: number;
  };
}

const MISSING_STATUSES = new Set(['NONE', 'DECLINED', 'FAILED']);

/**
 * Fetches similar artists for an Artist Detail page, enriched with Lidarr
 * library/request availability, Deezer cover art, and optional reshuffle draw.
 */
export async function getSimilarArtistsForMbz(opts: {
  foreignArtistId: string;
  artistName?: string | null;
  userId: number;
  shuffle?: boolean;
  excludeMbids?: Set<string>;
}): Promise<SimilarArtistsPayload> {
  const seedMbid = opts.foreignArtistId.trim().toLowerCase();
  const initialName = opts.artistName?.trim() || null;

  const [neighborsMap, libraryArtists, queueRes, feedback] = await Promise.all([
    getArtistNeighborsBatch([{ mbid: seedMbid, name: initialName || seedMbid }]),
    lidarrClient.getLibraryArtists().catch(() => []),
    lidarrClient.getQueue().catch(() => ({ records: [] })),
    listUserDiscoveryFeedback(opts.userId),
  ]);

  const libByMbid = new Map(
    libraryArtists
      .filter((a) => Boolean(a.foreignArtistId))
      .map((a) => [a.foreignArtistId.toLowerCase(), a])
  );
  const resolvedSeedName =
    initialName || libByMbid.get(seedMbid)?.artistName?.trim() || null;

  let rawEdges: NeighborEdge[] = neighborsMap.get(seedMbid) ?? [];

  // Fallback to Deezer /related -> Lidarr lookup if ListenBrainz has 0 edges
  if (rawEdges.length === 0 && resolvedSeedName) {
    const relatedNames = await fetchDeezerRelatedArtistNames(resolvedSeedName);
    if (relatedNames.length > 0) {
      const lookups = await Promise.all(
        relatedNames.slice(0, 6).map(async (relName, idx) => {
          const hits = await lidarrClient.lookupArtists(relName).catch(() => []);
          const target = normalizeArtistName(relName);
          const exact = hits.find(
            (h) =>
              h.foreignArtistId &&
              h.foreignArtistId.toLowerCase() !== seedMbid &&
              normalizeArtistName(h.artistName) === target
          );
          if (!exact) return null;
          return {
            mbid: exact.foreignArtistId.toLowerCase(),
            name: exact.artistName,
            comment: exact.disambiguation ?? null,
            type: exact.artistType ?? null,
            score: Math.max(100, 1000 - idx * 100),
          } satisfies NeighborEdge;
        })
      );

      const fallbackEdges = lookups.filter(
        (e): e is NonNullable<typeof e> => e !== null
      );
      if (fallbackEdges.length > 0) {
        rawEdges = fallbackEdges;
        await upsertSimilarityCacheRow({
          sourceMbid: seedMbid,
          sourceName: resolvedSeedName,
          neighborsJson: JSON.stringify(fallbackEdges),
          fetchedAt: new Date(),
        }).catch(() => {});
      }
    }
  }

  const dismissedMbids = new Set(
    feedback
      .filter((f) => f.action === 'DISMISS')
      .map((f) => f.foreignArtistId.toLowerCase())
  );
  const tunedMbids = new Set(
    feedback
      .filter((f) => f.action === 'TUNE_IN')
      .map((f) => f.foreignArtistId.toLowerCase())
  );

  const seenStems = new Set<string>();
  if (resolvedSeedName) {
    const seedStem = artistVariantStem(resolvedSeedName);
    if (seedStem) seenStems.add(seedStem);
  }

  const filteredEdges: NeighborEdge[] = [];
  for (const edge of rawEdges) {
    const mbid = edge.mbid.toLowerCase();
    if (mbid === seedMbid || dismissedMbids.has(mbid)) continue;
    const stem = artistVariantStem(edge.name) || mbid;
    if (seenStems.has(stem)) continue;
    seenStems.add(stem);
    filteredEdges.push({ ...edge, mbid });
    if (filteredEdges.length >= 60) break;
  }

  if (filteredEdges.length === 0) {
    return { similar: [], counts: { missing: 0, total: 0 } };
  }

  const neighborMbids = filteredEdges.map((e) => e.mbid);
  const artistReqs = await prisma.request.findMany({
    where: {
      type: 'ARTIST',
      artist: { foreignArtistId: { in: neighborMbids } },
    },
    include: { artist: { select: { foreignArtistId: true } } },
    orderBy: { createdAt: 'desc' },
  });

  const reqsByMbid = new Map<string, typeof artistReqs>();
  for (const r of artistReqs) {
    const key = r.artist.foreignArtistId.toLowerCase();
    const list = reqsByMbid.get(key) ?? [];
    list.push(r);
    reqsByMbid.set(key, list);
  }

  const rootScores = filteredEdges.map((e) => Math.sqrt(Math.max(1, e.score)));
  const maxRoot = Math.max(...rootScores);
  const minRoot = Math.min(...rootScores);

  const enriched = filteredEdges.map((edge, idx) => {
    const libArtist = libByMbid.get(edge.mbid);
    const matchingReqs = reqsByMbid.get(edge.mbid) ?? [];
    const latestReq = pickLatestRequest(matchingReqs);
    const availability = computeArtistAvailability(
      libArtist ?? { monitored: false },
      queueRes.records,
      latestReq
    );
    const inLibrary = availability === 'AVAILABLE' || availability === 'PARTIAL';
    const matchPercent =
      filteredEdges.length <= 1 || maxRoot <= minRoot
        ? 92
        : Math.round(64 + ((rootScores[idx] - minRoot) / (maxRoot - minRoot)) * 34);

    return {
      edge,
      libArtist,
      availability,
      inLibrary,
      matchPercent,
    };
  });

  const missingCount = enriched.filter((e) => MISSING_STATUSES.has(e.availability)).length;
  const totalCount = enriched.length;

  const excludeSet = opts.excludeMbids;
  const unseen = excludeSet
    ? enriched.filter((e) => !excludeSet.has(e.edge.mbid))
    : enriched;
  const seen = excludeSet
    ? enriched.filter((e) => excludeSet.has(e.edge.mbid))
    : [];

  const orderBucket = (bucket: typeof enriched) =>
    opts.shuffle
      ? weightedSampleOrder(bucket, (item) =>
          Math.pow(Math.sqrt(Math.max(1, item.edge.score)), 0.8)
        )
      : bucket;

  const ordered = [...orderBucket(unseen), ...orderBucket(seen)];

  const missingPicked = ordered
    .filter((e) => MISSING_STATUSES.has(e.availability))
    .slice(0, 16);
  const nonMissingPicked = ordered
    .filter((e) => !MISSING_STATUSES.has(e.availability))
    .slice(0, 8);

  const pickedSet = new Set([...missingPicked, ...nonMissingPicked]);
  const pickedOrdered = ordered.filter((e) => pickedSet.has(e)).slice(0, 24);

  const deezerTargets: Array<{ foreignArtistId: string; name: string }> = [];
  const localCovers = new Map<string, string>();
  for (const item of pickedOrdered) {
    const localCover = item.libArtist
      ? extractCoverUrl(item.libArtist.images, ['poster', 'fanart', 'cover'])
      : null;
    if (localCover) {
      localCovers.set(item.edge.mbid, localCover);
    } else {
      deezerTargets.push({
        foreignArtistId: item.edge.mbid,
        name: item.edge.name,
      });
    }
  }

  const mediaMap =
    deezerTargets.length > 0
      ? await resolveArtistMediaBatch(deezerTargets)
      : new Map();

  const reason = resolvedSeedName
    ? `Similar to ${resolvedSeedName}`
    : 'Similar artist';

  const similar: SimilarArtistItem[] = pickedOrdered.map((item) => {
    const localCover = localCovers.get(item.edge.mbid) ?? null;
    const media = mediaMap.get(item.edge.mbid);
    return {
      foreignArtistId: item.edge.mbid,
      title: item.edge.name,
      comment: item.edge.comment,
      artistType: item.edge.type,
      coverUrl: localCover ?? media?.coverUrl ?? null,
      deezerArtistId: media?.deezerArtistId ?? null,
      matchPercent: item.matchPercent,
      reason,
      hop: 1,
      viaSeedNames: resolvedSeedName ? [resolvedSeedName] : [],
      tunedIn: tunedMbids.has(item.edge.mbid),
      availability: item.availability,
      inLibrary: item.inLibrary,
    };
  });

  return {
    similar,
    counts: {
      missing: missingCount,
      total: totalCount,
    },
  };
}
