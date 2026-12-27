import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory Next.js cookie jar per active test client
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

const dbPath = `/tmp/discoseerr-vitest-${process.pid}.db`;
process.env.DATABASE_URL = `file:${dbPath}`;
process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.VITEST = '1';

// Mock server state
const MACHINE_ID = 'mock-machine-id-123';

interface LidarrCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

const lidarrCalls: LidarrCall[] = [];
let failNextAddArtist = false;

interface MockAlbum {
  id?: number;
  artistId?: number;
  title: string;
  foreignAlbumId: string;
  albumType: string;
  releaseDate: string;
  monitored: boolean;
  images: Array<{ coverType: string; remoteUrl?: string; url?: string }>;
  statistics?: {
    trackCount: number;
    trackFileCount: number;
  };
  artist?: MockArtist;
}

interface MockArtist {
  id?: number;
  artistName: string;
  foreignArtistId: string;
  overview: string;
  disambiguation: string;
  genres: string[];
  monitored: boolean;
  qualityProfileId?: number;
  images: Array<{ coverType: string; remoteUrl?: string; url?: string }>;
  statistics?: {
    albumCount: number;
    trackCount: number;
    trackFileCount: number;
  };
  albums?: MockAlbum[];
}

const MBZ_DAFT_PUNK = '056e4f3e-d505-4dad-8ec1-d04f521cbb56';
const MBZ_DISCOVERY = 'f4c65c5d-7d5c-3f0b-937e-1e3c4c4f7a11';
const MBZ_RAM = 'b8c4e56d-4b2a-4c9a-9f88-9b7a2c11d022';

const MBZ_RADIOHEAD = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const MBZ_OK_COMPUTER = 'b1392450-e666-3926-a536-22c65f834433';

const MBZ_M83 = '6d7b7cd4-254b-4c25-83f6-dd20f982f201';
const MBZ_HURRY_UP = '9a1b2c3d-4e5f-6789-abcd-ef0123456789';

// Mirrors the production incident: MusicBrainz "Various Artists" entity
// (89ad4ac3-39f7-470e-963a-56509c546377) + a compilation release-group that
// Lidarr never enumerates under the artist until it is explicitly added.
const MBZ_VARIOUS_ARTISTS = '89ad4ac3-39f7-470e-963a-56509c546377';
const MBZ_INDUSTRIAL_STRENGTH = '87c3b72c-acb1-3935-a00e-eb4fead9ef0c';

let nextLidarrArtistId = 100;
let nextLidarrAlbumId = 500;
let libraryArtists: MockArtist[] = [];
let libraryAlbums: MockAlbum[] = [];
let queueRecords: Array<{
  id: number;
  artistId?: number;
  albumId?: number;
  title?: string;
  status?: string;
  trackedDownloadState?: string;
  sizeleft?: number;
}> = [];

const catalogArtists: MockArtist[] = [
  {
    artistName: 'Daft Punk',
    foreignArtistId: MBZ_DAFT_PUNK,
    overview: 'French electronic duo',
    disambiguation: 'Electronic duo',
    genres: ['Electronic', 'House'],
    monitored: false,
    images: [{ coverType: 'poster', url: '/MediaCover/42/poster.jpg' }],
    albums: [
      {
        title: 'Discovery',
        foreignAlbumId: MBZ_DISCOVERY,
        albumType: 'Album',
        releaseDate: '2001-03-12T00:00:00Z',
        monitored: false,
        images: [{ coverType: 'cover', remoteUrl: 'https://example.com/discovery.jpg' }],
      },
      {
        title: 'Random Access Memories',
        foreignAlbumId: MBZ_RAM,
        albumType: 'Album',
        releaseDate: '2013-05-17T00:00:00Z',
        monitored: false,
        images: [{ coverType: 'cover', remoteUrl: 'https://example.com/ram.jpg' }],
      },
    ],
  },
  {
    artistName: 'Radiohead',
    foreignArtistId: MBZ_RADIOHEAD,
    overview: 'English rock band',
    disambiguation: 'Rock band',
    genres: ['Alternative Rock'],
    monitored: false,
    images: [{ coverType: 'poster', remoteUrl: 'https://example.com/radiohead.jpg' }],
    albums: [
      {
        title: 'OK Computer',
        foreignAlbumId: MBZ_OK_COMPUTER,
        albumType: 'Album',
        releaseDate: '1997-05-21T00:00:00Z',
        monitored: false,
        images: [{ coverType: 'cover', remoteUrl: 'https://example.com/ok.jpg' }],
      },
    ],
  },
  {
    artistName: 'M83',
    foreignArtistId: MBZ_M83,
    overview: 'French electronic project',
    disambiguation: 'Synthpop',
    genres: ['Electronic'],
    monitored: false,
    images: [],
    albums: [
      {
        title: "Hurry Up, We're Dreaming",
        foreignAlbumId: MBZ_HURRY_UP,
        albumType: 'Album',
        releaseDate: '2011-10-18T00:00:00Z',
        monitored: false,
        images: [],
      },
    ],
  },
  {
    artistName: 'Various Artists',
    foreignArtistId: MBZ_VARIOUS_ARTISTS,
    overview: 'Compilation placeholder artist',
    disambiguation: 'add compilations to this artist',
    genres: [],
    monitored: false,
    images: [],
    albums: [
      {
        title: 'AP Presents: Industrial Strength Machine Music',
        foreignAlbumId: MBZ_INDUSTRIAL_STRENGTH,
        albumType: 'Album',
        releaseDate: '1998-01-01T00:00:00Z',
        monitored: false,
        images: [],
      },
    ],
  },
];

const catalogAlbums: MockAlbum[] = catalogArtists.flatMap((a) =>
  (a.albums ?? []).map((alb) => ({
    ...alb,
    artist: {
      artistName: a.artistName,
      foreignArtistId: a.foreignArtistId,
      overview: a.overview,
      disambiguation: a.disambiguation,
      genres: a.genres,
      monitored: false,
      images: a.images,
    },
  }))
);

