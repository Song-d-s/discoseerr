import type { LidarrImage } from '@/lib/lidarr/types';

/**
 * Translates Lidarr cover URLs from artist/album payloads into Lidarr API v1
 * mediacover endpoints (authenticated via X-Api-Key rather than Web UI cookie).
 */
export function toLidarrApiMediaCoverPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('..') || rawPath.includes('://') || rawPath.includes('\\')) {
    return null;
  }
  for (let i = 0; i < rawPath.length; i++) {
    if (rawPath.charCodeAt(i) < 32) return null;
  }

  const qIdx = rawPath.indexOf('?');
  const pathname = qIdx === -1 ? rawPath : rawPath.slice(0, qIdx);
  const qs = qIdx === -1 ? '' : rawPath.slice(qIdx);

  const albumMatch = pathname.match(/^\/MediaCover\/Albums\/(\d+)\/([A-Za-z0-9._-]+)$/);
  if (albumMatch) {
    return `/api/v1/mediacover/album/${albumMatch[1]}/${albumMatch[2]}${qs}`;
  }

  const artistMatch = pathname.match(/^\/MediaCover\/(\d+)\/([A-Za-z0-9._-]+)$/);
  if (artistMatch) {
    return `/api/v1/mediacover/artist/${artistMatch[1]}/${artistMatch[2]}${qs}`;
  }

  const apiMatch = pathname.match(
    /^\/api\/v1\/mediacover\/(artist|album)\/(\d+)\/([A-Za-z0-9._-]+)$/
  );
  if (apiMatch) {
    return `${pathname}${qs}`;
  }

  return null;
}

export function extractCoverUrl(
  images?: LidarrImage[],
  preferredTypes: string[] = ['cover', 'poster', 'fanart']
): string | null {
  if (!images || images.length === 0) return null;

  let chosen: LidarrImage | undefined;
  for (const t of preferredTypes) {
    chosen = images.find((img) => img.coverType?.toLowerCase() === t);
    if (chosen) break;
  }
  if (!chosen) chosen = images[0];

  const localProxyable = Boolean(chosen.url && toLidarrApiMediaCoverPath(chosen.url));
  const hasHttpRemote = Boolean(
    chosen.remoteUrl && /^https?:\/\//i.test(chosen.remoteUrl)
  );

  // Prefer the local Lidarr mediacover proxy when the image is on disk (?lastWrite=)
  // or when no remote HTTPS URL is available; fall back to remoteUrl for lookup/unfetched items.
  if (localProxyable && (chosen.url!.includes('lastWrite=') || !hasHttpRemote)) {
    return `/api/image/lidarr?path=${encodeURIComponent(chosen.url!)}`;
  }
  if (hasHttpRemote) {
    return chosen.remoteUrl!;
  }
  if (chosen.url && /^https?:\/\//i.test(chosen.url)) {
    return chosen.url;
  }
  return null;
}

export function extractCoverFromImagesJson(
  raw?: string | null,
  preferredTypes: string[] = ['cover', 'poster', 'fanart']
): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return extractCoverUrl(parsed as LidarrImage[], preferredTypes);
  } catch {
    return null;
  }
}
