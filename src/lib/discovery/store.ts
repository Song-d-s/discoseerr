import { Prisma } from '@prisma/client';
import { ensureDbInitialized, prisma } from '@/lib/db';

export interface DiscoveryFeedbackRecord {
  id: number;
  userId: number;
  foreignArtistId: string;
  artistName: string;
  action: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ArtistSimilarityCacheRecord {
  sourceMbid: string;
  sourceName: string;
  neighborsJson: string;
  fetchedAt: Date;
}

export interface ArtistMediaCacheRecord {
  foreignArtistId: string;
  artistName: string;
  deezerArtistId: number | null;
  coverUrl: string | null;
  fetchedAt: Date;
}

function hasDiscoveryModels(): boolean {
  const client = prisma as unknown as Record<string, unknown>;
  return (
    typeof client.discoveryFeedback !== 'undefined' &&
    typeof client.artistSimilarityCache !== 'undefined' &&
    typeof client.artistMediaCache !== 'undefined'
  );
}

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

interface RawFeedbackRow {
  id: number | bigint;
  userId: number | bigint;
  foreignArtistId: string;
  artistName: string;
  action: string;
  createdAt: Date | string | number;
  updatedAt: Date | string | number;
}

interface RawSimilarityRow {
  sourceMbid: string;
  sourceName: string;
  neighborsJson: string;
  fetchedAt: Date | string | number;
}

interface RawMediaRow {
  foreignArtistId: string;
  artistName: string;
  deezerArtistId: number | bigint | null;
  coverUrl: string | null;
  fetchedAt: Date | string | number;
}

function mapRawFeedback(r: RawFeedbackRow): DiscoveryFeedbackRecord {
  return {
    id: Number(r.id),
    userId: Number(r.userId),
    foreignArtistId: r.foreignArtistId,
    artistName: r.artistName,
    action: r.action,
    createdAt: toDate(r.createdAt),
    updatedAt: toDate(r.updatedAt),
  };
}

export async function listUserDiscoveryFeedback(
  userId: number
): Promise<DiscoveryFeedbackRecord[]> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    return prisma.discoveryFeedback.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  const rows = await prisma.$queryRaw<RawFeedbackRow[]>`
    SELECT "id", "userId", "foreignArtistId", "artistName", "action", "createdAt", "updatedAt"
    FROM "DiscoveryFeedback"
    WHERE "userId" = ${userId}
    ORDER BY "updatedAt" DESC
  `;
  return rows.map(mapRawFeedback);
}

export async function upsertDiscoveryFeedback(input: {
  userId: number;
  foreignArtistId: string;
  artistName: string;
  action: 'TUNE_IN' | 'DISMISS';
}): Promise<DiscoveryFeedbackRecord> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    return prisma.discoveryFeedback.upsert({
      where: {
        userId_foreignArtistId: {
          userId: input.userId,
          foreignArtistId: input.foreignArtistId,
        },
      },
      update: {
        artistName: input.artistName,
        action: input.action,
      },
      create: {
        userId: input.userId,
        foreignArtistId: input.foreignArtistId,
        artistName: input.artistName,
        action: input.action,
      },
    });
  }

  const nowIso = new Date().toISOString();
  await prisma.$executeRaw`
    INSERT INTO "DiscoveryFeedback" ("userId", "foreignArtistId", "artistName", "action", "createdAt", "updatedAt")
    VALUES (${input.userId}, ${input.foreignArtistId}, ${input.artistName}, ${input.action}, ${nowIso}, ${nowIso})
    ON CONFLICT("userId", "foreignArtistId") DO UPDATE SET
      "artistName" = excluded."artistName",
      "action" = excluded."action",
      "updatedAt" = excluded."updatedAt"
  `;

  const rows = await prisma.$queryRaw<RawFeedbackRow[]>`
    SELECT "id", "userId", "foreignArtistId", "artistName", "action", "createdAt", "updatedAt"
    FROM "DiscoveryFeedback"
    WHERE "userId" = ${input.userId} AND "foreignArtistId" = ${input.foreignArtistId}
    LIMIT 1
  `;
  if (!rows[0]) {
    throw new Error('Failed to load upserted discovery feedback');
  }
  return mapRawFeedback(rows[0]);
}

export async function deleteDiscoveryFeedback(
  userId: number,
  foreignArtistId: string
): Promise<void> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    await prisma.discoveryFeedback.deleteMany({
      where: { userId, foreignArtistId },
    });
    return;
  }

  await prisma.$executeRaw`
    DELETE FROM "DiscoveryFeedback"
    WHERE "userId" = ${userId} AND "foreignArtistId" = ${foreignArtistId}
  `;
}

export async function resetDismissedDiscoveryFeedback(userId: number): Promise<void> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    await prisma.discoveryFeedback.deleteMany({
      where: { userId, action: 'DISMISS' },
    });
    return;
  }

  await prisma.$executeRaw`
    DELETE FROM "DiscoveryFeedback"
    WHERE "userId" = ${userId} AND "action" = 'DISMISS'
  `;
}