function resetLidarrState() {
  lidarrCalls.length = 0;
  failNextAddArtist = false;
  nextLidarrArtistId = 100;
  nextLidarrAlbumId = 500;
  queueRecords = [];

  // Seed Daft Punk already partially in library (Discovery complete, RAM
  // unmonitored/missing), at the default quality profile (1 = Lossless)
  const daftId = 42;
  libraryArtists = [
    {
      id: daftId,
      artistName: 'Daft Punk',
      foreignArtistId: MBZ_DAFT_PUNK,
      overview: 'French electronic duo',
      disambiguation: 'Electronic duo',
      genres: ['Electronic', 'House'],
      monitored: true,
      qualityProfileId: 1,
      images: [{ coverType: 'poster', url: '/MediaCover/42/poster.jpg' }],
      statistics: { albumCount: 2, trackCount: 27, trackFileCount: 14 },
    },
    {
      // Various Artists already tracked by Lidarr but with NO albums listed
      // under it — mirrors production: Lidarr only enumerates explicitly
      // added releases for the MBz VA entity, so a new compilation request
      // must go through POST /api/v1/album.
      id: 77,
      artistName: 'Various Artists',
      foreignArtistId: MBZ_VARIOUS_ARTISTS,
      overview: 'Compilation placeholder artist',
      disambiguation: 'add compilations to this artist',
      genres: [],
      monitored: true,
      images: [],
      statistics: { albumCount: 0, trackCount: 0, trackFileCount: 0 },
    },
  ];
  libraryAlbums = [
    {
      id: 101,
      artistId: daftId,
      title: 'Discovery',
      foreignAlbumId: MBZ_DISCOVERY,
      albumType: 'Album',
      releaseDate: '2001-03-12T00:00:00Z',
      monitored: true,
      images: [{ coverType: 'cover', remoteUrl: 'https://example.com/discovery.jpg' }],
      statistics: { trackCount: 14, trackFileCount: 14 },
      artist: libraryArtists[0],
    },
    {
      id: 102,
      artistId: daftId,
      title: 'Random Access Memories',
      foreignAlbumId: MBZ_RAM,
      albumType: 'Album',
      releaseDate: '2013-05-17T00:00:00Z',
      monitored: false,
      images: [{ coverType: 'cover', remoteUrl: 'https://example.com/ram.jpg' }],
      statistics: { trackCount: 13, trackFileCount: 0 },
      artist: libraryArtists[0],
    },
  ];
}

let plexTvServer: http.Server;
let plexMediaServer: http.Server;
let lidarrServer: http.Server;

async function startServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve(null);
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(text);
      }
    });
  });
}

