import type {
  LidarrAlbumResource,
  LidarrArtistResource,
  LidarrQueueRecord,
  MediaAvailability,
} from '@/lib/lidarr/types';

export interface RequestLike {
  id: number;
  type: string;
  status: string;
  error?: string | null;
  createdAt: Date;
}

export function requestStatusToAvailability(status?: string | null): MediaAvailability {
  switch (status) {
    case 'COMPLETED':
      return 'AVAILABLE';
    case 'APPROVED':
      return 'REQUESTED';
    case 'PENDING':
      return 'PENDING';
    case 'FAILED':
      return 'FAILED';
    case 'DECLINED':
      return 'DECLINED';
    default:
      return 'NONE';
  }
}

export function pickLatestRequest<T extends RequestLike>(requests: T[]): T | null {
  if (requests.length === 0) return null;
  const activePriority = ['APPROVED', 'PENDING', 'COMPLETED', 'FAILED', 'DECLINED'];
  const sorted = [...requests].sort((a, b) => {
    const diff =
      activePriority.indexOf(a.status) - activePriority.indexOf(b.status);
    if (diff !== 0) return diff;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
  return sorted[0] ?? null;
}

export function isActiveQueueRecord(q: LidarrQueueRecord): boolean {
  const status = q.status?.toLowerCase();
  const state = q.trackedDownloadState?.toLowerCase();
  if (state === 'imported' || state === 'ignored') return false;
  if (status === 'completed' && state !== 'importing' && state !== 'importpending') {
    return false;
  }
  return true;
}

export function computeAlbumAvailability(
  album: Pick<LidarrAlbumResource, 'id' | 'monitored' | 'statistics'>,
  queueRecords: LidarrQueueRecord[],
  latestRequest?: RequestLike | null
): MediaAvailability {
  const albumId = album.id;
  if (
    albumId &&
    albumId > 0 &&
    queueRecords.some((q) => isActiveQueueRecord(q) && q.albumId === albumId)
  ) {
    return 'DOWNLOADING';
  }

  const trackCount = album.statistics?.trackCount ?? 0;
  const trackFileCount = album.statistics?.trackFileCount ?? 0;

  if (trackCount > 0 && trackFileCount >= trackCount) {
    return 'AVAILABLE';
  }
  if (trackFileCount > 0) {
    return 'PARTIAL';
  }

  if (latestRequest) {
    const mapped = requestStatusToAvailability(latestRequest.status);
    if (mapped !== 'NONE') return mapped;
  }

  if (albumId && albumId > 0 && album.monitored) {
    return 'REQUESTED';
  }

  return 'NONE';
}

export function computeArtistAvailability(
  artist: Pick<LidarrArtistResource, 'id' | 'monitored' | 'statistics'>,
  queueRecords: LidarrQueueRecord[],
  latestRequest?: RequestLike | null
): MediaAvailability {
  const artistId = artist.id;
  if (
    artistId &&
    artistId > 0 &&
    queueRecords.some((q) => isActiveQueueRecord(q) && q.artistId === artistId)
  ) {
    return 'DOWNLOADING';
  }

  const trackCount = artist.statistics?.trackCount ?? 0;
  const trackFileCount = artist.statistics?.trackFileCount ?? 0;

  if (trackFileCount > 0) {
    if (trackCount > 0 && trackFileCount >= trackCount) {
      return 'AVAILABLE';
    }
    return 'PARTIAL';
  }

  if (latestRequest) {
    const mapped = requestStatusToAvailability(latestRequest.status);
    if (mapped !== 'NONE') return mapped;
  }

  if (artistId && artistId > 0 && artist.monitored) {
    return 'REQUESTED';
  }

  return 'NONE';
}
