import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import {
  computeAlbumAvailability,
  computeArtistAvailability,
  pickLatestRequest,
} from '@/lib/lidarr/availability';
import {
  extractCoverUrl,
  LidarrApiError,
  LidarrNotConfiguredError,
  lidarrClient,
} from '@/lib/lidarr/client';
import { formatRequestErrorForRole, safeErrorMessage } from '@/lib/security';

export async function GET(
  _request: NextRequest,
  context: RouteContext<'/api/artist/[mbzId]'>
) {
  try {
    const user = await requireUser();
    const { mbzId } = await context.params;
    if (!mbzId) {
      return NextResponse.json({ error: 'Artist MBID is required' }, { status: 400 });
    }

    const detail = await lidarrClient.getArtistDetailByMbzId(mbzId);
    if (!detail) {
      return NextResponse.json({ error: 'Artist not found' }, { status: 404 });
    }

    const queue = await lidarrClient.getQueue().catch(() => ({ records: [] }));
    const dbArtist = await prisma.artist.findUnique({
      where: { foreignArtistId: mbzId },
      include: {
        requests: {
          orderBy: { createdAt: 'desc' },
          include: {
            user: { select: { id: true, plexUsername: true } },
            album: { select: { foreignAlbumId: true } },
          },
        },
        albums: true,
      },
    });

    const artistRequests = (dbArtist?.requests ?? []).filter((r) => r.type === 'ARTIST');
    const latestArtistReq = pickLatestRequest(artistRequests);
    const artistAvailability = computeArtistAvailability(
      detail.artist,
      queue.records,
      latestArtistReq
    );

    const dbAlbumMap = new Map(
      (dbArtist?.albums ?? []).map((a) => [a.foreignAlbumId, a])
    );

    const albums = [...detail.albums]
      .sort((a, b) => {
        const da = a.releaseDate ? Date.parse(a.releaseDate) : 0;
        const db = b.releaseDate ? Date.parse(b.releaseDate) : 0;
        return db - da;
      })
      .map((alb) => {
        const dbAlb = dbAlbumMap.get(alb.foreignAlbumId);
        const albReqs = (dbArtist?.requests ?? []).filter(
          (r) => r.type === 'ALBUM' && r.album?.foreignAlbumId === alb.foreignAlbumId
        );
        const latestAlbReq = pickLatestRequest(albReqs);
        const effectiveAlbum = {
          id: alb.id ?? dbAlb?.lidarrAlbumId ?? undefined,
          monitored: alb.monitored || Boolean(dbAlb?.monitored),
          statistics: alb.statistics,
        };
        const availability = computeAlbumAvailability(
          effectiveAlbum,
          queue.records,
          latestAlbReq
        );

        return {
          foreignAlbumId: alb.foreignAlbumId,
          lidarrAlbumId: effectiveAlbum.id ?? null,
          title: alb.title,
          albumType: alb.albumType ?? 'Album',
          secondaryTypes: alb.secondaryTypes ?? [],
          releaseDate: alb.releaseDate ?? null,
          coverUrl: extractCoverUrl(alb.images, ['cover', 'poster']),
          monitored: effectiveAlbum.monitored,
          trackCount: alb.statistics?.trackCount ?? dbAlb?.trackCount ?? null,
          trackFileCount: alb.statistics?.trackFileCount ?? dbAlb?.trackFileCount ?? 0,
          availability,
          request: latestAlbReq
            ? {
                id: latestAlbReq.id,
                status: latestAlbReq.status,
                error: formatRequestErrorForRole(latestAlbReq.error, user.role),
                requestedBy: latestAlbReq.user?.plexUsername ?? null,
                createdAt: latestAlbReq.createdAt,
              }
            : null,
        };
      });

    return NextResponse.json({
      artist: {
        foreignArtistId: detail.artist.foreignArtistId,
        lidarrArtistId: detail.artist.id ?? null,
        inLibrary: detail.inLibrary,
        title: detail.artist.artistName,
        overview: detail.artist.overview ?? null,
        disambiguation: detail.artist.disambiguation ?? null,
        artistType: detail.artist.artistType ?? null,
        genres: detail.artist.genres ?? [],
        coverUrl: extractCoverUrl(detail.artist.images, ['poster', 'fanart', 'cover']),
        backdropUrl: extractCoverUrl(detail.artist.images, ['fanart', 'banner', 'poster']),
        monitored: Boolean(detail.artist.monitored),
        statistics: detail.artist.statistics ?? null,
        availability: artistAvailability,
        request: latestArtistReq
          ? {
              id: latestArtistReq.id,
              status: latestArtistReq.status,
              error: formatRequestErrorForRole(latestArtistReq.error, user.role),
              requestedBy: latestArtistReq.user?.plexUsername ?? null,
              createdAt: latestArtistReq.createdAt,
            }
          : null,
      },
      albums,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof LidarrNotConfiguredError) {
      return NextResponse.json(
        { error: err.message, lidarrConfigured: false },
        { status: 503 }
      );
    }
    if (err instanceof LidarrApiError) {
      return NextResponse.json(
        { error: safeErrorMessage(err, 'Failed to load artist') },
        { status: err.status }
      );
    }
    return NextResponse.json(
      { error: safeErrorMessage(err, 'Failed to load artist') },
      { status: 502 }
    );
  }
}
