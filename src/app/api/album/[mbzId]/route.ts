import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import { computeAlbumAvailability, pickLatestRequest } from '@/lib/lidarr/availability';
import {
  extractCoverUrl,
  LidarrApiError,
  LidarrNotConfiguredError,
  lidarrClient,
} from '@/lib/lidarr/client';
import { isValidMbid } from '@/lib/lidarr/mbid';
import { fetchSkyHookAlbumTracks } from '@/lib/lidarr/skyhook';
import type { AlbumMediumItem, AlbumTrackItem } from '@/lib/lidarr/types';
import { formatRequestErrorForRole, noStoreJson, safeErrorMessage } from '@/lib/security';

function parseLeadingInt(val?: string | null): number | null {
  if (!val) return null;
  const match = val.match(/\d+/);
  if (!match) return null;
  const parsed = Number.parseInt(match[0], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function GET(
  _request: NextRequest,
  context: RouteContext<'/api/album/[mbzId]'>
) {
  try {
    const user = await requireUser();
    const { mbzId: rawMbzId } = await context.params;
    if (!rawMbzId || !isValidMbid(rawMbzId)) {
      return noStoreJson({ error: 'Invalid album MBID' }, { status: 400 });
    }
    const mbzId = rawMbzId.trim().toLowerCase();

    const detail = await lidarrClient.getAlbumDetailByMbzId(mbzId);
    if (!detail) {
      return noStoreJson({ error: 'Album not found' }, { status: 404 });
    }

    const [queue, dbAlbum] = await Promise.all([
      lidarrClient.getQueue().catch(() => ({ records: [] })),
      prisma.album.findUnique({
        where: { foreignAlbumId: detail.album.foreignAlbumId },
        include: {
          artist: true,
          requests: {
            orderBy: { createdAt: 'desc' },
            include: {
              user: { select: { id: true, plexUsername: true } },
            },
          },
        },
      }),
    ]);

    const latestReq = pickLatestRequest(dbAlbum?.requests ?? []);
    const effectiveAlbum = {
      id: detail.album.id ?? dbAlbum?.lidarrAlbumId ?? undefined,
      monitored: detail.album.monitored || Boolean(dbAlbum?.monitored),
      statistics: detail.album.statistics,
    };
    const availability = computeAlbumAvailability(effectiveAlbum, queue.records, latestReq);

    const queueItem =
      effectiveAlbum.id && effectiveAlbum.id > 0
        ? queue.records.find((q) => q.albumId === effectiveAlbum.id) ?? null
        : null;

    let tracks: AlbumTrackItem[] = [];
    let media: AlbumMediumItem[] = [];
    let tracksSource: 'library' | 'catalog' | 'none' = 'none';

    const lidarrTracks =
      effectiveAlbum.id && effectiveAlbum.id > 0
        ? await lidarrClient.getAlbumTracks(effectiveAlbum.id).catch(() => [])
        : [];

    if (lidarrTracks.length > 0) {
      tracksSource = 'library';
      tracks = lidarrTracks
        .map((t, idx) => ({ t, idx }))
        .sort((a, b) => {
          const medDiff = (a.t.mediumNumber ?? 1) - (b.t.mediumNumber ?? 1);
          if (medDiff !== 0) return medDiff;
          const posA =
            a.t.absoluteTrackNumber ?? parseLeadingInt(a.t.trackNumber) ?? a.idx;
          const posB =
            b.t.absoluteTrackNumber ?? parseLeadingInt(b.t.trackNumber) ?? b.idx;
          return posA - posB;
        })
        .map(({ t, idx }): AlbumTrackItem => {
          const mediumNumber =
            typeof t.mediumNumber === 'number' && t.mediumNumber > 0 ? t.mediumNumber : 1;
          const position =
            typeof t.absoluteTrackNumber === 'number' && t.absoluteTrackNumber > 0
              ? t.absoluteTrackNumber
              : parseLeadingInt(t.trackNumber) ?? idx + 1;
          const trackNumber = t.trackNumber?.trim() || String(position);
          return {
            id: t.foreignTrackId || String(t.id ?? `${mediumNumber}-${position}-${idx}`),
            position,
            trackNumber,
            mediumNumber,
            title: (t.title || 'Untitled').trim(),
            durationMs: typeof t.duration === 'number' && t.duration > 0 ? t.duration : null,
            explicit: Boolean(t.explicit),
            hasFile: Boolean(t.hasFile),
          };
        });

      const rawMedia =
        detail.album.media && detail.album.media.length > 0
          ? detail.album.media
          : detail.album.releases?.find((r) => r.monitored && r.media && r.media.length > 0)
              ?.media ?? [];
      media = [...rawMedia]
        .sort((a, b) => (a.mediumNumber ?? 1) - (b.mediumNumber ?? 1))
        .map((m, idx) => ({
          mediumNumber:
            typeof m.mediumNumber === 'number' && m.mediumNumber > 0
              ? m.mediumNumber
              : idx + 1,
          name: m.mediumName?.trim() || null,
          format: m.mediumFormat?.trim() || null,
        }));
    } else {
      const releases = detail.album.releases ?? [];
      const monitoredIds = releases
        .filter((r) => r.monitored && r.foreignReleaseId)
        .map((r) => r.foreignReleaseId.toLowerCase());
      const preferredReleaseIds =
        monitoredIds.length > 0
          ? monitoredIds
          : releases[0]?.foreignReleaseId
            ? [releases[0].foreignReleaseId.toLowerCase()]
            : [];

      const sky = await fetchSkyHookAlbumTracks(
        detail.album.foreignAlbumId,
        preferredReleaseIds
      );
      if (sky.tracks.length > 0) {
        tracksSource = 'catalog';
        tracks = sky.tracks;
        media = sky.media;
      }
    }

    const trackDurations = tracks
      .map((t) => t.durationMs)
      .filter((d): d is number => typeof d === 'number' && d > 0);
    const totalDurationMs =
      trackDurations.length > 0
        ? trackDurations.reduce((acc, d) => acc + d, 0)
        : detail.album.duration && detail.album.duration > 0
          ? detail.album.duration
          : null;

    return noStoreJson({
      album: {
        foreignAlbumId: detail.album.foreignAlbumId,
        lidarrAlbumId: effectiveAlbum.id ?? null,
        inLibrary: detail.inLibrary,
        title: detail.album.title,
        overview: detail.album.overview ?? null,
        disambiguation: detail.album.disambiguation ?? null,
        releaseDate: detail.album.releaseDate ?? null,
        albumType: detail.album.albumType ?? 'Album',
        secondaryTypes: detail.album.secondaryTypes ?? [],
        coverUrl: extractCoverUrl(detail.album.images, ['cover', 'poster']),
        monitored: effectiveAlbum.monitored,
        trackCount:
          detail.album.statistics?.trackCount ??
          dbAlbum?.trackCount ??
          (tracks.length > 0 ? tracks.length : null),
        trackFileCount: detail.album.statistics?.trackFileCount ?? dbAlbum?.trackFileCount ?? 0,
        sizeOnDisk: detail.album.statistics?.sizeOnDisk ?? 0,
        totalDurationMs,
        availability,
        queue: queueItem
          ? {
              status: queueItem.status ?? null,
              trackedDownloadState: queueItem.trackedDownloadState ?? null,
              timeleft: queueItem.timeleft ?? null,
              size: queueItem.size ?? null,
              sizeleft: queueItem.sizeleft ?? null,
            }
          : null,
        request: latestReq
          ? {
              id: latestReq.id,
              status: latestReq.status,
              error: formatRequestErrorForRole(latestReq.error, user.role),
              requestedBy: latestReq.user?.plexUsername ?? null,
              createdAt: latestReq.createdAt,
            }
          : null,
      },
      artist: detail.artist
        ? {
            foreignArtistId: detail.artist.foreignArtistId,
            lidarrArtistId: detail.artist.id ?? null,
            title: detail.artist.artistName,
            coverUrl: extractCoverUrl(detail.artist.images, ['poster', 'fanart', 'cover']),
          }
        : dbAlbum?.artist
          ? {
              foreignArtistId: dbAlbum.artist.foreignArtistId,
              lidarrArtistId: dbAlbum.artist.lidarrArtistId,
              title: dbAlbum.artist.title,
              coverUrl: null,
            }
          : null,
      tracks,
      media,
      tracksSource,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof LidarrNotConfiguredError) {
      return noStoreJson(
        { error: err.message, lidarrConfigured: false },
        { status: 503 }
      );
    }
    if (err instanceof LidarrApiError) {
      return noStoreJson(
        { error: safeErrorMessage(err, 'Failed to load album') },
        { status: err.status }
      );
    }
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to load album') },
      { status: 502 }
    );
  }
}
