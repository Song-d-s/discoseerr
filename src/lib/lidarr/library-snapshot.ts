import fs from 'node:fs/promises';
import path from 'node:path';
import type { LidarrArtistResource } from '@/lib/lidarr/types';
import { safeErrorMessage } from '@/lib/security';

/**
 * Persisted snapshot of the Lidarr artist library.
 *
 * `/api/v1/artist` always returns the whole library (Lidarr ignores paging and
 * sorting: 1307 artists = ~12 MB of JSON / ~1.2 s upstream at the time of
 * writing), and every page that shows "in library" state needs it. Fetching
 * that on the request path makes Discover and Requests take seconds on a cold
 * cache, so the library is kept here, mirrored to disk, and served from memory.
 *
 * Only the fields the app reads are stored (`lastAlbum` alone was 62% of the
 * payload, `links` another 23%). The result is still typed as
 * `LidarrArtistResource[]` for call sites, but the heavy nested resources are
 * intentionally absent — do not read `lastAlbum`/`links` off these rows.
 */

export type LibraryArtistSummary = Pick<
  LidarrArtistResource,
  | 'id'
  | 'foreignArtistId'
  | 'artistName'
  | 'artistType'
  | 'overview'
  | 'genres'
  | 'images'
  | 'monitored'
  | 'statistics'
>;

interface SnapshotFile {
  version: 1;
  source: string;
  fetchedAt: number;
  artists: LibraryArtistSummary[];
}

const SNAPSHOT_VERSION = 1;
/** Serve from memory and refresh in the background once older than this. */
const STALE_AFTER_MS = 5 * 60_000;
/** Ignore a disk snapshot this old — fetch instead (still non-blocking after first load). */
const MAX_DISK_AGE_MS = 60 * 60_000;

const globalForSnapshot = globalThis as unknown as {
  lidarrLibrarySnapshot?: SnapshotFile | null;
  lidarrLibrarySnapshotInflight?: Promise<LibraryArtistSummary[]> | null;
};

function snapshotPath(): string {
  return (
    process.env.LIDARR_SNAPSHOT_PATH ??
    path.join(process.cwd(), 'data', 'lidarr-library-snapshot.json')
  );
}

function slimArtist(a: LidarrArtistResource): LibraryArtistSummary {
  return {
    id: a.id,
    foreignArtistId: a.foreignArtistId,
    artistName: a.artistName,
    artistType: a.artistType,
    overview: a.overview,
    genres: a.genres,
    images: a.images,
    monitored: a.monitored,
    statistics: a.statistics,
  };
}

async function readDiskSnapshot(source: string): Promise<SnapshotFile | null> {
  try {
    const raw = await fs.readFile(snapshotPath(), 'utf8');
    const parsed = JSON.parse(raw) as SnapshotFile;
    if (
      parsed?.version !== SNAPSHOT_VERSION ||
      parsed.source !== source ||
      !Array.isArray(parsed.artists) ||
      typeof parsed.fetchedAt !== 'number'
    ) {
      return null;
    }
    if (Date.now() - parsed.fetchedAt > MAX_DISK_AGE_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeDiskSnapshot(snapshot: SnapshotFile): Promise<void> {
  const target = snapshotPath();
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 });
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    console.warn(
      `[lidarr] could not persist library snapshot to ${target}: ${safeErrorMessage(err, 'Snapshot error')}`
    );
  }
}

async function fetchAndStore(
  source: string,
  loader: () => Promise<LidarrArtistResource[]>
): Promise<LibraryArtistSummary[]> {
  const artists = (await loader()).map(slimArtist);
  const snapshot: SnapshotFile = {
    version: SNAPSHOT_VERSION,
    source,
    fetchedAt: Date.now(),
    artists,
  };
  globalForSnapshot.lidarrLibrarySnapshot = snapshot;
  await writeDiskSnapshot(snapshot);
  return artists;
}

/** Fetch the library and replace both the memory and disk snapshot. */
export async function refreshLibraryArtistSnapshot(opts: {
  source: string;
  loader: () => Promise<LidarrArtistResource[]>;
}): Promise<LibraryArtistSummary[]> {
  const existing = globalForSnapshot.lidarrLibrarySnapshotInflight;
  if (existing) return existing;

  const promise = fetchAndStore(opts.source, opts.loader).finally(() => {
    globalForSnapshot.lidarrLibrarySnapshotInflight = null;
  });
  globalForSnapshot.lidarrLibrarySnapshotInflight = promise;
  return promise;
}

function refreshInBackground(opts: {
  source: string;
  loader: () => Promise<LidarrArtistResource[]>;
}): void {
  if (globalForSnapshot.lidarrLibrarySnapshotInflight) return;
  void refreshLibraryArtistSnapshot(opts).catch((err) => {
    console.warn(
      `[lidarr] background library refresh failed: ${safeErrorMessage(err, 'Snapshot error')}`
    );
  });
}

/**
 * Memory -> disk -> network. Never blocks on a revalidation: once any copy
 * exists, a stale read returns immediately and the refresh runs in the
 * background.
 */
export async function getLibraryArtistSnapshot(opts: {
  source: string;
  loader: () => Promise<LidarrArtistResource[]>;
}): Promise<LidarrArtistResource[]> {
  const { source } = opts;
  const cached = globalForSnapshot.lidarrLibrarySnapshot;

  if (cached && cached.source === source) {
    if (Date.now() - cached.fetchedAt > STALE_AFTER_MS) refreshInBackground(opts);
    return cached.artists as unknown as LidarrArtistResource[];
  }

  const disk = await readDiskSnapshot(source);
  if (disk) {
    globalForSnapshot.lidarrLibrarySnapshot = disk;
    if (Date.now() - disk.fetchedAt > STALE_AFTER_MS) refreshInBackground(opts);
    return disk.artists as unknown as LidarrArtistResource[];
  }

  return (await refreshLibraryArtistSnapshot(opts)) as unknown as LidarrArtistResource[];
}

/**
 * Drop memory (and optionally the disk copy) so the next read refetches from
 * Lidarr. Deletes disk by default: mutations such as "artist added" must not be
 * masked by an older snapshot.
 */
export async function invalidateLibraryArtistSnapshot(
  opts: { keepDisk?: boolean } = {}
): Promise<void> {
  globalForSnapshot.lidarrLibrarySnapshot = null;
  if (opts.keepDisk) return;
  await fs.rm(snapshotPath(), { force: true }).catch(() => {});
}

/** Snapshot metadata for diagnostics/tests. */
export function getSnapshotInfo(): { fetchedAt: number | null; count: number; source: string | null } {
  const snap = globalForSnapshot.lidarrLibrarySnapshot;
  return {
    fetchedAt: snap?.fetchedAt ?? null,
    count: snap?.artists.length ?? 0,
    source: snap?.source ?? null,
  };
}