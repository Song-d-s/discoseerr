import { prisma } from '@/lib/db';
import { resolveArtistMediaBatch } from '@/lib/discovery/deezer';
import { getArtistNeighborsBatch, type NeighborEdge } from '@/lib/discovery/listenbrainz';
import { getPlexTasteSeeds } from '@/lib/discovery/plex-history';
import { listUserDiscoveryFeedback } from '@/lib/discovery/store';
import { artistVariantStem, weightedSampleOrder } from '@/lib/discovery/utils';
import { lidarrClient } from '@/lib/lidarr/client';

export type DiscoverySeedSource = 'tuned' | 'requested' | 'plex' | 'library';

export interface DiscoveryCandidate {
  foreignArtistId: string;
  title: string;
  comment: string | null;
  artistType: string | null;
  coverUrl: string | null;
  deezerArtistId: number | null;
  matchPercent: number;
  reason: string;
  hop: 1 | 2;
  viaSeedNames: string[];
  libraryLinkCount?: number;
  tunedIn: boolean;
}

export interface DiscoveryShelf {
  id: string;
  eyebrow: string;
  title: string;
  items: DiscoveryCandidate[];
}

export interface DiscoverySeedBadge {
  foreignArtistId: string;
  name: string;
  source: DiscoverySeedSource;
  recent?: boolean;
}

export interface DiscoveryPayload {
  personalized: boolean;
  queue: DiscoveryCandidate[];
  spotlightShelves: DiscoveryShelf[];
  libraryBlindSpots: DiscoveryCandidate[];
  activeSeeds: DiscoverySeedBadge[];
  dismissedCount: number;
  totalPoolCount: number;
}

const WALK_CACHE_TTL_MS = 5 * 60_000;
const ONE_DAY_MS = 86_400_000;
const SEED_HALF_LIFE_DAYS = 21;
const RECENT_SEED_WINDOW_MS = 7 * ONE_DAY_MS;

const globalForWalk = globalThis as unknown as {
  discoveryWalkCache?: Map<number, { expiresAt: number; value: DiscoveryPayload }>;
};

export function invalidateUserDiscoveryCache(userId?: number): void {
  if (!globalForWalk.discoveryWalkCache) return;
  if (typeof userId === 'number') {
    globalForWalk.discoveryWalkCache.delete(userId);
  } else {
    globalForWalk.discoveryWalkCache.clear();
  }
}

export function emptyDiscoveryPayload(): DiscoveryPayload {
  return {
    personalized: false,
    queue: [],
    spotlightShelves: [],
    libraryBlindSpots: [],
    activeSeeds: [],
    dismissedCount: 0,
    totalPoolCount: 0,
  };
}

export { artistVariantStem, weightedSampleOrder };

/**
 * Exponential time-decay weight for feedback, request, and seed recency
 * (~21-day half-life with a 0.25 long-term floor).
 */
export function seedRecencyDecay(timestampMs: number, nowMs = Date.now()): number {
  const ageDays = Math.max(0, (nowMs - timestampMs) / ONE_DAY_MS);
  return 0.25 + 0.75 * Math.pow(2, -ageDays / SEED_HALF_LIFE_DAYS);
}

function rowNormalize(
  edges: NeighborEdge[]
): Array<{ edge: NeighborEdge; prob: number }> {
  if (edges.length === 0) return [];
  const weights = edges.map((e) => Math.sqrt(Math.max(1, e.score)));
  const total = weights.reduce((acc, w) => acc + w, 0);
  if (total <= 0) return [];
  return edges.map((edge, idx) => ({
    edge,
    prob: weights[idx] / total,
  }));
}

function pickPrimarySource(sources: Set<DiscoverySeedSource>): DiscoverySeedSource {
  if (sources.has('tuned')) return 'tuned';
  if (sources.has('requested')) return 'requested';
  if (sources.has('plex')) return 'plex';
  return 'library';
}

interface InternalSeed {
  mbid: string;
  name: string;
  weight: number;
  pi0: number;
  primarySource: DiscoverySeedSource;
  sources: Set<DiscoverySeedSource>;
  recentActivity: boolean;
  recentPlex: boolean;
}

/**
 * Builds personalized Markov random-walk recommendations for a signed-in user,
 * combining user feedback (`TUNE_IN`/`DISMISS`), Discoseerr requests, Plex Music
 * play history, Lidarr library state, ListenBrainz co-listening graphs, and Deezer covers.
 */