export async function findSimilarityCacheBatch(
  sourceMbids: string[]
): Promise<ArtistSimilarityCacheRecord[]> {
  if (sourceMbids.length === 0) return [];
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    return prisma.artistSimilarityCache.findMany({
      where: { sourceMbid: { in: sourceMbids } },
    });
  }

  const rows = await prisma.$queryRaw<RawSimilarityRow[]>`
    SELECT "sourceMbid", "sourceName", "neighborsJson", "fetchedAt"
    FROM "ArtistSimilarityCache"
    WHERE "sourceMbid" IN (${Prisma.join(sourceMbids)})
  `;
  return rows.map((r) => ({
    sourceMbid: r.sourceMbid,
    sourceName: r.sourceName,
    neighborsJson: r.neighborsJson,
    fetchedAt: toDate(r.fetchedAt),
  }));
}

export async function upsertSimilarityCacheRow(input: {
  sourceMbid: string;
  sourceName: string;
  neighborsJson: string;
  fetchedAt: Date;
}): Promise<void> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    await prisma.artistSimilarityCache.upsert({
      where: { sourceMbid: input.sourceMbid },
      update: {
        sourceName: input.sourceName,
        neighborsJson: input.neighborsJson,
        fetchedAt: input.fetchedAt,
      },
      create: {
        sourceMbid: input.sourceMbid,
        sourceName: input.sourceName,
        neighborsJson: input.neighborsJson,
        fetchedAt: input.fetchedAt,
      },
    });
    return;
  }

  const fetchedIso = input.fetchedAt.toISOString();
  await prisma.$executeRaw`
    INSERT INTO "ArtistSimilarityCache" ("sourceMbid", "sourceName", "neighborsJson", "fetchedAt")
    VALUES (${input.sourceMbid}, ${input.sourceName}, ${input.neighborsJson}, ${fetchedIso})
    ON CONFLICT("sourceMbid") DO UPDATE SET
      "sourceName" = excluded."sourceName",
      "neighborsJson" = excluded."neighborsJson",
      "fetchedAt" = excluded."fetchedAt"
  `;
}

export async function findArtistMediaCacheBatch(
  foreignArtistIds: string[]
): Promise<ArtistMediaCacheRecord[]> {
  if (foreignArtistIds.length === 0) return [];
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    return prisma.artistMediaCache.findMany({
      where: { foreignArtistId: { in: foreignArtistIds } },
    });
  }

  const rows = await prisma.$queryRaw<RawMediaRow[]>`
    SELECT "foreignArtistId", "artistName", "deezerArtistId", "coverUrl", "fetchedAt"
    FROM "ArtistMediaCache"
    WHERE "foreignArtistId" IN (${Prisma.join(foreignArtistIds)})
  `;
  return rows.map((r) => ({
    foreignArtistId: r.foreignArtistId,
    artistName: r.artistName,
    deezerArtistId: r.deezerArtistId != null ? Number(r.deezerArtistId) : null,
    coverUrl: r.coverUrl,
    fetchedAt: toDate(r.fetchedAt),
  }));
}

export async function findArtistMediaCacheOne(
  foreignArtistId: string
): Promise<ArtistMediaCacheRecord | null> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    return prisma.artistMediaCache.findUnique({
      where: { foreignArtistId },
    });
  }

  const rows = await prisma.$queryRaw<RawMediaRow[]>`
    SELECT "foreignArtistId", "artistName", "deezerArtistId", "coverUrl", "fetchedAt"
    FROM "ArtistMediaCache"
    WHERE "foreignArtistId" = ${foreignArtistId}
    LIMIT 1
  `;
  const r = rows[0];
  if (!r) return null;
  return {
    foreignArtistId: r.foreignArtistId,
    artistName: r.artistName,
    deezerArtistId: r.deezerArtistId != null ? Number(r.deezerArtistId) : null,
    coverUrl: r.coverUrl,
    fetchedAt: toDate(r.fetchedAt),
  };
}

export async function upsertArtistMediaCacheRow(input: {
  foreignArtistId: string;
  artistName: string;
  deezerArtistId: number | null;
  coverUrl: string | null;
  fetchedAt: Date;
}): Promise<void> {
  await ensureDbInitialized();
  if (hasDiscoveryModels()) {
    await prisma.artistMediaCache.upsert({
      where: { foreignArtistId: input.foreignArtistId },
      update: {
        artistName: input.artistName,
        deezerArtistId: input.deezerArtistId,
        coverUrl: input.coverUrl,
        fetchedAt: input.fetchedAt,
      },
      create: {
        foreignArtistId: input.foreignArtistId,
        artistName: input.artistName,
        deezerArtistId: input.deezerArtistId,
        coverUrl: input.coverUrl,
        fetchedAt: input.fetchedAt,
      },
    });
    return;
  }

  const fetchedIso = input.fetchedAt.toISOString();
  await prisma.$executeRaw`
    INSERT INTO "ArtistMediaCache" ("foreignArtistId", "artistName", "deezerArtistId", "coverUrl", "fetchedAt")
    VALUES (${input.foreignArtistId}, ${input.artistName}, ${input.deezerArtistId}, ${input.coverUrl}, ${fetchedIso})
    ON CONFLICT("foreignArtistId") DO UPDATE SET
      "artistName" = excluded."artistName",
      "deezerArtistId" = excluded."deezerArtistId",
      "coverUrl" = excluded."coverUrl",
      "fetchedAt" = excluded."fetchedAt"
  `;
}
