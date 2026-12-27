import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMbidSearchQuery } from '@/lib/lidarr/mbid';

interface JarEntry {
  name: string;
  value: string;
}

function createCookieJar() {
  const store = new Map<string, string>();
  return {
    get(name: string): JarEntry | undefined {
      const value = store.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    getAll(): JarEntry[] {
      return Array.from(store.entries()).map(([name, value]) => ({ name, value }));
    },
    set(name: string, value: string, opts?: { maxAge?: number }) {
      if (opts?.maxAge === 0 || value === '') {
        store.delete(name);
      } else {
        store.set(name, value);
      }
    },
    delete(name: string) {
      store.delete(name);
    },
    clear() {
      store.clear();
    },
  };
}

let activeJar = createCookieJar();

vi.mock('next/headers', () => ({
  cookies: async () => activeJar,
  headers: async () => new Headers(),
}));

const dbPath = `/tmp/discoseerr-tracks-mbid-${process.pid}.db`;
const snapshotPath = `/tmp/discoseerr-tracks-mbid-snap-${process.pid}.json`;
process.env.DATABASE_URL = `file:${dbPath}`;
process.env.LIDARR_SNAPSHOT_PATH = snapshotPath;
process.env.SESSION_SECRET = 'tracks-mbid-session-secret-0123456789abcdef0123456789';
process.env.VITEST = '1';

const MACHINE_ID = 'tracks-mbid-machine-123';

const MBZ_ARTIST_WITCH = 'cc846715-ccc7-4391-868b-0876d135daa0';
const MBZ_ALBUM_LIB = 'a6f7f069-2e60-3964-b906-68813cb21b17';
const MBZ_ALBUM_CATALOG = 'f5093c06-23e3-404f-aeaa-40f72885ee3a';
const MBZ_RELEASE_EDITION = '7b4dcfb9-795b-4f18-8f03-162810c415f7';
const MBZ_ALBUM_DOWN_SKYHOOK = '11111111-2222-3333-4444-555555555555';
const MBZ_UNKNOWN = '00000000-0000-0000-0000-000000000000';

async function startServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function makeReq(url: string, method = 'GET', body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: new URL(url).origin,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

let plexTvServer: http.Server;
let plexMediaServer: http.Server;
let lidarrServer: http.Server;
let skyhookServer: http.Server;

let disableUnifiedSearch = false;
let failSkyHook = false;
const lidarrSearchTerms: string[] = [];

let prisma: typeof import('@/lib/db')['prisma'];
let ensureDbInitialized: typeof import('@/lib/db')['ensureDbInitialized'];
let updateSettings: typeof import('@/lib/settings')['updateSettings'];
let clearSettingsCache: typeof import('@/lib/settings')['clearSettingsCache'];
let clearLidarrCache: typeof import('@/lib/lidarr/client')['clearLidarrCache'];
let clearSkyHookCache: typeof import('@/lib/lidarr/skyhook')['clearSkyHookCache'];

let postPlexLogin: typeof import('@/app/api/auth/plex/route')['POST'];
let getSearch: typeof import('@/app/api/search/route')['GET'];
let getAlbum: typeof import('@/app/api/album/[mbzId]/route')['GET'];

describe('MBID parsing, exact MBID search & album tracklists', () => {
  beforeAll(async () => {
    await fs.rm(dbPath, { force: true }).catch(() => {});
    await fs.rm(snapshotPath, { force: true }).catch(() => {});

    const tv = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/users/account.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            user: { id: 1001, username: 'woofleek', email: 'owner@example.com', thumb: null },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    plexTvServer = tv.server;
    process.env.PLEX_TV_BASE_URL = tv.baseUrl;

    const pms = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/identity') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ MediaContainer: { machineIdentifier: MACHINE_ID } }));
        return;
      }
      if (u.pathname === '/') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            MediaContainer: { machineIdentifier: MACHINE_ID, friendlyName: 'HomePlex' },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    plexMediaServer = pms.server;
    process.env.PLEX_URL = pms.baseUrl;

    const witchArtist = {
      id: 0,
      artistName: 'Frankie and the Witch Fingers',
      foreignArtistId: MBZ_ARTIST_WITCH,
      overview: 'Garage psych.',
      disambiguation: '',
      genres: ['Psychedelic Rock'],
      monitored: false,
      images: [],
    };

    const libAlbum = {
      id: 777,
      artistId: 12,
      title: '“Weird Al” Yankovic',
      foreignAlbumId: MBZ_ALBUM_LIB,
      albumType: 'Album',
      releaseDate: '1983-04-26',
      monitored: true,
      images: [],
      media: [
        { mediumNumber: 1, mediumName: 'Side A / B', mediumFormat: '12" Vinyl' },
        { mediumNumber: 2, mediumName: 'Bonus Disc', mediumFormat: 'CD' },
      ],
      statistics: { trackCount: 3, trackFileCount: 2 },
      artist: {
        id: 12,
        artistName: '“Weird Al” Yankovic',
        foreignArtistId: '7746d775-9550-4360-b8d5-c37bd448ce01',
        monitored: true,
        images: [],
      },
    };

    const catalogAlbum = {
      id: 0,
      artistId: 0,
      title: 'The Dark Side of the Moon',
      foreignAlbumId: MBZ_ALBUM_CATALOG,
      albumType: 'Album',
      releaseDate: '1973-03-01',
      monitored: false,
      images: [],
      releases: [
        {
          foreignReleaseId: '99999999-aaaa-bbbb-cccc-000000000001',
          monitored: true,
        },
      ],
      artist: {
        id: 0,
        artistName: 'Pink Floyd',
        foreignArtistId: '83d91898-7763-47d7-b03b-b92132375c47',
        monitored: false,
        images: [],
      },
    };

    const downSkyhookAlbum = {
      id: 0,
      artistId: 0,
      title: 'Unreachable SkyHook Album',
      foreignAlbumId: MBZ_ALBUM_DOWN_SKYHOOK,
      albumType: 'Album',
      releaseDate: '2020-01-01',
      monitored: false,
      images: [],
      artist: witchArtist,
    };

    const lid = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const term = (u.searchParams.get('term') || '').toLowerCase();

      if (u.pathname === '/api/v1/search') {
        lidarrSearchTerms.push(term);
        if (disableUnifiedSearch) {
          res.writeHead(404).end();
          return;
        }
        if (term === `lidarr:${MBZ_ARTIST_WITCH}`) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify([{ id: 0, foreignId: MBZ_ARTIST_WITCH, artist: witchArtist }])
          );
          return;
        }
        if (
          term === `lidarr:${MBZ_ALBUM_CATALOG}` ||
          term === `lidarr:${MBZ_RELEASE_EDITION}`
        ) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify([{ id: 0, foreignId: MBZ_ALBUM_CATALOG, album: catalogAlbum }])
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('[]');
        return;
      }

      if (u.pathname === '/api/v1/artist/lookup') {
        const matches =
          term === `lidarr:${MBZ_ARTIST_WITCH}` ? [witchArtist] : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(matches));
        return;
      }

      if (u.pathname === '/api/v1/album/lookup') {
        const matches =
          term === `lidarr:${MBZ_ALBUM_CATALOG}`
            ? [catalogAlbum]
            : term === `lidarr:${MBZ_ALBUM_DOWN_SKYHOOK}`
              ? [downSkyhookAlbum]
              : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(matches));
        return;
      }

      if (u.pathname === '/api/v1/artist') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([libAlbum.artist]));
        return;
      }

      if (u.pathname === '/api/v1/album') {
        const foreignAlbumId = u.searchParams.get('foreignAlbumId');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(foreignAlbumId === MBZ_ALBUM_LIB ? [libAlbum] : [])
        );
        return;
      }

      if (u.pathname === '/api/v1/track') {
        const albumId = Number(u.searchParams.get('albumId'));
        if (albumId === 777) {
          // Intentionally unordered to verify server-side medium & track sorting
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                id: 3,
                albumId: 777,
                foreignTrackId: 'trk-d2-1',
                trackNumber: '1',
                absoluteTrackNumber: 1,
                mediumNumber: 2,
                title: 'Bonus Live Track',
                duration: 210000,
                explicit: true,
                hasFile: false,
              },
              {
                id: 2,
                albumId: 777,
                foreignTrackId: 'trk-a2',
                trackNumber: 'A2',
                absoluteTrackNumber: 2,
                mediumNumber: 1,
                title: 'Gotta Boogie',
                duration: 133000,
                explicit: false,
                hasFile: true,
              },
              {
                id: 1,
                albumId: 777,
                foreignTrackId: 'trk-a1',
                trackNumber: 'A1',
                absoluteTrackNumber: 1,
                mediumNumber: 1,
                title: 'Ricky',
                duration: 155000,
                explicit: false,
                hasFile: true,
              },
            ])
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('[]');
        return;
      }

      if (u.pathname === '/api/v1/queue') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ page: 1, pageSize: 100, totalRecords: 0, records: [] }));
        return;
      }

      res.writeHead(404).end();
    });
    lidarrServer = lid.server;
    process.env.LIDARR_URL = lid.baseUrl;
    process.env.LIDARR_API_KEY = 'tracks-mbid-lidarr-key';

    const sky = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (failSkyHook) {
        res.writeHead(502).end();
        return;
      }
      if (u.pathname === `/api/v0.4/album/${MBZ_ALBUM_CATALOG}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: MBZ_ALBUM_CATALOG,
            Releases: [
              {
                Id: 'box-set-edition-0000',
                Title: 'Immersion Box Set',
                Status: 'Official',
                Disambiguation: 'Immersion Box Set Deluxe',
                Country: ['US'],
                ReleaseDate: '2011-09-27',
                Media: [
                  { Position: 1, Name: '', Format: 'CD' },
                  { Position: 2, Name: 'Live', Format: 'CD' },
                ],
                Tracks: [
                  { Id: 'box-1', TrackName: 'Wrong Box Track', TrackNumber: '1', TrackPosition: 1, DurationMs: 999000, MediumNumber: 1 },
                ],
              },
              {
                Id: '99999999-aaaa-bbbb-cccc-000000000001',
                Title: 'The Dark Side of the Moon',
                Status: 'Official',
                Disambiguation: '',
                Country: ['GB'],
                ReleaseDate: '1973-03-01',
                Media: [
                  { Position: 1, Name: 'Side 1', Format: 'CD' },
                  { Position: 2, Name: 'Side 2', Format: 'CD' },
                ],
                Tracks: [
                  { Id: 'sk-2', TrackName: 'Money', TrackNumber: '1', TrackPosition: 1, DurationMs: 382000, MediumNumber: 2 },
                  { Id: 'sk-1', TrackName: 'Speak to Me', TrackNumber: '1', TrackPosition: 1, DurationMs: 67000, MediumNumber: 1 },
                  { Id: 'sk-1b', TrackName: 'Breathe', TrackNumber: '2', TrackPosition: 2, DurationMs: 169000, MediumNumber: 1 },
                ],
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    skyhookServer = sky.server;
    process.env.LIDARR_SKYHOOK_URL = sky.baseUrl;

    ({ prisma, ensureDbInitialized } = await import('@/lib/db'));
    ({ updateSettings, clearSettingsCache } = await import('@/lib/settings'));
    ({ clearLidarrCache } = await import('@/lib/lidarr/client'));
    ({ clearSkyHookCache } = await import('@/lib/lidarr/skyhook'));
    ({ POST: postPlexLogin } = await import('@/app/api/auth/plex/route'));
    ({ GET: getSearch } = await import('@/app/api/search/route'));
    ({ GET: getAlbum } = await import('@/app/api/album/[mbzId]/route'));

    await ensureDbInitialized();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    plexTvServer?.close();
    plexMediaServer?.close();
    lidarrServer?.close();
    skyhookServer?.close();
    await fs.rm(dbPath, { force: true }).catch(() => {});
    await fs.rm(snapshotPath, { force: true }).catch(() => {});
  });

  beforeEach(async () => {
    activeJar = createCookieJar();
    disableUnifiedSearch = false;
    failSkyHook = false;
    lidarrSearchTerms.length = 0;
    clearLidarrCache();
    clearSettingsCache();
    clearSkyHookCache();
    await fs.rm(snapshotPath, { force: true }).catch(() => {});

    await prisma.notification.deleteMany();
    await prisma.request.deleteMany();
    await prisma.album.deleteMany();
    await prisma.artist.deleteMany();
    await prisma.user.deleteMany();
    await prisma.setting.deleteMany();

    await updateSettings({
      plexMachineId: MACHINE_ID,
      plexToken: 'token-owner',
      lidarrApiKey: 'tracks-mbid-lidarr-key',
    });

    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );
  });

  it('parses bare UUIDs, prefixed MBIDs, MusicBrainz/ListenBrainz URLs, and rejects plain text', () => {
    expect(parseMbidSearchQuery(`  ${MBZ_ARTIST_WITCH.toUpperCase()}  `)).toEqual({
      mbid: MBZ_ARTIST_WITCH,
      entityHint: null,
      rawType: 'uuid',
    });
    expect(parseMbidSearchQuery(`"${MBZ_ALBUM_LIB}"`)).toEqual({
      mbid: MBZ_ALBUM_LIB,
      entityHint: null,
      rawType: 'uuid',
    });

    for (const q of [`lidarr:${MBZ_ARTIST_WITCH}`, `mbid:${MBZ_ARTIST_WITCH}`, `mbz:${MBZ_ARTIST_WITCH}`, `mbid://${MBZ_ARTIST_WITCH}`]) {
      expect(parseMbidSearchQuery(q)).toEqual({
        mbid: MBZ_ARTIST_WITCH,
        entityHint: null,
        rawType: 'prefixed',
      });
    }

    expect(parseMbidSearchQuery(`artist:${MBZ_ARTIST_WITCH}`)).toEqual({
      mbid: MBZ_ARTIST_WITCH,
      entityHint: 'artist',
      rawType: 'prefixed',
    });
    for (const q of [
      `album:${MBZ_ALBUM_CATALOG}`,
      `release-group:${MBZ_ALBUM_CATALOG}`,
      `release:${MBZ_RELEASE_EDITION}`,
      `rg:${MBZ_ALBUM_CATALOG}`,
    ]) {
      expect(parseMbidSearchQuery(q)?.entityHint).toBe('album');
      expect(parseMbidSearchQuery(q)?.rawType).toBe('prefixed');
    }

    expect(
      parseMbidSearchQuery(`https://musicbrainz.org/artist/${MBZ_ARTIST_WITCH}/`)
    ).toEqual({
      mbid: MBZ_ARTIST_WITCH,
      entityHint: 'artist',
      rawType: 'url',
    });
    expect(
      parseMbidSearchQuery(
        `https://musicbrainz.org/release-group/${MBZ_ALBUM_CATALOG}?foo=bar`
      )
    ).toEqual({
      mbid: MBZ_ALBUM_CATALOG,
      entityHint: 'album',
      rawType: 'url',
    });
    expect(
      parseMbidSearchQuery(`https://listenbrainz.org/album/${MBZ_ALBUM_CATALOG}`)
    ).toEqual({
      mbid: MBZ_ALBUM_CATALOG,
      entityHint: 'album',
      rawType: 'url',
    });
    expect(
      parseMbidSearchQuery(
        `https://musicbrainz.org/release/${MBZ_RELEASE_EDITION}?tab=details`
      )
    ).toEqual({
      mbid: MBZ_RELEASE_EDITION,
      entityHint: 'album',
      rawType: 'url',
    });

    for (const plain of ['', '   ', 'Interpol', 'Blink-182', 'Jay-Z', 'mbid:not-a-uuid']) {
      expect(parseMbidSearchQuery(plain)).toBeNull();
    }
  });

  it('resolves exact Artist, Release-Group, and Release MBIDs via GET /api/search with fallback and unknown handling', async () => {
    const artRes = await getSearch(
      makeReq(`http://localhost:3600/api/search?term=${MBZ_ARTIST_WITCH}`)
    );
    expect(artRes.status).toBe(200);
    const artJson = (await artRes.json()) as {
      mbidQuery: { mbid: string; entityHint: string | null } | null;
      artists: Array<{ foreignArtistId: string; title: string }>;
      albums: unknown[];
    };
    expect(artJson.mbidQuery?.mbid).toBe(MBZ_ARTIST_WITCH);
    expect(artJson.artists[0]?.title).toBe('Frankie and the Witch Fingers');
    expect(lidarrSearchTerms).toContain(`lidarr:${MBZ_ARTIST_WITCH}`);

    const rgUrl = `https://musicbrainz.org/release-group/${MBZ_ALBUM_CATALOG}`;
    const rgRes = await getSearch(
      makeReq(`http://localhost:3600/api/search?term=${encodeURIComponent(rgUrl)}`)
    );
    expect(rgRes.status).toBe(200);
    const rgJson = (await rgRes.json()) as {
      mbidQuery: { mbid: string; entityHint: string | null } | null;
      albums: Array<{ foreignAlbumId: string; title: string }>;
    };
    expect(rgJson.mbidQuery).toMatchObject({ mbid: MBZ_ALBUM_CATALOG, entityHint: 'album' });
    expect(rgJson.albums[0]?.title).toBe('The Dark Side of the Moon');

    const relUrl = `https://musicbrainz.org/release/${MBZ_RELEASE_EDITION}?tab=details`;
    const relRes = await getSearch(
      makeReq(`http://localhost:3600/api/search?term=${encodeURIComponent(relUrl)}`)
    );
    expect(relRes.status).toBe(200);
    const relJson = (await relRes.json()) as {
      albums: Array<{ foreignAlbumId: string; title: string }>;
    };
    expect(relJson.albums[0]?.foreignAlbumId).toBe(MBZ_ALBUM_CATALOG);

    // Unknown UUID returns empty arrays cleanly with mbidQuery metadata
    const emptyRes = await getSearch(
      makeReq(`http://localhost:3600/api/search?term=${MBZ_UNKNOWN}`)
    );
    expect(emptyRes.status).toBe(200);
    const emptyJson = (await emptyRes.json()) as {
      mbidQuery: { mbid: string } | null;
      artists: unknown[];
      albums: unknown[];
    };
    expect(emptyJson.mbidQuery?.mbid).toBe(MBZ_UNKNOWN);
    expect(emptyJson.artists).toEqual([]);
    expect(emptyJson.albums).toEqual([]);

    // Fallback to lookup endpoints when /api/v1/search returns 404
    clearLidarrCache();
    disableUnifiedSearch = true;
    const fbRes = await getSearch(
      makeReq(`http://localhost:3600/api/search?term=artist:${MBZ_ARTIST_WITCH}`)
    );
    expect(fbRes.status).toBe(200);
    const fbJson = (await fbRes.json()) as {
      artists: Array<{ foreignArtistId: string }>;
    };
    expect(fbJson.artists[0]?.foreignArtistId).toBe(MBZ_ARTIST_WITCH);
  });

  it('returns ordered multi-disc tracks for library & catalog albums and degrades gracefully on SkyHook errors', async () => {
    const badRes = await getAlbum(
      makeReq('http://localhost:3600/api/album/not-a-uuid'),
      { params: Promise.resolve({ mbzId: 'not-a-uuid' }) }
    );
    expect(badRes.status).toBe(400);

    // In-library multi-disc + vinyl track sorting & per-track disk flags
    const libRes = await getAlbum(
      makeReq(`http://localhost:3600/api/album/${MBZ_ALBUM_LIB}`),
      { params: Promise.resolve({ mbzId: MBZ_ALBUM_LIB }) }
    );
    expect(libRes.status).toBe(200);
    const libJson = (await libRes.json()) as {
      tracksSource: string;
      album: { totalDurationMs: number | null };
      media: Array<{ mediumNumber: number; name: string | null; format: string | null }>;
      tracks: Array<{
        trackNumber: string;
        mediumNumber: number;
        title: string;
        explicit: boolean;
        hasFile: boolean | null;
      }>;
    };
    expect(libJson.tracksSource).toBe('library');
    expect(libJson.tracks.map((t) => `${t.mediumNumber}:${t.trackNumber}:${t.title}`)).toEqual([
      '1:A1:Ricky',
      '1:A2:Gotta Boogie',
      '2:1:Bonus Live Track',
    ]);
    expect(libJson.tracks.map((t) => t.hasFile)).toEqual([true, true, false]);
    expect(libJson.tracks[2]?.explicit).toBe(true);
    expect(libJson.album.totalDurationMs).toBe(498000);
    expect(libJson.media).toHaveLength(2);

    // Non-library catalog album resolved via SkyHook choosing monitored/canonical release
    const catRes = await getAlbum(
      makeReq(`http://localhost:3600/api/album/${MBZ_ALBUM_CATALOG}`),
      { params: Promise.resolve({ mbzId: MBZ_ALBUM_CATALOG }) }
    );
    expect(catRes.status).toBe(200);
    const catJson = (await catRes.json()) as {
      tracksSource: string;
      album: { totalDurationMs: number | null; trackCount: number | null };
      media: Array<{ mediumNumber: number; name: string | null }>;
      tracks: Array<{
        mediumNumber: number;
        trackNumber: string;
        title: string;
        hasFile: boolean | null;
      }>;
    };
    expect(catJson.tracksSource).toBe('catalog');
    expect(catJson.tracks.map((t) => `${t.mediumNumber}:${t.title}`)).toEqual([
      '1:Speak to Me',
      '1:Breathe',
      '2:Money',
    ]);
    expect(catJson.tracks.every((t) => t.hasFile === null)).toBe(true);
    expect(catJson.album.totalDurationMs).toBe(618000);
    expect(catJson.album.trackCount).toBe(3);
    expect(catJson.media.map((m) => m.name)).toEqual(['Side 1', 'Side 2']);

    // Unreachable SkyHook degrades cleanly to tracks: [], tracksSource: 'none'
    failSkyHook = true;
    const downRes = await getAlbum(
      makeReq(`http://localhost:3600/api/album/${MBZ_ALBUM_DOWN_SKYHOOK}`),
      { params: Promise.resolve({ mbzId: MBZ_ALBUM_DOWN_SKYHOOK }) }
    );
    expect(downRes.status).toBe(200);
    const downJson = (await downRes.json()) as {
      tracksSource: string;
      tracks: unknown[];
    };
    expect(downJson.tracksSource).toBe('none');
    expect(downJson.tracks).toEqual([]);
  });
});
