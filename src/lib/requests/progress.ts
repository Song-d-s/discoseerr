import { isActiveQueueRecord } from '@/lib/lidarr/availability';
import { lidarrClient } from '@/lib/lidarr/client';
import type { LidarrAlbumResource, LidarrArtistResource } from '@/lib/lidarr/types';
import type { HydratedRequest } from '@/lib/requests/engine';

export interface RequestProgress {
  trackCount: number;
  trackFileCount: number;
  percent: number;
  albumCount: number | null;
  downloading: number;
  queuedBytesLeft: number | null;
}

/**
 * Computes live download progress for all in-flight (APPROVED) requests in a
 * single batch using cached Lidarr library artists, queue state, and per-artist
 * albums for ALBUM requests (eliminating N+1 Lidarr calls and stale DB counts).
 */
export async function computeRequestsProgress(
  rows: HydratedRequest[]
): Promise<Map<number, RequestProgress | null>> {
  const result = new Map<number, RequestProgress | null>();
  for (const r of rows) {
    result.set(r.id, null);
  }

  const approved = rows.filter((r) => r.status === 'APPROVED');
  if (approved.length === 0) {
    return result;
  }

  try {
    const [queueRes, libraryArtists] = await Promise.all([
      lidarrClient.getQueue(1, 200).catch(() => null),
      lidarrClient.getLibraryArtists().catch(() => null),
    ]);

    if (!queueRes && !libraryArtists) {
      return result;
    }

    const artistById = new Map<number, LidarrArtistResource>();
    const artistByForeignId = new Map<string, LidarrArtistResource>();
    for (const a of libraryArtists ?? []) {
      if (a.id && a.id > 0) artistById.set(a.id, a);
      if (a.foreignArtistId) artistByForeignId.set(a.foreignArtistId, a);
    }

    const albumArtistIds = new Set<number>();
    for (const r of approved) {
      if (r.type !== 'ALBUM') continue;
      const aid =
        r.artist.lidarrArtistId ?? artistByForeignId.get(r.artist.foreignArtistId)?.id;
      if (aid && aid > 0) albumArtistIds.add(aid);
    }

    const albumsByArtistId = new Map<number, LidarrAlbumResource[]>();
    if (albumArtistIds.size > 0) {
      await Promise.all(
        Array.from(albumArtistIds).map(async (aid) => {
          const list = await lidarrClient.getArtistAlbums(aid).catch(() => []);
          albumsByArtistId.set(aid, list);
        })
      );
    }

    const activeQueue = (queueRes?.records ?? []).filter(isActiveQueueRecord);

    for (const r of approved) {
      const cachedArtist =
        (r.artist.lidarrArtistId ? artistById.get(r.artist.lidarrArtistId) : undefined) ??
        artistByForeignId.get(r.artist.foreignArtistId);
      const artistId = r.artist.lidarrArtistId ?? cachedArtist?.id;
      if (!artistId || artistId <= 0) continue;

      if (r.type === 'ALBUM' && r.album) {
        const artistAlbums = albumsByArtistId.get(artistId) ?? [];
        const liveAlb = artistAlbums.find(
          (a) =>
            a.foreignAlbumId === r.album!.foreignAlbumId ||
            (r.album!.lidarrAlbumId != null && a.id === r.album!.lidarrAlbumId)
        );

        const resolvedAlbumId = liveAlb?.id ?? r.album.lidarrAlbumId ?? null;
        const trackCount = liveAlb?.statistics?.trackCount ?? r.album.trackCount ?? 0;
        const trackFileCount =
          liveAlb?.statistics?.trackFileCount ?? r.album.trackFileCount ?? 0;

        const mine = activeQueue.filter(
          (q) =>
            (resolvedAlbumId != null && q.albumId === resolvedAlbumId) ||
            q.album?.foreignAlbumId === r.album!.foreignAlbumId
        );
        const sizeleft = mine.reduce((sum, q) => sum + (q.sizeleft ?? 0), 0);
        const percent =
          trackCount > 0
            ? Math.min(100, Math.round((trackFileCount / trackCount) * 100))
            : 0;

        result.set(r.id, {
          trackCount,
          trackFileCount,
          percent,
          albumCount: null,
          downloading: mine.length,
          queuedBytesLeft: sizeleft > 0 ? sizeleft : null,
        });
      } else {
        const artistObj =
          cachedArtist ?? (await lidarrClient.getArtistById(artistId).catch(() => null));
        const trackCount = artistObj?.statistics?.trackCount ?? 0;
        const trackFileCount = artistObj?.statistics?.trackFileCount ?? 0;
        const albumCount = artistObj?.statistics?.albumCount ?? null;

        const mine = activeQueue.filter((q) => q.artistId === artistId);
        const sizeleft = mine.reduce((sum, q) => sum + (q.sizeleft ?? 0), 0);
        const percent =
          trackCount > 0
            ? Math.min(100, Math.round((trackFileCount / trackCount) * 100))
            : 0;

        result.set(r.id, {
          trackCount,
          trackFileCount,
          percent,
          albumCount,
          downloading: mine.length,
          queuedBytesLeft: sizeleft > 0 ? sizeleft : null,
        });
      }
    }

    return result;
  } catch {
    return result;
  }
}

export async function computeRequestProgress(
  r: HydratedRequest
): Promise<RequestProgress | null> {
  const map = await computeRequestsProgress([r]);
  return map.get(r.id) ?? null;
}