export async function buildUserDiscovery(
  user: { id: number; plexId: number | null; plexUsername: string | null },
  opts?: {
    forceRefresh?: boolean;
    shuffle?: boolean;
    excludeMbids?: Set<string>;
  }
): Promise<DiscoveryPayload> {
  if (!globalForWalk.discoveryWalkCache) {
    globalForWalk.discoveryWalkCache = new Map();
  }

  const shuffle = Boolean(opts?.shuffle);
  const excludeMbids = opts?.excludeMbids;

  if (!opts?.forceRefresh && !shuffle) {
    const cached = globalForWalk.discoveryWalkCache.get(user.id);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const [libraryArtists, allRequests, userRequests, userFeedback] = await Promise.all([
    lidarrClient.getLibraryArtists().catch(() => []),
    prisma.request.findMany({
      where: { status: { in: ['PENDING', 'APPROVED', 'COMPLETED'] } },
      include: { artist: { select: { foreignArtistId: true } } },
    }),
    prisma.request.findMany({
      where: { userId: user.id, status: { not: 'DECLINED' } },
      include: { artist: true },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    listUserDiscoveryFeedback(user.id),
  ]);

  const plexSeeds = await getPlexTasteSeeds(user, libraryArtists);

  const dismissedFeedback = userFeedback.filter((f) => f.action === 'DISMISS');
  const tunedFeedback = userFeedback.filter((f) => f.action === 'TUNE_IN');
  const tunedSet = new Set(tunedFeedback.map((f) => f.foreignArtistId.toLowerCase()));

  const excludedMbids = new Set<string>();
  for (const a of libraryArtists) {
    if (!a.foreignArtistId) continue;
    const ownedOrTracked =
      (a.statistics?.trackFileCount ?? 0) > 0 ||
      Boolean(a.monitored) ||
      (typeof a.id === 'number' && a.id > 0);
    if (ownedOrTracked) {
      excludedMbids.add(a.foreignArtistId.toLowerCase());
    }
  }
  for (const r of allRequests) {
    if (r.artist.foreignArtistId) {
      excludedMbids.add(r.artist.foreignArtistId.toLowerCase());
    }
  }
  for (const f of dismissedFeedback) {
    excludedMbids.add(f.foreignArtistId.toLowerCase());
  }

  const nowMs = Date.now();
  const seedAccumulator = new Map<
    string,
    {
      mbid: string;
      name: string;
      weight: number;
      sources: Set<DiscoverySeedSource>;
      recentActivity: boolean;
      recentPlex: boolean;
    }
  >();

  const addSeedWeight = (
    rawMbid: string,
    name: string,
    weight: number,
    source: DiscoverySeedSource,
    flags?: { recentActivity?: boolean; recentPlex?: boolean }
  ) => {
    const mbid = rawMbid.trim().toLowerCase();
    if (!mbid) return;
    const prev = seedAccumulator.get(mbid);
    if (prev) {
      prev.weight += weight;
      prev.sources.add(source);
      prev.recentActivity = prev.recentActivity || Boolean(flags?.recentActivity);
      prev.recentPlex = prev.recentPlex || Boolean(flags?.recentPlex);
      if (name && prev.name === mbid) prev.name = name;
    } else {
      seedAccumulator.set(mbid, {
        mbid,
        name: name.trim() || mbid,
        weight,
        sources: new Set([source]),
        recentActivity: Boolean(flags?.recentActivity),
        recentPlex: Boolean(flags?.recentPlex),
      });
    }
  };

  for (const f of tunedFeedback) {
    const ts = f.updatedAt.getTime();
    addSeedWeight(f.foreignArtistId, f.artistName, 2.4 * seedRecencyDecay(ts, nowMs), 'tuned', {
      recentActivity: nowMs - ts <= RECENT_SEED_WINDOW_MS,
    });
  }

  const seenReqMbids = new Set<string>();
  for (const r of userRequests) {
    const mbid = r.artist.foreignArtistId?.toLowerCase();
    if (!mbid || seenReqMbids.has(mbid)) continue;
    seenReqMbids.add(mbid);
    const ts = r.createdAt.getTime();
    addSeedWeight(mbid, r.artist.title, 2.2 * seedRecencyDecay(ts, nowMs), 'requested', {
      recentActivity: nowMs - ts <= RECENT_SEED_WINDOW_MS,
    });
  }

  for (const s of plexSeeds.personalSeeds) {
    const rawScore =
      typeof s.recencyScore === 'number' && s.recencyScore > 0
        ? s.recencyScore
        : Math.max(1, s.playCount) *
          (s.lastViewedAt ? seedRecencyDecay(s.lastViewedAt, nowMs) : 0.65);
    const w = Math.min(3.5, 0.85 * Math.log2(1 + Math.max(0.2, rawScore)));
    const isRecentPlex =
      (s.recentPlayCount ?? 0) > 0 ||
      Boolean(s.lastViewedAt && nowMs - s.lastViewedAt <= RECENT_SEED_WINDOW_MS);
    addSeedWeight(s.foreignArtistId, s.artistName, w, 'plex', {
      recentActivity: isRecentPlex,
      recentPlex: isRecentPlex,
    });
  }

  const personalized = seedAccumulator.size > 0;

  if (!personalized) {
    for (const s of plexSeeds.serverTopSeeds.slice(0, 10)) {
      const w = Math.min(2.2, 0.75 * Math.log2(1 + Math.max(0.5, s.recencyScore || 1)));
      const recent =
        (s.recentPlayCount ?? 0) > 0 ||
        Boolean(s.lastViewedAt && nowMs - s.lastViewedAt <= RECENT_SEED_WINDOW_MS);
      addSeedWeight(s.foreignArtistId, s.artistName, w, 'library', {
        recentActivity: recent,
      });
    }
    if (seedAccumulator.size === 0) {
      const topLib = [...libraryArtists]
        .filter((a) => (a.statistics?.trackFileCount ?? 0) > 0 && a.foreignArtistId)
        .sort(
          (a, b) =>
            (b.statistics?.trackFileCount ?? 0) - (a.statistics?.trackFileCount ?? 0)
        )
        .slice(0, 10);
      for (const a of topLib) {
        addSeedWeight(a.foreignArtistId, a.artistName, 1.0, 'library');
      }
    }
  }

  const maxSeeds = shuffle ? 16 : 14;
  const allSeedsSorted = Array.from(seedAccumulator.values()).sort(
    (a, b) => b.weight - a.weight
  );
  const selectedSeedMap = new Map<string, (typeof allSeedsSorted)[number]>();
  for (const s of allSeedsSorted) {
    if (!s.sources.has('plex')) continue;
    selectedSeedMap.set(s.mbid, s);
    if (selectedSeedMap.size >= 6) break;
  }
  let reqTunedCount = 0;
  for (const s of allSeedsSorted) {
    if (selectedSeedMap.has(s.mbid)) continue;
    if (!s.sources.has('tuned') && !s.sources.has('requested')) continue;
    selectedSeedMap.set(s.mbid, s);
    reqTunedCount += 1;
    if (reqTunedCount >= 6) break;
  }
  for (const s of allSeedsSorted) {
    if (selectedSeedMap.size >= maxSeeds) break;
    if (!selectedSeedMap.has(s.mbid)) {
      selectedSeedMap.set(s.mbid, s);
    }
  }
  const rankedRawSeeds = Array.from(selectedSeedMap.values()).sort(
    (a, b) => b.weight - a.weight
  );

  const effectiveSeedWeights = rankedRawSeeds.map((s) =>
    shuffle ? s.weight * (0.72 + Math.random() * 0.56) : s.weight
  );
  const totalSeedWeight =
    effectiveSeedWeights.reduce((acc, w) => acc + w, 0) || 1;
  const topUserSeeds: InternalSeed[] = rankedRawSeeds.map((s, idx) => ({
    mbid: s.mbid,
    name: s.name,
    weight: effectiveSeedWeights[idx],
    pi0: effectiveSeedWeights[idx] / totalSeedWeight,
    primarySource: pickPrimarySource(s.sources),
    sources: s.sources,
    recentActivity: s.recentActivity,
    recentPlex: s.recentPlex,
  }));

  // Library blind-spot seeds: top played server artists + top Lidarr artists by track files
  const blindSpotSeedMap = new Map<string, { mbid: string; name: string }>();
  for (const s of plexSeeds.serverTopSeeds) {
    const mbid = s.foreignArtistId.toLowerCase();
    if (!blindSpotSeedMap.has(mbid) && blindSpotSeedMap.size < 10) {
      blindSpotSeedMap.set(mbid, { mbid, name: s.artistName });
    }
  }
  const libByTracks = [...libraryArtists]
    .filter((a) => (a.statistics?.trackFileCount ?? 0) > 0 && a.foreignArtistId)
    .sort(
      (a, b) => (b.statistics?.trackFileCount ?? 0) - (a.statistics?.trackFileCount ?? 0)
    );
  for (const a of libByTracks) {
    if (blindSpotSeedMap.size >= 10) break;
    const mbid = a.foreignArtistId.toLowerCase();
    if (!blindSpotSeedMap.has(mbid)) {
      blindSpotSeedMap.set(mbid, { mbid, name: a.artistName });
    }
  }
  const blindSpotSeeds = Array.from(blindSpotSeedMap.values());

  const recentDismissed = dismissedFeedback.slice(0, 5).map((f) => ({
    mbid: f.foreignArtistId.toLowerCase(),
    name: f.artistName,
  }));

  const firstHopBatchInput = [
    ...topUserSeeds.map((s) => ({ mbid: s.mbid, name: s.name })),
    ...blindSpotSeeds,
    ...recentDismissed,
  ];
  const firstHopMap = await getArtistNeighborsBatch(firstHopBatchInput);

  // Compute 1-hop probability mass π^(1) = π_0 P
  const mass1ByMbid = new Map<string, number>();
  const metaByMbid = new Map<
    string,
    { name: string; comment: string | null; artistType: string | null }
  >();
  const directContribs = new Map<
    string,
    Map<
      string,
      {
        seedMbid: string;
        seedName: string;
        seedSource: DiscoverySeedSource;
        recentPlex: boolean;
        mass: number;
      }
    >
  >();

  for (const seed of topUserSeeds) {
    const edges = firstHopMap.get(seed.mbid) ?? [];
    for (const { edge, prob } of rowNormalize(edges)) {
      const delta = seed.pi0 * prob;
      mass1ByMbid.set(edge.mbid, (mass1ByMbid.get(edge.mbid) ?? 0) + delta);
      if (!metaByMbid.has(edge.mbid)) {
        metaByMbid.set(edge.mbid, {
          name: edge.name,
          comment: edge.comment,
          artistType: edge.type,
        });
      }
      let seedContribs = directContribs.get(edge.mbid);
      if (!seedContribs) {
        seedContribs = new Map();
        directContribs.set(edge.mbid, seedContribs);
      }
      const prev = seedContribs.get(seed.mbid);
      if (prev) {
        prev.mass += delta;
        prev.recentPlex = prev.recentPlex || seed.recentPlex;
      } else {
        seedContribs.set(seed.mbid, {
          seedMbid: seed.mbid,
          seedName: seed.name,
          seedSource: seed.primarySource,
          recentPlex: seed.recentPlex,
          mass: delta,
        });
      }
    }
  }

  // Pick top 6 intermediate bridge nodes M by π^(1)(M) (in-library bridges walk into missing 2-hop territory!)
  const dismissedMbidSet = new Set(dismissedFeedback.map((f) => f.foreignArtistId.toLowerCase()));
  const bridgeNodes = Array.from(mass1ByMbid.entries())
    .filter(([mbid]) => !dismissedMbidSet.has(mbid))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([mbid, mass]) => ({
      mbid,
      name: metaByMbid.get(mbid)?.name ?? mbid,
      mass,
    }));

  const secondHopMap =
    bridgeNodes.length > 0
      ? await getArtistNeighborsBatch(
          bridgeNodes.map((b) => ({ mbid: b.mbid, name: b.name }))
        )
      : new Map<string, NeighborEdge[]>();

  // Compute 2-hop probability mass π^(2) = π^(1) P
  const mass2ByMbid = new Map<string, number>();
  const bestTwoHopPath = new Map<
    string,
    { seedMbid: string; seedName: string; bridgeName: string; mass: number }
  >();

  for (const bridge of bridgeNodes) {
    const bridgeContribs = directContribs.get(bridge.mbid);
    let topRoot: { seedMbid: string; seedName: string } | null = null;
    if (bridgeContribs) {
      let bestMass = -1;
      for (const [seedMbid, c] of bridgeContribs.entries()) {
        if (c.mass > bestMass) {
          bestMass = c.mass;
          topRoot = { seedMbid, seedName: c.seedName };
        }
      }
    }

    const edges = secondHopMap.get(bridge.mbid) ?? [];
    for (const { edge, prob } of rowNormalize(edges)) {
      const delta2 = bridge.mass * prob;
      mass2ByMbid.set(edge.mbid, (mass2ByMbid.get(edge.mbid) ?? 0) + delta2);
      if (!metaByMbid.has(edge.mbid)) {
        metaByMbid.set(edge.mbid, {
          name: edge.name,
          comment: edge.comment,
          artistType: edge.type,
        });
      }
      if (topRoot) {
        const prevPath = bestTwoHopPath.get(edge.mbid);
        if (!prevPath || delta2 > prevPath.mass) {
          bestTwoHopPath.set(edge.mbid, {
            seedMbid: topRoot.seedMbid,
            seedName: topRoot.seedName,
            bridgeName: bridge.name,
            mass: delta2,
          });
        }
      }
    }
  }

  // Build dismissal repulsion distributions
  const dismissDists = recentDismissed.map((d) => {
    const map = new Map<string, number>();
    for (const { edge, prob } of rowNormalize(firstHopMap.get(d.mbid) ?? [])) {
      map.set(edge.mbid, prob);
    }
    return map;
  });

  // Combine 1-hop + 2-hop scores, convergence boost, and dismissal damping
  const candidatePool = new Set<string>([...mass1ByMbid.keys(), ...mass2ByMbid.keys()]);
  interface ScoredCandidate {
    mbid: string;
    stem: string;
    finalScore: number;
    hop: 1 | 2;
    primarySeedMbid: string;
    viaSeedNames: string[];
    reason: string;
  }

  const rawScored: ScoredCandidate[] = [];
  for (const mbid of candidatePool) {
    if (excludedMbids.has(mbid)) continue;
    const m1 = mass1ByMbid.get(mbid) ?? 0;
    const m2 = mass2ByMbid.get(mbid) ?? 0;
    const raw = 0.68 * m1 + 0.32 * m2;
    if (raw <= 0) continue;

    const contribs = directContribs.get(mbid);
    const twoHop = bestTwoHopPath.get(mbid);
    const distinctSeedSet = new Set<string>(contribs ? contribs.keys() : []);
    if (twoHop) distinctSeedSet.add(twoHop.seedMbid);

    let score = raw * (1 + 0.18 * Math.min(4, Math.max(0, distinctSeedSet.size - 1)));
    for (const dMap of dismissDists) {
      const dp = dMap.get(mbid) ?? 0;
      if (dp > 0) {
        score *= 1 - Math.min(0.75, 4 * dp);
      }
    }

    const sortedDirect = contribs
      ? Array.from(contribs.values()).sort((a, b) => b.mass - a.mass)
      : [];

    let reason: string;
    let hop: 1 | 2 = 1;
    let viaSeedNames: string[] = [];
    let primarySeedMbid = '';

    if (sortedDirect.length >= 2) {
      reason = `Similar to ${sortedDirect[0].seedName} & ${sortedDirect[1].seedName}`;
      viaSeedNames = [sortedDirect[0].seedName, sortedDirect[1].seedName];
      primarySeedMbid = sortedDirect[0].seedMbid;
    } else if (sortedDirect.length === 1) {
      reason =
        sortedDirect[0].seedSource === 'plex' && sortedDirect[0].recentPlex
          ? `Because you recently played ${sortedDirect[0].seedName}`
          : `Because you like ${sortedDirect[0].seedName}`;
      viaSeedNames = [sortedDirect[0].seedName];
      primarySeedMbid = sortedDirect[0].seedMbid;
    } else if (twoHop) {
      hop = 2;
      reason = `Via ${twoHop.seedName} → ${twoHop.bridgeName}`;
      viaSeedNames = [twoHop.seedName, twoHop.bridgeName];
      primarySeedMbid = twoHop.seedMbid;
    } else {
      continue;
    }

    const displayName = metaByMbid.get(mbid)?.name ?? mbid;
    rawScored.push({
      mbid,
      stem: artistVariantStem(displayName) || mbid,
      finalScore: score,
      hop,
      primarySeedMbid,
      viaSeedNames,
      reason,
    });
  }

  rawScored.sort((a, b) => b.finalScore - a.finalScore);

  // Deduplicate artist variants (e.g. "Artist" vs "Artist & The Backing Band")
  const scoredCandidates: ScoredCandidate[] = [];
  const seenPoolStems = new Set<string>();
  for (const cand of rawScored) {
    if (seenPoolStems.has(cand.stem)) continue;
    seenPoolStems.add(cand.stem);
    scoredCandidates.push(cand);
  }

  const pickDiverseCandidates = (
    pool: ScoredCandidate[],
    limit: number,
    pickedStems: Set<string>,
    seedCounts: Map<string, number>
  ): ScoredCandidate[] => {
    const remaining = pool.filter((c) => !pickedStems.has(c.stem));
    const chosen: ScoredCandidate[] = [];

    while (chosen.length < limit && remaining.length > 0) {
      let bestIdx = 0;
      if (shuffle) {
        const windowSize = Math.min(75, remaining.length);
        let bestKey = -1;
        for (let i = 0; i < windowSize; i++) {
          const cand = remaining[i];
          const count = seedCounts.get(cand.primarySeedMbid) ?? 0;
          const eff = Math.pow(
            Math.max(1e-9, cand.finalScore * Math.pow(0.62, count)),
            0.75
          );
          const key = Math.pow(Math.max(1e-9, Math.random()), 1 / eff);
          if (key > bestKey) {
            bestKey = key;
            bestIdx = i;
          }
        }
      } else {
        let bestScore = -1;
        for (let i = 0; i < remaining.length; i++) {
          const cand = remaining[i];
          const count = seedCounts.get(cand.primarySeedMbid) ?? 0;
          const eff = cand.finalScore * Math.pow(0.62, count);
          if (eff > bestScore) {
            bestScore = eff;
            bestIdx = i;
          }
        }
      }

      const [picked] = remaining.splice(bestIdx, 1);
      pickedStems.add(picked.stem);
      seedCounts.set(
        picked.primarySeedMbid,
        (seedCounts.get(picked.primarySeedMbid) ?? 0) + 1
      );
      chosen.push(picked);
    }

    return chosen;
  };

  const pickedStems = new Set<string>();
  const seedCounts = new Map<string, number>();
  const unseenPool = excludeMbids
    ? scoredCandidates.filter((c) => !excludeMbids.has(c.mbid))
    : scoredCandidates;
  const topQueueScored = pickDiverseCandidates(unseenPool, 18, pickedStems, seedCounts);
  if (topQueueScored.length < 18 && excludeMbids) {
    const seenPool = scoredCandidates.filter((c) => excludeMbids.has(c.mbid));
    topQueueScored.push(
      ...pickDiverseCandidates(seenPool, 18 - topQueueScored.length, pickedStems, seedCounts)
    );
  }

  const maxQueueScore = topQueueScored[0]?.finalScore ?? 1;
  const minQueueScore = topQueueScored[topQueueScored.length - 1]?.finalScore ?? 0;
  const scaleQueueMatch = (score: number): number => {
    if (topQueueScored.length <= 1 || maxQueueScore <= minQueueScore) return 94;
    const t = (score - minQueueScore) / (maxQueueScore - minQueueScore);
    return Math.round(64 + t * 34);
  };

  // Spotlight shelves: pick up to 2 distinct user seeds (rotating on shuffle)
  const eligibleSpotlightSeeds = topUserSeeds.filter((s) => {
    const nonExcluded = (firstHopMap.get(s.mbid) ?? []).filter(
      (e) => !excludedMbids.has(e.mbid)
    );
    return nonExcluded.length >= 2;
  });

  const spotlightSeeds: InternalSeed[] = [];
  if (shuffle && eligibleSpotlightSeeds.length > 0) {
    const weighted = weightedSampleOrder(eligibleSpotlightSeeds, (s) => {
      const unseenCount = (firstHopMap.get(s.mbid) ?? []).filter(
        (e) => !excludedMbids.has(e.mbid) && !excludeMbids?.has(e.mbid)
      ).length;
      return s.weight * (unseenCount > 0 ? 1.5 : 0.4);
    });
    spotlightSeeds.push(...weighted.slice(0, 2));
  } else {
    const reqOrTunedSeed = eligibleSpotlightSeeds.find(
      (s) => s.primarySource === 'tuned' || s.primarySource === 'requested'
    );
    const plexSeed =
      eligibleSpotlightSeeds.find(
        (s) =>
          s.primarySource === 'plex' &&
          s.recentPlex &&
          s.mbid !== reqOrTunedSeed?.mbid
      ) ??
      eligibleSpotlightSeeds.find(
        (s) => s.primarySource === 'plex' && s.mbid !== reqOrTunedSeed?.mbid
      );
    if (reqOrTunedSeed) spotlightSeeds.push(reqOrTunedSeed);
    if (plexSeed) spotlightSeeds.push(plexSeed);
    for (const s of eligibleSpotlightSeeds) {
      if (spotlightSeeds.length >= 2) break;
      if (!spotlightSeeds.some((x) => x.mbid === s.mbid)) {
        spotlightSeeds.push(s);
      }
    }
  }

  const top6QueueMbids = new Set(topQueueScored.slice(0, 6).map((c) => c.mbid));

  interface PreEnrichShelf {
    id: string;
    eyebrow: string;
    title: string;
    rows: Array<{
      mbid: string;
      name: string;
      comment: string | null;
      artistType: string | null;
      matchPercent: number;
      reason: string;
      viaSeedNames: string[];
    }>;
  }

  const preShelves: PreEnrichShelf[] = [];
  for (const seed of spotlightSeeds) {
    const rawNeighbors = rowNormalize(firstHopMap.get(seed.mbid) ?? []).filter(
      ({ edge }) => !excludedMbids.has(edge.mbid)
    );
    const unseenNeighbors = excludeMbids
      ? rawNeighbors.filter(({ edge }) => !excludeMbids.has(edge.mbid))
      : rawNeighbors;
    const seenNeighbors = excludeMbids
      ? rawNeighbors.filter(({ edge }) => excludeMbids.has(edge.mbid))
      : [];
    const orderedPool = shuffle
      ? [
          ...weightedSampleOrder(unseenNeighbors.slice(0, 24), (n) => n.prob),
          ...weightedSampleOrder(seenNeighbors.slice(0, 12), (n) => n.prob),
        ]
      : [
          ...rawNeighbors.filter(({ edge }) => !top6QueueMbids.has(edge.mbid)),
          ...rawNeighbors.filter(({ edge }) => top6QueueMbids.has(edge.mbid)),
        ];

    const shelfStems = new Set<string>();
    const ordered: typeof rawNeighbors = [];
    for (const item of orderedPool) {
      const stem = artistVariantStem(item.edge.name) || item.edge.mbid;
      if (shelfStems.has(stem)) continue;
      shelfStems.add(stem);
      ordered.push(item);
      if (ordered.length >= 6) break;
    }
    if (ordered.length < 2) continue;

    const maxP = ordered[0].prob || 1;
    const minP = ordered[ordered.length - 1].prob || 0;

    let eyebrow = 'Library spotlight';
    let title = `Inspired by ${seed.name}`;
    if (seed.primarySource === 'tuned') {
      eyebrow = 'Tuned seed';
      title = `More like ${seed.name}`;
    } else if (seed.primarySource === 'requested') {
      eyebrow = 'Your request';
      title = `Because you requested ${seed.name}`;
    } else if (seed.primarySource === 'plex') {
      eyebrow = seed.recentPlex ? 'Recent Plex rotation' : 'Plex listening';
      title = seed.recentPlex
        ? `Because you recently played ${seed.name}`
        : `Because you listen to ${seed.name}`;
    }

    preShelves.push({
      id: `spotlight-${seed.mbid}`,
      eyebrow,
      title,
      rows: ordered.map(({ edge, prob }) => {
        const pct =
          ordered.length <= 1 || maxP <= minP
            ? 90
            : Math.round(68 + ((prob - minP) / (maxP - minP)) * 28);
        return {
          mbid: edge.mbid,
          name: edge.name,
          comment: edge.comment,
          artistType: edge.type,
          matchPercent: pct,
          reason: `Similar to ${seed.name}`,
          viaSeedNames: [seed.name],
        };
      }),
    });
  }

  // Library Blind Spots: missing artists linked to the most distinct library artists
  const blindSpotAgg = new Map<
    string,
    {
      edge: NeighborEdge;
      linkNames: string[];
      probSum: number;
    }
  >();
  for (const seed of blindSpotSeeds) {
    const seenForSeed = new Set<string>();
    for (const { edge, prob } of rowNormalize(firstHopMap.get(seed.mbid) ?? [])) {
      if (excludedMbids.has(edge.mbid) || seenForSeed.has(edge.mbid)) continue;
      seenForSeed.add(edge.mbid);
      const prev = blindSpotAgg.get(edge.mbid);
      if (prev) {
        prev.linkNames.push(seed.name);
        prev.probSum += prob;
      } else {
        blindSpotAgg.set(edge.mbid, {
          edge,
          linkNames: [seed.name],
          probSum: prob,
        });
      }
    }
  }

  const allBlindSpots = Array.from(blindSpotAgg.values()).sort((a, b) => {
    if (b.linkNames.length !== a.linkNames.length) {
      return b.linkNames.length - a.linkNames.length;
    }
    return b.probSum - a.probSum;
  });
  const multiLink = allBlindSpots.filter((b) => b.linkNames.length >= 2);
  const blindBasePool = multiLink.length >= 4 ? multiLink : allBlindSpots;
  const unseenBlind = excludeMbids
    ? blindBasePool.filter((b) => !excludeMbids.has(b.edge.mbid))
    : blindBasePool;
  const seenBlind = excludeMbids
    ? blindBasePool.filter((b) => excludeMbids.has(b.edge.mbid))
    : [];
  const chosenBlindSpots = shuffle
    ? [
        ...weightedSampleOrder(unseenBlind.slice(0, 30), (b) => b.probSum),
        ...weightedSampleOrder(seenBlind.slice(0, 12), (b) => b.probSum),
      ].slice(0, 6)
    : [...unseenBlind, ...seenBlind].slice(0, 6);

  // Batch-enrich unique artists with Deezer covers & IDs
  const mediaTargets = new Map<string, string>();
  for (const c of topQueueScored) {
    mediaTargets.set(c.mbid, metaByMbid.get(c.mbid)?.name ?? c.mbid);
  }
  for (const shelf of preShelves) {
    for (const item of shelf.rows) {
      if (!mediaTargets.has(item.mbid)) mediaTargets.set(item.mbid, item.name);
    }
  }
  for (const b of chosenBlindSpots) {
    if (!mediaTargets.has(b.edge.mbid)) mediaTargets.set(b.edge.mbid, b.edge.name);
  }

  const mediaMap = await resolveArtistMediaBatch(
    Array.from(mediaTargets.entries()).map(([foreignArtistId, name]) => ({
      foreignArtistId,
      name,
    }))
  );

  const queue: DiscoveryCandidate[] = topQueueScored.map((c) => {
    const meta = metaByMbid.get(c.mbid);
    const media = mediaMap.get(c.mbid);
    return {
      foreignArtistId: c.mbid,
      title: meta?.name ?? c.mbid,
      comment: meta?.comment ?? null,
      artistType: meta?.artistType ?? null,
      coverUrl: media?.coverUrl ?? null,
      deezerArtistId: media?.deezerArtistId ?? null,
      matchPercent: scaleQueueMatch(c.finalScore),
      reason: c.reason,
      hop: c.hop,
      viaSeedNames: c.viaSeedNames,
      tunedIn: tunedSet.has(c.mbid),
    };
  });

  const spotlightShelves: DiscoveryShelf[] = preShelves.map((shelf) => ({
    id: shelf.id,
    eyebrow: shelf.eyebrow,
    title: shelf.title,
    items: shelf.rows.map((r) => {
      const media = mediaMap.get(r.mbid);
      return {
        foreignArtistId: r.mbid,
        title: r.name,
        comment: r.comment,
        artistType: r.artistType,
        coverUrl: media?.coverUrl ?? null,
        deezerArtistId: media?.deezerArtistId ?? null,
        matchPercent: r.matchPercent,
        reason: r.reason,
        hop: 1,
        viaSeedNames: r.viaSeedNames,
        tunedIn: tunedSet.has(r.mbid),
      };
    }),
  }));

  const maxBlindProb = chosenBlindSpots[0]?.probSum || 1;
  const libraryBlindSpots: DiscoveryCandidate[] = chosenBlindSpots.map((b) => {
    const media = mediaMap.get(b.edge.mbid);
    const count = b.linkNames.length;
    const reason =
      count >= 2
        ? `Linked to ${count} library artists (${b.linkNames.slice(0, 2).join(', ')})`
        : `Connected to ${b.linkNames[0]}`;
    return {
      foreignArtistId: b.edge.mbid,
      title: b.edge.name,
      comment: b.edge.comment,
      artistType: b.edge.type,
      coverUrl: media?.coverUrl ?? null,
      deezerArtistId: media?.deezerArtistId ?? null,
      matchPercent: Math.min(98, Math.max(65, Math.round(70 + (b.probSum / maxBlindProb) * 26))),
      reason,
      hop: 1,
      viaSeedNames: b.linkNames.slice(0, 3),
      libraryLinkCount: count,
      tunedIn: tunedSet.has(b.edge.mbid),
    };
  });

  const activeSeedMap = new Map<string, DiscoverySeedBadge>();
  for (const s of topUserSeeds.slice(0, 8)) {
    activeSeedMap.set(s.mbid, {
      foreignArtistId: s.mbid,
      name: s.name,
      source: s.primarySource,
      recent: s.recentActivity,
    });
  }
  for (const f of tunedFeedback) {
    const mbid = f.foreignArtistId.toLowerCase();
    if (!activeSeedMap.has(mbid)) {
      activeSeedMap.set(mbid, {
        foreignArtistId: mbid,
        name: f.artistName,
        source: 'tuned',
        recent: nowMs - f.updatedAt.getTime() <= RECENT_SEED_WINDOW_MS,
      });
    }
  }

  const payload: DiscoveryPayload = {
    personalized,
    queue,
    spotlightShelves,
    libraryBlindSpots,
    activeSeeds: Array.from(activeSeedMap.values()),
    dismissedCount: dismissedFeedback.length,
    totalPoolCount: scoredCandidates.length,
  };

  globalForWalk.discoveryWalkCache.set(user.id, {
    expiresAt: Date.now() + WALK_CACHE_TTL_MS,
    value: payload,
  });

  return payload;
}
