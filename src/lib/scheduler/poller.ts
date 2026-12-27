import { ensureDbInitialized, prisma } from '@/lib/db';
import { isActiveQueueRecord } from '@/lib/lidarr/availability';
import { invalidateLidarrLibraryCache, lidarrClient } from '@/lib/lidarr/client';
import { getSettings } from '@/lib/settings';

export interface PollResult {
  checked: number;
  completed: number;
  errors: number;
}

const globalForPoller = globalThis as unknown as {
  isPolling?: boolean;
};

export async function pollApprovedRequests(): Promise<PollResult> {
  if (globalForPoller.isPolling) {
    return { checked: 0, completed: 0, errors: 0 };
  }

  globalForPoller.isPolling = true;
  try {
    await ensureDbInitialized();

    const approved = await prisma.request.findMany({
      where: { status: 'APPROVED' },
      include: { artist: true, album: true },
    });

    if (approved.length === 0) {
      return { checked: 0, completed: 0, errors: 0 };
    }

    const settings = await getSettings();
    if (!settings.lidarrApiKey) {
      return { checked: 0, completed: 0, errors: 0 };
    }

    invalidateLidarrLibraryCache();
    const [queue, libraryArtists] = await Promise.all([
      lidarrClient.getQueue(1, 200),
      lidarrClient.getLibraryArtists(),
    ]);

    const activeQueue = queue.records.filter(isActiveQueueRecord);
    const queueAlbumIds = new Set(
      activeQueue
        .map((r) => r.albumId)
        .filter((id): id is number => typeof id === 'number' && id > 0)
    );
    const queueArtistIds = new Set(
      activeQueue
        .map((r) => r.artistId)
        .filter((id): id is number => typeof id === 'number' && id > 0)
    );

    const libArtistByForeignId = new Map(
      libraryArtists.map((a) => [a.foreignArtistId, a])
    );

    const byArtist = new Map<string, typeof approved>();
    for (const req of approved) {
      const key = req.artist.foreignArtistId;
      const list = byArtist.get(key) ?? [];
      list.push(req);
      byArtist.set(key, list);
    }

    let completed = 0;
    let errors = 0;

    for (const [foreignArtistId, reqs] of byArtist.entries()) {
      try {
        const dbArtist = reqs[0].artist;
        const libArtist = libArtistByForeignId.get(foreignArtistId);
        const lidarrArtistId = dbArtist.lidarrArtistId ?? libArtist?.id;

        if (!lidarrArtistId) {
          errors++;
          continue;
        }

        if (
          libArtist?.images?.some((i) => i.url?.includes('lastWrite=')) &&
          !dbArtist.images?.includes('lastWrite=')
        ) {
          await prisma.artist.update({
            where: { id: dbArtist.id },
            data: { images: JSON.stringify(libArtist.images) },
          });
        }

        const albums = await lidarrClient.getArtistAlbums(lidarrArtistId);
        const albumByForeignId = new Map(albums.map((a) => [a.foreignAlbumId, a]));

        const existingDbAlbums = await prisma.album.findMany({
          where: { artistId: dbArtist.id },
        });
        for (const dbAlb of existingDbAlbums) {
          const alb = albumByForeignId.get(dbAlb.foreignAlbumId);
          if (!alb) continue;

          const nextLidarrId = alb.id ?? dbAlb.lidarrAlbumId;
          const nextTrackCount = alb.statistics?.trackCount ?? dbAlb.trackCount;
          const nextTrackFileCount = alb.statistics?.trackFileCount ?? dbAlb.trackFileCount;
          const nextMonitored = Boolean(alb.monitored);
          const hasLocalImage = Boolean(
            alb.images?.some((i) => i.url?.includes('lastWrite=')) &&
              !dbAlb.images?.includes('lastWrite=')
          );

          if (
            nextLidarrId !== dbAlb.lidarrAlbumId ||
            nextTrackCount !== dbAlb.trackCount ||
            nextTrackFileCount !== dbAlb.trackFileCount ||
            nextMonitored !== dbAlb.monitored ||
            hasLocalImage
          ) {
            await prisma.album.update({
              where: { id: dbAlb.id },
              data: {
                lidarrAlbumId: nextLidarrId,
                trackCount: nextTrackCount,
                trackFileCount: nextTrackFileCount,
                monitored: nextMonitored,
                ...(hasLocalImage ? { images: JSON.stringify(alb.images) } : {}),
              },
            });
          }
        }

        for (const req of reqs) {
          if (req.type === 'ALBUM' && req.album) {
            const lidarrAlb = albumByForeignId.get(req.album.foreignAlbumId);
            if (!lidarrAlb?.id) continue;

            const inQueue = queueAlbumIds.has(lidarrAlb.id);
            const tc = lidarrAlb.statistics?.trackCount ?? 0;
            const tfc = lidarrAlb.statistics?.trackFileCount ?? 0;

            if (!inQueue && tc > 0 && tfc >= tc) {
              await prisma.$transaction([
                prisma.request.update({
                  where: { id: req.id },
                  data: { status: 'COMPLETED', error: null },
                }),
                prisma.artist.update({
                  where: { id: req.artistId },
                  data: { status: 'IN_LIBRARY', lidarrArtistId },
                }),
                prisma.notification.create({
                  data: {
                    userId: req.userId,
                    type: 'COMPLETED',
                    message: `"${req.album.title}" by ${req.artist.title} is now available!`,
                  },
                }),
              ]);
              completed++;
            }
          } else if (req.type === 'ARTIST') {
            const artistInQueue =
              queueArtistIds.has(lidarrArtistId) ||
              albums.some((a) => Boolean(a.id && queueAlbumIds.has(a.id)));

            const monitoredAlbums = albums.filter((a) => a.monitored);
            const hasDownloadedFiles = monitoredAlbums.some(
              (a) => (a.statistics?.trackFileCount ?? 0) > 0
            );
            const allMonitoredComplete =
              monitoredAlbums.length > 0 &&
              monitoredAlbums.every((a) => {
                const tc = a.statistics?.trackCount ?? 0;
                const tfc = a.statistics?.trackFileCount ?? 0;
                return tc === 0 || tfc >= tc;
              });

            if (!artistInQueue && hasDownloadedFiles && allMonitoredComplete) {
              await prisma.$transaction([
                prisma.request.update({
                  where: { id: req.id },
                  data: { status: 'COMPLETED', error: null },
                }),
                prisma.artist.update({
                  where: { id: req.artistId },
                  data: { status: 'IN_LIBRARY', lidarrArtistId },
                }),
                prisma.notification.create({
                  data: {
                    userId: req.userId,
                    type: 'COMPLETED',
                    message: `${req.artist.title} is now available in your library!`,
                  },
                }),
              ]);
              completed++;
            }
          }
        }
      } catch {
        errors++;
      }
    }

    return { checked: approved.length, completed, errors };
  } finally {
    globalForPoller.isPolling = false;
  }
}