function jsonRequest(
  url: string,
  method: string,
  body?: unknown
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3600',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

// Route handlers & services loaded dynamically after DATABASE_URL is set
let prisma: typeof import('@/lib/db')['prisma'];
let ensureDbInitialized: typeof import('@/lib/db')['ensureDbInitialized'];
let updateSettings: typeof import('@/lib/settings')['updateSettings'];
let clearSettingsCache: typeof import('@/lib/settings')['clearSettingsCache'];
let clearLidarrCache: typeof import('@/lib/lidarr/client')['clearLidarrCache'];
let extractCoverUrl: typeof import('@/lib/lidarr/cover')['extractCoverUrl'];
let pollApprovedRequests: typeof import('@/lib/scheduler/poller')['pollApprovedRequests'];

let getStatusRoute: typeof import('@/app/api/status/route')['GET'];

let postPin: typeof import('@/app/api/auth/pin/route')['POST'];
let getPinStatus: typeof import('@/app/api/auth/pin/[id]/route')['GET'];
let postPlexLogin: typeof import('@/app/api/auth/plex/route')['POST'];
let postLogout: typeof import('@/app/api/auth/logout/route')['POST'];
let getMe: typeof import('@/app/api/auth/me/route')['GET'];

let getSearch: typeof import('@/app/api/search/route')['GET'];
let getArtist: typeof import('@/app/api/artist/[mbzId]/route')['GET'];
let getAlbum: typeof import('@/app/api/album/[mbzId]/route')['GET'];
let getImage: typeof import('@/app/api/image/lidarr/route')['GET'];
let postRequest: typeof import('@/app/api/request/route')['POST'];
let getRequests: typeof import('@/app/api/requests/route')['GET'];
let postDecide: typeof import('@/app/api/request/[id]/decide/route')['POST'];
let getNotifications: typeof import('@/app/api/notifications/route')['GET'];
let postNotifications: typeof import('@/app/api/notifications/route')['POST'];
let getSettingsRoute: typeof import('@/app/api/settings/route')['GET'];
let putSettingsRoute: typeof import('@/app/api/settings/route')['PUT'];

describe('Discoseerr M1-M4 integration', () => {
  beforeAll(async () => {
    await fs.rm(dbPath, { force: true }).catch(() => {});
    resetLidarrState();

    // 1. Mock plex.tv
    const tv = await startServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'POST' && u.pathname === '/api/v2/pins') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 5001, code: 'ABCD' }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/v2/pins/5001') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 5001, authToken: 'token-admin', expiresAt: null }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/users/account.json') {
        const token = req.headers['x-plex-token'];
        const accounts: Record<string, unknown> = {
          'token-admin': {
            id: 1001,
            username: 'ZachAdmin',
            email: 'zach@example.com',
            thumb: 'https://plex.tv/admin.png',
          },
          'token-family': {
            id: 2002,
            username: 'FamilyMember',
            email: 'family@example.com',
            thumb: 'https://plex.tv/family.png',
          },
          'token-unshared': {
            id: 4004,
            username: 'UnsharedUser',
            email: 'unshared@example.com',
            thumb: null,
          },
          'token-stranger': {
            id: 3003,
            username: 'Stranger',
            email: 'stranger@example.com',
            thumb: null,
          },
        };
        const acc = typeof token === 'string' ? accounts[token] : undefined;
        if (!acc) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ user: acc }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/users') {
        if (req.headers['x-plex-token'] !== 'token-admin') {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer size="2">
  <User id="2002" title="FamilyMember" username="FamilyMember" email="family@example.com">
    <Server id="1" machineIdentifier="${MACHINE_ID}" name="Zach-Plex" owned="0" />
  </User>
  <User id="4004" title="UnsharedUser" username="UnsharedUser" email="unshared@example.com">
    <Server id="2" machineIdentifier="wrong-machine-id-999" name="OtherPlex" owned="0" />
  </User>
</MediaContainer>`);
        return;
      }
      res.writeHead(404).end();
    });
    plexTvServer = tv.server;
    process.env.PLEX_TV_BASE_URL = tv.baseUrl;

    // 2. Mock local Plex Media Server (/identity)
    const pms = await startServer((req, res) => {
      if (req.url === '/identity') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><MediaContainer size="0" machineIdentifier="${MACHINE_ID}" version="1.43.6.test"></MediaContainer>`
        );
        return;
      }
      res.writeHead(404).end();
    });
    plexMediaServer = pms.server;
    process.env.PLEX_URL = pms.baseUrl;

    // 3. Mock Lidarr 3.1.6
    const lid = await startServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const body = await readJsonBody(req);
      const query: Record<string, string> = {};
      u.searchParams.forEach((v, k) => {
        if (k !== 'apikey') query[k] = v;
      });
      lidarrCalls.push({ method: req.method || 'GET', path: u.pathname, query, body });

      if (req.headers['x-api-key'] !== 'test-lidarr-key') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'Unauthorized' }));
        return;
      }

      if (u.pathname === '/api/v1/system/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ appName: 'Lidarr', version: '3.1.6.5079' }));
        return;
      }
      if (u.pathname === '/api/v1/qualityprofile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify([
            { id: 1, name: 'Lossless' },
            { id: 2, name: 'MP3-320' },
          ])
        );
        return;
      }
      if (u.pathname === '/api/v1/metadataprofile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([{ id: 1, name: 'Standard' }]));
        return;
      }
      if (u.pathname === '/api/v1/rootfolder') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([{ id: 1, path: '/music', accessible: true }]));
        return;
      }
      if (u.pathname === '/api/v1/artist/lookup') {
        const term = (u.searchParams.get('term') || '').toLowerCase();
        const matches = term.startsWith('lidarr:')
          ? catalogArtists.filter(
              (a) => a.foreignArtistId.toLowerCase() === term.slice(7)
            )
          : catalogArtists.filter((a) =>
              a.artistName.toLowerCase().includes(term)
            );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(matches));
        return;
      }
      if (u.pathname === '/api/v1/album/lookup') {
        const term = (u.searchParams.get('term') || '').toLowerCase();
        const matches = term.startsWith('lidarr:')
          ? catalogAlbums.filter(
              (a) => a.foreignAlbumId.toLowerCase() === term.slice(7)
            )
          : catalogAlbums.filter(
              (a) =>
                a.title.toLowerCase().includes(term) ||
                (a.artist?.artistName.toLowerCase().includes(term) ?? false)
            );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(matches));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/v1/artist') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(libraryArtists));
        return;
      }
      if (req.method === 'GET' && /^\/api\/v1\/artist\/\d+$/.test(u.pathname)) {
        const id = Number(u.pathname.split('/').pop());
        const found = libraryArtists.find((a) => a.id === id);
        if (!found) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(found));
        return;
      }
      if (req.method === 'PUT' && /^\/api\/v1\/artist\/\d+$/.test(u.pathname)) {
        const id = Number(u.pathname.split('/').pop());
        const payload = body as { monitored?: boolean; qualityProfileId?: number };
        const found = libraryArtists.find((a) => a.id === id);
        if (!found) {
          res.writeHead(404).end();
          return;
        }
        if (typeof payload?.monitored === 'boolean') {
          found.monitored = payload.monitored;
        }
        if (typeof payload?.qualityProfileId === 'number') {
          found.qualityProfileId = payload.qualityProfileId;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(found));
        return;
      }
      if (req.method === 'POST' && u.pathname === '/api/v1/artist') {
        if (failNextAddArtist) {
          failNextAddArtist = false;
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'Simulated Lidarr failure' }));
          return;
        }
        const payload = body as {
          foreignArtistId: string;
          monitored: boolean;
          addOptions?: { monitor?: string; albumsToMonitor?: string[] };
        };
        const cat = catalogArtists.find(
          (a) => a.foreignArtistId === payload.foreignArtistId
        );
        const newId = nextLidarrArtistId++;
        const createdArtist: MockArtist = {
          id: newId,
          artistName: cat?.artistName ?? 'Artist',
          foreignArtistId: payload.foreignArtistId,
          overview: cat?.overview ?? '',
          disambiguation: cat?.disambiguation ?? '',
          genres: cat?.genres ?? [],
          monitored: payload.monitored,
          images: cat?.images ?? [],
          statistics: { albumCount: cat?.albums?.length ?? 0, trackCount: 10, trackFileCount: 0 },
        };
        libraryArtists.push(createdArtist);

        const toMonitor = new Set(payload.addOptions?.albumsToMonitor ?? []);
        const monitorAll = payload.addOptions?.monitor === 'all';
        for (const alb of cat?.albums ?? []) {
          libraryAlbums.push({
            ...alb,
            id: nextLidarrAlbumId++,
            artistId: newId,
            monitored: monitorAll || toMonitor.has(alb.foreignAlbumId),
            statistics: { trackCount: 10, trackFileCount: 0 },
            artist: createdArtist,
          });
        }
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify(createdArtist));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/v1/album') {
        const artistId = u.searchParams.get('artistId');
        const foreignAlbumId = u.searchParams.get('foreignAlbumId');
        let result = libraryAlbums;
        if (artistId) {
          result = result.filter((a) => a.artistId === Number(artistId));
        }
        if (foreignAlbumId) {
          result = result.filter((a) => a.foreignAlbumId === foreignAlbumId);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }
      if (req.method === 'POST' && u.pathname === '/api/v1/album') {
        // Lidarr AddAlbum: metadata is resolved from the nested artist + the
        // MBz release-group id; returns the created album resource.
        const payload = body as {
          foreignAlbumId: string;
          title: string;
          monitored?: boolean;
          artist?: { foreignArtistId?: string };
        };
        const targetArtist =
          libraryArtists.find((a) => a.foreignArtistId === payload.artist?.foreignArtistId) ??
          null;
        const cat = catalogAlbums.find((a) => a.foreignAlbumId === payload.foreignAlbumId);
        const createdAlbum: MockAlbum = {
          id: nextLidarrAlbumId++,
          artistId: targetArtist?.id,
          title: payload.title ?? cat?.title ?? 'Album',
          foreignAlbumId: payload.foreignAlbumId,
          albumType: cat?.albumType ?? 'Album',
          releaseDate: cat?.releaseDate ?? '1998-01-01T00:00:00Z',
          monitored: payload.monitored ?? true,
          images: cat?.images ?? [],
          statistics: { trackCount: 16, trackFileCount: 0 },
          artist: targetArtist ?? undefined,
        };
        libraryAlbums.push(createdAlbum);
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify(createdAlbum));
        return;
      }
      if (req.method === 'PUT' && u.pathname === '/api/v1/album/monitor') {
        const payload = body as { albumIds: number[]; monitored: boolean };
        for (const alb of libraryAlbums) {
          if (alb.id && payload.albumIds.includes(alb.id)) {
            alb.monitored = payload.monitored;
          }
        }
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (req.method === 'POST' && u.pathname === '/api/v1/command') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 1, name: (body as { name?: string })?.name }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/v1/queue') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            page: 1,
            pageSize: 100,
            totalRecords: queueRecords.length,
            records: queueRecords,
          })
        );
        return;
      }
      if (req.method === 'GET' && u.pathname === '/MediaCover/42/poster.jpg') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!DOCTYPE html><html><body>Lidarr SPA</body></html>');
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/v1/mediacover/artist/42/poster.jpg') {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(Buffer.from('FAKEJPEGDATA'));
        return;
      }

      res.writeHead(404).end();
    });
    lidarrServer = lid.server;
    process.env.LIDARR_URL = lid.baseUrl;
    process.env.LIDARR_API_KEY = 'test-lidarr-key';

    // Load app modules after env configuration
    ({ prisma, ensureDbInitialized } = await import('@/lib/db'));
    ({ updateSettings, clearSettingsCache } = await import('@/lib/settings'));
    ({ clearLidarrCache } = await import('@/lib/lidarr/client'));
    ({ extractCoverUrl } = await import('@/lib/lidarr/cover'));
    ({ pollApprovedRequests } = await import('@/lib/scheduler/poller'));

    ({ GET: getStatusRoute } = await import('@/app/api/status/route'));

    ({ POST: postPin } = await import('@/app/api/auth/pin/route'));
    ({ GET: getPinStatus } = await import('@/app/api/auth/pin/[id]/route'));
    ({ POST: postPlexLogin } = await import('@/app/api/auth/plex/route'));
    ({ POST: postLogout } = await import('@/app/api/auth/logout/route'));
    ({ GET: getMe } = await import('@/app/api/auth/me/route'));

    ({ GET: getSearch } = await import('@/app/api/search/route'));
    ({ GET: getArtist } = await import('@/app/api/artist/[mbzId]/route'));
    ({ GET: getAlbum } = await import('@/app/api/album/[mbzId]/route'));
    ({ GET: getImage } = await import('@/app/api/image/lidarr/route'));
    ({ POST: postRequest } = await import('@/app/api/request/route'));
    ({ GET: getRequests } = await import('@/app/api/requests/route'));
    ({ POST: postDecide } = await import('@/app/api/request/[id]/decide/route'));
    ({ GET: getNotifications, POST: postNotifications } = await import(
      '@/app/api/notifications/route'
    ));
    ({ GET: getSettingsRoute, PUT: putSettingsRoute } = await import(
      '@/app/api/settings/route'
    ));

    await ensureDbInitialized();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    plexTvServer?.close();
    plexMediaServer?.close();
    lidarrServer?.close();
    await fs.rm(dbPath, { force: true }).catch(() => {});
  });

  beforeEach(async () => {
    activeJar = createCookieJar();
    resetLidarrState();
    clearLidarrCache();
    clearSettingsCache();

    await prisma.notification.deleteMany();
    await prisma.request.deleteMany();
    await prisma.album.deleteMany();
    await prisma.artist.deleteMany();
    await prisma.user.deleteMany();
    await prisma.setting.deleteMany();
  });

  it('M1: handles PIN flow with single clientId, first-user ADMIN, XML share check, newPlexLogin gate, and logout', async () => {
    const pinRes = await postPin(jsonRequest('http://localhost:3600/api/auth/pin', 'POST'));
    expect(pinRes.status).toBe(200);
    const pinJson = (await pinRes.json()) as {
      id: number;
      code: string;
      clientId: string;
      authUrl: string;
    };
    expect(pinJson.clientId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(pinJson.authUrl).toContain(encodeURIComponent(pinJson.clientId));

    const pollRes = await getPinStatus(
      new NextRequest('http://localhost:3600/api/auth/pin/5001'),
      { params: Promise.resolve({ id: '5001' }) }
    );
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as { authToken: string | null };
    expect(pollJson.authToken).toBe('token-admin');

    // First user becomes ADMIN
    const adminLogin = await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );
    expect(adminLogin.status).toBe(200);
    const adminBody = (await adminLogin.json()) as {
      user: { role: string; plexUsername: string; plexToken?: string };
    };
    expect(adminBody.user.role).toBe('ADMIN');
    expect(adminBody.user.plexToken).toBeUndefined();
    expect(activeJar.get('discoseerr_session')).toBeDefined();

    // /api/auth/me works for admin
    const meRes = await getMe();
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      user: { role: string; plexToken?: string };
    };
    expect(meJson.user.role).toBe('ADMIN');
    expect(meJson.user.plexToken).toBeUndefined();

    // Unshared user (wrong machineId) -> 403
    activeJar = createCookieJar();
    const unsharedRes = await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-unshared',
      })
    );
    expect(unsharedRes.status).toBe(403);

    // Stranger not in /api/users -> 403
    const strangerRes = await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-stranger',
      })
    );
    expect(strangerRes.status).toBe(403);

    // Unimported shared user blocked when newPlexLogin = false
    await updateSettings({ newPlexLogin: false });
    const blockedNew = await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-family',
      })
    );
    expect(blockedNew.status).toBe(403);

    // Shared family user allowed when newPlexLogin = true
    await updateSettings({ newPlexLogin: true });
    const familyLogin = await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-family',
      })
    );
    expect(familyLogin.status).toBe(200);
    const familyBody = (await familyLogin.json()) as { user: { role: string } };
    expect(familyBody.user.role).toBe('USER');

    // Logout clears session
    await postLogout();
    const afterLogout = await getMe();
    expect(afterLogout.status).toBe(401);
  });

  it('M2: searches via Lidarr with 10m cache, computes artist/album availability, and proxies MediaCover safely', async () => {
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );

    const s1 = await getSearch(
      new NextRequest('http://localhost:3600/api/search?term=daft')
    );
    expect(s1.status).toBe(200);
    const s1Json = (await s1.json()) as {
      artists: Array<{ foreignArtistId: string; availability: string }>;
      albums: Array<{ foreignAlbumId: string; availability: string }>;
    };
    expect(s1Json.artists.length).toBe(1);
    expect(s1Json.artists[0].availability).toBe('PARTIAL');
    expect(s1Json.albums.length).toBe(2);

    const lookupCountAfterFirst = lidarrCalls.filter((c) =>
      c.path.endsWith('/lookup')
    ).length;

    const s2 = await getSearch(
      new NextRequest('http://localhost:3600/api/search?term=daft')
    );
    expect(s2.status).toBe(200);
    const lookupCountAfterSecond = lidarrCalls.filter((c) =>
      c.path.endsWith('/lookup')
    ).length;
    expect(lookupCountAfterSecond).toBe(lookupCountAfterFirst);

    // Artist detail page API
    const artistRes = await getArtist(
      new NextRequest(`http://localhost:3600/api/artist/${MBZ_DAFT_PUNK}`),
      { params: Promise.resolve({ mbzId: MBZ_DAFT_PUNK }) }
    );
    expect(artistRes.status).toBe(200);
    const artistJson = (await artistRes.json()) as {
      artist: { availability: string };
      albums: Array<{ foreignAlbumId: string; availability: string }>;
    };
    expect(artistJson.artist.availability).toBe('PARTIAL');
    const discovery = artistJson.albums.find((a) => a.foreignAlbumId === MBZ_DISCOVERY);
    const ram = artistJson.albums.find((a) => a.foreignAlbumId === MBZ_RAM);
    expect(discovery?.availability).toBe('AVAILABLE');
    expect(ram?.availability).toBe('NONE');

    // Album detail API
    const albumRes = await getAlbum(
      new NextRequest(`http://localhost:3600/api/album/${MBZ_DISCOVERY}`),
      { params: Promise.resolve({ mbzId: MBZ_DISCOVERY }) }
    );
    expect(albumRes.status).toBe(200);
    const albumJson = (await albumRes.json()) as { album: { availability: string } };
    expect(albumJson.album.availability).toBe('AVAILABLE');

    // Image proxy security + pass-through
    const badImg = await getImage(
      new NextRequest('http://localhost:3600/api/image/lidarr?path=/../etc/passwd')
    );
    expect(badImg.status).toBe(400);

    const okImg = await getImage(
      new NextRequest(
        'http://localhost:3600/api/image/lidarr?path=/MediaCover/42/poster.jpg?lastWrite=123'
      )
    );
    expect(okImg.status).toBe(200);
    expect(okImg.headers.get('content-type')).toBe('image/jpeg');
    expect(await okImg.text()).toBe('FAKEJPEGDATA');
  });

  it('M3: pushes all 3 Lidarr request paths, enforces rolling quota (admin bypass), and captures FAILED push errors', async () => {
    const adminJar = createCookieJar();
    activeJar = adminJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );
    await updateSettings({ quotaLimit: 2, quotaDays: 7, autoApprove: true });

    const familyJar = createCookieJar();
    activeJar = familyJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-family',
      })
    );

    // Path 1: ARTIST (new to Lidarr)
    const req1 = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ARTIST',
        foreignArtistId: MBZ_RADIOHEAD,
      })
    );
    expect(req1.status).toBe(201);
    const req1Json = (await req1.json()) as {
      request: { status: string };
      quota: { used: number; remaining: number };
    };
    expect(req1Json.request.status).toBe('APPROVED');
    expect(req1Json.quota.used).toBe(1);
    const addArtistCall1 = lidarrCalls.find(
      (c) => c.method === 'POST' && c.path === '/api/v1/artist'
    );
    expect((addArtistCall1?.body as { addOptions?: { monitor?: string } })?.addOptions?.monitor).toBe(
      'all'
    );

    // Path 3: ALBUM on existing artist (Daft Punk -> RAM)
    const req2 = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_DAFT_PUNK,
        foreignAlbumId: MBZ_RAM,
      })
    );
    expect(req2.status).toBe(201);
    const monitorCall = lidarrCalls.find(
      (c) => c.method === 'PUT' && c.path === '/api/v1/album/monitor'
    );
    expect(monitorCall?.body).toEqual({ albumIds: [102], monitored: true });
    const searchCmd = lidarrCalls.find(
      (c) => c.method === 'POST' && c.path === '/api/v1/command'
    );
    expect(searchCmd?.body).toEqual({ name: 'AlbumSearch', albumIds: [102] });

    // Quota exceeded (limit=2) for family user -> 429
    const reqOverQuota = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_M83,
        foreignAlbumId: MBZ_HURRY_UP,
      })
    );
    expect(reqOverQuota.status).toBe(429);

    // Admin bypasses quota + Path 2: ALBUM with new artist (M83)
    activeJar = adminJar;
    const reqAdmin = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_M83,
        foreignAlbumId: MBZ_HURRY_UP,
      })
    );
    expect(reqAdmin.status).toBe(201);
    const reqAdminJson = (await reqAdmin.json()) as {
      request: { status: string };
      quota: { bypass: boolean };
    };
    expect(reqAdminJson.request.status).toBe('APPROVED');
    expect(reqAdminJson.quota.bypass).toBe(true);
    const addM83Call = lidarrCalls
      .filter((c) => c.method === 'POST' && c.path === '/api/v1/artist')
      .pop();
    expect(
      (addM83Call?.body as { addOptions?: { monitor?: string; albumsToMonitor?: string[] } })
        ?.addOptions
    ).toMatchObject({
      monitor: 'none',
      albumsToMonitor: [MBZ_HURRY_UP],
    });

    // Simulated Lidarr 500 -> FAILED request + Admin notification
    libraryArtists = libraryArtists.filter((a) => a.foreignArtistId !== MBZ_M83);
    libraryAlbums = libraryAlbums.filter((a) => a.foreignAlbumId !== MBZ_HURRY_UP);
    await prisma.request.deleteMany({
      where: { album: { foreignAlbumId: MBZ_HURRY_UP } },
    });
    failNextAddArtist = true;
    const reqFail = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_M83,
        foreignAlbumId: MBZ_HURRY_UP,
      })
    );
    expect(reqFail.status).toBe(201);
    const reqFailJson = (await reqFail.json()) as {
      request: { id: number; status: string; error: string | null };
    };
    expect(reqFailJson.request.status).toBe('FAILED');
    expect(reqFailJson.request.error).toContain('Simulated Lidarr failure');

    const adminNotifs = await getNotifications();
    const adminNotifsJson = (await adminNotifs.json()) as {
      notifications: Array<{ message: string }>;
      unreadCount: number;
    };
    expect(adminNotifsJson.unreadCount).toBeGreaterThan(0);
    expect(adminNotifsJson.notifications[0].message).toContain('Lidarr push failed');

    // Requesting full ARTIST on a PARTIAL existing library artist (Daft Punk) succeeds
    const reqPartialArtist = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ARTIST',
        foreignArtistId: MBZ_DAFT_PUNK,
      })
    );
    expect(reqPartialArtist.status).toBe(201);
    const reqPartialJson = (await reqPartialArtist.json()) as {
      request: { status: string };
    };
    expect(reqPartialJson.request.status).toBe('APPROVED');
    const artistSearchCmd = lidarrCalls.find(
      (c) =>
        c.method === 'POST' &&
        c.path === '/api/v1/command' &&
        (c.body as { name?: string })?.name === 'ArtistSearch'
    );
    expect(artistSearchCmd?.body).toEqual({ name: 'ArtistSearch', artistId: 42 });
  });

  it('M3b: album missing from an existing artist (Various Artists compilation) is added via POST /api/v1/album', async () => {
    const adminJar = createCookieJar();
    activeJar = adminJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );
    await updateSettings({ quotaLimit: 10, quotaDays: 7, autoApprove: true });

    const familyJar = createCookieJar();
    activeJar = familyJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-family',
      })
    );

    // VA is already in the Lidarr library; the requested compilation is NOT
    // enumerated under it — Lidarr only lists explicitly added VA releases,
    // so a refresh can never surface it.
    const reqRes = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_VARIOUS_ARTISTS,
        foreignAlbumId: MBZ_INDUSTRIAL_STRENGTH,
      })
    );
    expect(reqRes.status).toBe(201);
    const reqJson = (await reqRes.json()) as {
      request: { status: string; error: string | null };
    };
    expect(reqJson.request.status).toBe('APPROVED');
    expect(reqJson.request.error).toBeNull();

    // Engine refreshed the artist, found nothing, then added the album.
    const refreshCmd = lidarrCalls.find(
      (c) =>
        c.method === 'POST' &&
        c.path === '/api/v1/command' &&
        (c.body as { name?: string; artistId?: number })?.name === 'RefreshArtist' &&
        (c.body as { artistId?: number })?.artistId === 77
    );
    expect(refreshCmd).toBeDefined();

    const addAlbumCall = lidarrCalls.find(
      (c) => c.method === 'POST' && c.path === '/api/v1/album'
    );
    expect(addAlbumCall?.body).toMatchObject({
      foreignAlbumId: MBZ_INDUSTRIAL_STRENGTH,
      monitored: true,
      artist: {
        foreignArtistId: MBZ_VARIOUS_ARTISTS,
        qualityProfileId: 1,
        metadataProfileId: 1,
        rootFolderPath: '/music',
      },
      addOptions: { searchForNewAlbum: true },
    });

    // The created album (id 500) is explicitly monitored...
    const monitorCall = lidarrCalls.find(
      (c) =>
        c.method === 'PUT' &&
        c.path === '/api/v1/album/monitor' &&
        (c.body as { albumIds?: number[] })?.albumIds?.[0] === 500
    );
    expect(monitorCall?.body).toEqual({ albumIds: [500], monitored: true });

    // ...but no duplicate AlbumSearch command is queued: the search already
    // rides on addAlbum's addOptions.searchForNewAlbum.
    const dupSearch = lidarrCalls.find(
      (c) =>
        c.method === 'POST' &&
        c.path === '/api/v1/command' &&
        (c.body as { name?: string; albumIds?: number[] })?.name === 'AlbumSearch' &&
        (c.body as { albumIds?: number[] })?.albumIds?.includes(500)
    );
    expect(dupSearch).toBeUndefined();
  });

  it('M3c: requester-chosen quality profile is validated, persisted, and honored on push', async () => {
    const adminJar = createCookieJar();
    activeJar = adminJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );
    await updateSettings({ quotaLimit: 10, quotaDays: 7, autoApprove: true });

    // Unknown profile ids are rejected before anything is written
    const badRes = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_M83,
        foreignAlbumId: MBZ_HURRY_UP,
        qualityProfileId: 99,
      })
    );
    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { error?: string };
    expect(badJson.error).toContain('quality profile');

    // New-artist album request carrying a chosen profile: the addArtist
    // payload must use the chosen profile, not the app default.
    const res = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_M83,
        foreignAlbumId: MBZ_HURRY_UP,
        qualityProfileId: 2,
      })
    );
    expect(res.status).toBe(201);
    const reqJson = (await res.json()) as {
      request: {
        status: string;
        qualityProfileId: number | null;
        error: string | null;
      };
    };
    expect(reqJson.request.status).toBe('APPROVED');
    expect(reqJson.request.qualityProfileId).toBe(2);

    const addArtistCall = lidarrCalls.find(
      (c) => c.method === 'POST' && c.path === '/api/v1/artist'
    );
    expect(addArtistCall?.body).toMatchObject({ qualityProfileId: 2 });

    // Requesting an artist that already exists at a different profile syncs
    // the chosen profile onto the Lidarr artist (quality profiles are
    // artist-scoped in Lidarr — honoring the choice means updating the
    // artist resource).
    const artistRes = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ARTIST',
        foreignArtistId: MBZ_DAFT_PUNK,
        qualityProfileId: 2,
      })
    );
    expect(artistRes.status).toBe(201);

    const putArtist = lidarrCalls.find(
      (c) => c.method === 'PUT' && c.path === '/api/v1/artist/42'
    );
    expect(putArtist?.body).toMatchObject({ qualityProfileId: 2, monitored: true });
  });

  it('M3d: PENDING request remembers its quality profile until admin approval', async () => {
    const adminJar = createCookieJar();
    activeJar = adminJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );
    await updateSettings({ quotaLimit: 10, quotaDays: 7, autoApprove: false });

    const familyJar = createCookieJar();
    activeJar = familyJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-family',
      })
    );

    // Without auto-approve the request is PENDING: nothing is pushed yet
    const res = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ARTIST',
        foreignArtistId: MBZ_DAFT_PUNK,
        qualityProfileId: 2,
      })
    );
    expect(res.status).toBe(201);
    const reqJson = (await res.json()) as {
      request: { id: number; status: string; qualityProfileId: number | null };
    };
    expect(reqJson.request.status).toBe('PENDING');
    expect(reqJson.request.qualityProfileId).toBe(2);
    expect(
      lidarrCalls.filter(
        (c) => c.method === 'PUT' && c.path.startsWith('/api/v1/artist/')
      ).length
    ).toBe(0);

    // Approval days later still honors the stored profile choice
    activeJar = adminJar;
    const decideRes = await postDecide(
      jsonRequest(
        `http://localhost:3600/api/request/${reqJson.request.id}/decide`,
        'POST',
        { action: 'approve' }
      ),
      { params: Promise.resolve({ id: String(reqJson.request.id) }) }
    );
    expect(decideRes.status).toBe(200);

    const putArtist = lidarrCalls.find(
      (c) => c.method === 'PUT' && c.path === '/api/v1/artist/42'
    );
    expect(putArtist?.body).toMatchObject({ qualityProfileId: 2 });
  });

  it('M4: polls Lidarr to COMPLETED, manages notifications, admin approve/decline, and preserves masked settings', async () => {
    const adminJar = createCookieJar();
    activeJar = adminJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-admin',
      })
    );

    const familyJar = createCookieJar();
    activeJar = familyJar;
    await postPlexLogin(
      jsonRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'token-family',
      })
    );

    // Create APPROVED request for Daft Punk -> RAM
    const createdRes = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ALBUM',
        foreignArtistId: MBZ_DAFT_PUNK,
        foreignAlbumId: MBZ_RAM,
      })
    );
    const created = (await createdRes.json()) as { request: { id: number } };

    // While album 102 is still in queue, poll leaves it APPROVED and GET /api/requests shows live ALBUM progress
    queueRecords = [
      {
        id: 9001,
        artistId: 42,
        albumId: 102,
        status: 'downloading',
        trackedDownloadState: 'downloading',
        sizeleft: 120_000_000,
      },
    ];
    const ramAlb = libraryAlbums.find((a) => a.id === 102)!;
    ramAlb.statistics = { trackCount: 13, trackFileCount: 5 };

    const progressRes = await getRequests(
      new NextRequest('http://localhost:3600/api/requests')
    );
    const progressJson = (await progressRes.json()) as {
      requests: Array<{
        id: number;
        progress: {
          trackCount: number;
          trackFileCount: number;
          percent: number;
          downloading: number;
          queuedBytesLeft: number | null;
        } | null;
      }>;
    };
    const activeRow = progressJson.requests.find((r) => r.id === created.request.id);
    expect(activeRow?.progress).toEqual({
      trackCount: 13,
      trackFileCount: 5,
      percent: 38,
      albumCount: null,
      downloading: 1,
      queuedBytesLeft: 120_000_000,
    });

    const poll1 = await pollApprovedRequests();
    expect(poll1.completed).toBe(0);

    // Simulate download imported + still seeding in qBittorrent queue (status: completed, trackedDownloadState: imported)
    queueRecords = [
      {
        id: 9001,
        artistId: 42,
        albumId: 102,
        status: 'completed',
        trackedDownloadState: 'imported',
        sizeleft: 0,
      },
    ];
    ramAlb.statistics = { trackCount: 13, trackFileCount: 13 };

    const poll2 = await pollApprovedRequests();
    expect(poll2.completed).toBe(1);

    // Verify Request flipped to COMPLETED and user received notification
    const reqList = await getRequests(
      new NextRequest('http://localhost:3600/api/requests')
    );
    const reqListJson = (await reqList.json()) as {
      requests: Array<{ id: number; status: string }>;
    };
    expect(reqListJson.requests.find((r) => r.id === created.request.id)?.status).toBe(
      'COMPLETED'
    );

    const userNotifs = await getNotifications();
    const userNotifsJson = (await userNotifs.json()) as {
      unreadCount: number;
      notifications: Array<{ type: string }>;
    };
    expect(userNotifsJson.unreadCount).toBe(1);
    expect(userNotifsJson.notifications[0].type).toBe('COMPLETED');

    await postNotifications(
      jsonRequest('http://localhost:3600/api/notifications', 'POST', { all: true })
    );
    const afterRead = await (await getNotifications()).json();
    expect((afterRead as { unreadCount: number }).unreadCount).toBe(0);

    // Admin manual approval & decline flow
    activeJar = adminJar;
    await updateSettings({ autoApprove: false });
    activeJar = familyJar;
    const pendingRes = await postRequest(
      jsonRequest('http://localhost:3600/api/request', 'POST', {
        type: 'ARTIST',
        foreignArtistId: MBZ_RADIOHEAD,
      })
    );
    const pending = (await pendingRes.json()) as {
      request: { id: number; status: string };
    };
    expect(pending.request.status).toBe('PENDING');

    activeJar = adminJar;
    const approvedRes = await postDecide(
      jsonRequest(`http://localhost:3600/api/request/${pending.request.id}/decide`, 'POST', {
        action: 'approve',
      }),
      { params: Promise.resolve({ id: String(pending.request.id) }) }
    );
    expect(approvedRes.status).toBe(200);
    const approvedJson = (await approvedRes.json()) as {
      request: { status: string };
    };
    expect(approvedJson.request.status).toBe('APPROVED');

    const declinedRes = await postDecide(
      jsonRequest(`http://localhost:3600/api/request/${pending.request.id}/decide`, 'POST', {
        action: 'decline',
      }),
      { params: Promise.resolve({ id: String(pending.request.id) }) }
    );
    expect(declinedRes.status).toBe(200);
    const declinedJson = (await declinedRes.json()) as {
      request: { status: string };
    };
    expect(declinedJson.request.status).toBe('DECLINED');

    // Settings masking & preservation check
    await putSettingsRoute(
      jsonRequest('http://localhost:3600/api/settings', 'PUT', {
        lidarrApiKey: 'super-secret-lidarr-9999',
        quotaLimit: 15,
      })
    );
    const getSet1 = await (await getSettingsRoute()).json();
    expect((getSet1 as { settings: { lidarrApiKey: string } }).settings.lidarrApiKey).toBe(
      '••••••••9999'
    );

    // Saving back masked value should preserve real secret
    await putSettingsRoute(
      jsonRequest('http://localhost:3600/api/settings', 'PUT', {
        lidarrApiKey: '••••••••9999',
        quotaLimit: 12,
      })
    );
    const storedSetting = await prisma.setting.findUnique({
      where: { key: 'lidarr.apiKey' },
    });
    expect(JSON.parse(storedSetting!.value)).toBe('super-secret-lidarr-9999');

    // extractCoverUrl local-first (?lastWrite=) vs remoteUrl fallback
    expect(
      extractCoverUrl(
        [
          {
            coverType: 'cover',
            url: '/MediaCover/Albums/101/cover.jpg?lastWrite=12345',
            remoteUrl: 'https://images.lidarr.audio/cache/cover.jpg',
          },
        ],
        ['cover']
      )
    ).toBe('/api/image/lidarr?path=%2FMediaCover%2FAlbums%2F101%2Fcover.jpg%3FlastWrite%3D12345');

    expect(
      extractCoverUrl(
        [
          {
            coverType: 'disc',
            url: '/MediaCover/Albums/101/disc.jpg',
            remoteUrl: 'https://images.lidarr.audio/cache/disc.jpg',
          },
        ],
        ['disc']
      )
    ).toBe('https://images.lidarr.audio/cache/disc.jpg');

    expect(
      extractCoverUrl(
        [
          {
            coverType: 'cover',
            url: '/MediaCoverProxy/abc/cover.jpg',
            remoteUrl: 'https://images.lidarr.audio/cache/lookup.jpg',
          },
        ],
        ['cover']
      )
    ).toBe('https://images.lidarr.audio/cache/lookup.jpg');

    // /api/status authenticated vs unauthorized Lidarr check
    await updateSettings({ lidarrApiKey: 'test-lidarr-key' });
    const statusOk = await (await getStatusRoute()).json();
    expect(statusOk.integrations).toEqual({ plex: 'reachable', lidarr: 'reachable' });
    expect(statusOk.auth).toEqual({
      plexTokenConfigured: true,
      lidarr: 'authenticated',
    });

    await updateSettings({ lidarrApiKey: 'wrong-lidarr-key' });
    const statusBad = await (await getStatusRoute()).json();
    expect(statusBad.integrations).toEqual({ plex: 'reachable', lidarr: 'unauthorized' });
    expect(statusBad.auth).toEqual({
      plexTokenConfigured: true,
      lidarr: 'unauthorized',
    });
  });
});
