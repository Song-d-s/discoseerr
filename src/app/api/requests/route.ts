import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import { lidarrClient } from '@/lib/lidarr/client';
import { serializeRequest } from '@/lib/requests/engine';
import { computeRequestsProgress } from '@/lib/requests/progress';
import { getUserQuota } from '@/lib/requests/quota';
import { safeErrorMessage } from '@/lib/security';
import { getSettings } from '@/lib/settings';

const VALID_STATUSES = new Set([
  'PENDING',
  'APPROVED',
  'COMPLETED',
  'FAILED',
  'DECLINED',
]);

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser();
    const sp = request.nextUrl.searchParams;
    const filterParam = sp.get('filter')?.toUpperCase() || '';
    const scope = sp.get('scope') || (user.role === 'ADMIN' ? 'all' : 'mine');

    const baseWhere =
      user.role === 'ADMIN' && scope !== 'mine' ? {} : { userId: user.id };

    const where =
      filterParam && VALID_STATUSES.has(filterParam)
        ? { ...baseWhere, status: filterParam }
        : baseWhere;

    const [settings, rows, groupedCounts, quota] = await Promise.all([
      getSettings(),
      prisma.request.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { user: true, artist: true, album: true },
      }),
      prisma.request.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { status: true },
      }),
      getUserQuota(user.id, user.role),
    ]);

    const counts: Record<string, number> = {
      ALL: 0,
      PENDING: 0,
      APPROVED: 0,
      COMPLETED: 0,
      FAILED: 0,
      DECLINED: 0,
    };
    for (const row of groupedCounts) {
      counts[row.status] = row._count.status;
      counts.ALL += row._count.status;
    }

    const [progressMap, libraryArtists] = await Promise.all([
      computeRequestsProgress(rows),
      settings.lidarrApiKey
        ? lidarrClient.getLibraryArtists().catch(() => [])
        : Promise.resolve([]),
    ]);
    const libArtistByForeignId = new Map(
      libraryArtists.map((a) => [a.foreignArtistId, a])
    );

    const viewerRole = user.role === 'ADMIN' ? 'ADMIN' : 'USER';
    const requests = rows.map((r) => {
      const serialized = serializeRequest(r, viewerRole);
      const libArtist = libArtistByForeignId.get(r.artist.foreignArtistId);
      if (
        r.type === 'ARTIST' &&
        libArtist?.images?.some((i) => i.url?.includes('lastWrite=')) &&
        !r.artist.images?.includes('lastWrite=')
      ) {
        serialized.artist.images = JSON.stringify(libArtist.images);
      }
      return {
        ...serialized,
        progress: progressMap.get(r.id) ?? null,
      };
    });

    return NextResponse.json({
      requests,
      counts,
      quota,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return NextResponse.json(
      { error: safeErrorMessage(err, 'Failed to list requests') },
      { status: 500 }
    );
  }
}
