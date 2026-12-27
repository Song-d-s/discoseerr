import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getLibraryArtistSnapshot,
  invalidateLibraryArtistSnapshot,
  refreshLibraryArtistSnapshot,
} from '@/lib/lidarr/library-snapshot';
import type { LidarrArtistResource } from '@/lib/lidarr/types';

const SOURCE = 'http://lidarr.test:8686';
const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'discoseerr-snapshot-'));
const snapshotPath = path.join(tmpDir, 'snapshot.json');
process.env.LIDARR_SNAPSHOT_PATH = snapshotPath;

function artist(id: number, name: string): LidarrArtistResource {
  return {
    id,
    foreignArtistId: `mbz-${id}`,
    artistName: name,
    artistType: 'Person',
    overview: 'overview text',
    genres: ['Pop'],
    images: [{ coverType: 'poster', url: `/MediaCover/${id}/poster.jpg?lastWrite=1` }],
    monitored: true,
    statistics: { trackCount: 10, trackFileCount: 4 },
    // Heavy fields the snapshot is expected to drop.
    lastAlbum: { title: 'Heavy payload', images: [] },
    links: [{ url: 'https://example.test' }],
  } as unknown as LidarrArtistResource;
}

function loaderCalls() {
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return [artist(1, 'One'), artist(2, 'Two')];
  };
  return { loader, count: () => calls };
}

describe('library snapshot', () => {
  beforeEach(async () => {
    await invalidateLibraryArtistSnapshot();
    await fs.rm(snapshotPath, { force: true });
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    delete process.env.LIDARR_SNAPSHOT_PATH;
  });

  it('fetches once and serves later reads from memory', async () => {
    const { loader, count } = loaderCalls();

    const first = await getLibraryArtistSnapshot({ source: SOURCE, loader });
    const second = await getLibraryArtistSnapshot({ source: SOURCE, loader });

    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect(count()).toBe(1);
  });

  it('persists the trimmed payload and drops heavy fields', async () => {
    const { loader } = loaderCalls();
    await getLibraryArtistSnapshot({ source: SOURCE, loader });

    const raw = JSON.parse(await fs.readFile(snapshotPath, 'utf8'));
    expect(raw.version).toBe(1);
    expect(raw.source).toBe(SOURCE);
    expect(raw.artists).toHaveLength(2);
    expect(raw.artists[0]).not.toHaveProperty('lastAlbum');
    expect(raw.artists[0]).not.toHaveProperty('links');
    expect(raw.artists[0].statistics.trackFileCount).toBe(4);

    const sizeKb = (await fs.stat(snapshotPath)).size / 1024;
    expect(sizeKb).toBeLessThan(50);
  });

  it('re-reads from disk after memory is dropped, without calling Lidarr', async () => {
    const first = loaderCalls();
    await getLibraryArtistSnapshot({ source: SOURCE, loader: first.loader });

    // Simulate a process restart: memory cleared, disk kept.
    await invalidateLibraryArtistSnapshot({ keepDisk: true });
    const second = loaderCalls();
    const restored = await getLibraryArtistSnapshot({ source: SOURCE, loader: second.loader });

    expect(restored).toHaveLength(2);
    expect(second.count()).toBe(0);
  });

  it('ignores a snapshot written for a different Lidarr instance', async () => {
    const first = loaderCalls();
    await getLibraryArtistSnapshot({ source: SOURCE, loader: first.loader });
    await invalidateLibraryArtistSnapshot({ keepDisk: true });

    const other = loaderCalls();
    await getLibraryArtistSnapshot({ source: 'http://other.test:8686', loader: other.loader });
    expect(other.count()).toBe(1);
  });

  it('refetch drops the disk copy so later reads see new data', async () => {
    const first = loaderCalls();
    await getLibraryArtistSnapshot({ source: SOURCE, loader: first.loader });

    await refreshLibraryArtistSnapshot({ source: SOURCE, loader: async () => [artist(3, 'Three')] });
    const after = await getLibraryArtistSnapshot({ source: SOURCE, loader: first.loader });

    expect(after).toHaveLength(1);
    expect(after[0].artistName).toBe('Three');
    expect(first.count()).toBe(1);
  });
});