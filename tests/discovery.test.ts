import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

const dbPath = `/tmp/discoseerr-disc-${process.pid}.db`;
const snapshotPath = `/tmp/discoseerr-disc-snap-${process.pid}.json`;
process.env.DATABASE_URL = `file:${dbPath}`;
process.env.LIDARR_SNAPSHOT_PATH = snapshotPath;
process.env.SESSION_SECRET = 'disc-test-session-secret-0123456789abcdef0123456789';
process.env.VITEST = '1';

const MACHINE_ID = 'disc-machine-id-123';

const MBZ_INTERPOL = '11111111-1111-4111-8111-111111111101';
const MBZ_FRANZ = '11111111-1111-4111-8111-111111111102';
const MBZ_BOWIE = '11111111-1111-4111-8111-111111111103';
const MBZ_INLIB_STROKES = '22222222-2222-4222-8222-222222222201';
const MBZ_EDITORS = '33333333-3333-4333-8333-333333333301';
const MBZ_WHITE_LIES = '33333333-3333-4333-8333-333333333302';
const MBZ_JULIAN_PLENTI = '33333333-3333-4333-8333-333333333303';
const MBZ_BLOC_PARTY = '33333333-3333-4333-8333-333333333304';
const MBZ_FOALS = '33333333-3333-4333-8333-333333333305';
const MBZ_TO_DISMISS = '33333333-3333-4333-8333-333333333306';
const MBZ_DISMISS_SIBLING = '33333333-3333-4333-8333-333333333307';
const MBZ_ELVIS_BAND = '33333333-3333-4333-8333-333333333308';
const MBZ_ELVIS_SOLO = '33333333-3333-4333-8333-333333333309';
const MBZ_KAISER_CHIEFS = '33333333-3333-4333-8333-333333333310';

interface GraphEdgeSpec {
  artist_mbid: string;
  name: string;
  comment: string | null;
  type: string;
  score: number;
}

const SIMILARITY_GRAPH: Record<string, GraphEdgeSpec[]> = {
  [MBZ_INTERPOL]: [
    { artist_mbid: MBZ_INLIB_STROKES, name: 'The Strokes', comment: 'NYC indie', type: 'Group', score: 7000 },
    { artist_mbid: MBZ_EDITORS, name: 'Editors', comment: 'UK dark post-punk', type: 'Group', score: 3000 },
    { artist_mbid: MBZ_WHITE_LIES, name: 'White Lies', comment: 'London post-punk', type: 'Group', score: 2950 },
    { artist_mbid: MBZ_BLOC_PARTY, name: 'Bloc Party', comment: 'British indie rock', type: 'Group', score: 2500 },
    { artist_mbid: MBZ_TO_DISMISS, name: 'The Chameleons', comment: 'Post-punk', type: 'Group', score: 2400 },
    { artist_mbid: MBZ_DISMISS_SIBLING, name: 'The Sound', comment: 'Coldwave post-punk', type: 'Group', score: 2300 },
    { artist_mbid: MBZ_ELVIS_BAND, name: 'Elvis Costello & The Attractions', comment: 'New wave', type: 'Group', score: 1200 },
    { artist_mbid: MBZ_ELVIS_SOLO, name: 'Elvis Costello', comment: 'Singer-songwriter', type: 'Person', score: 1100 },
  ],
  [MBZ_FRANZ]: [
    { artist_mbid: MBZ_EDITORS, name: 'Editors', comment: 'UK dark post-punk', type: 'Group', score: 3000 },
    { artist_mbid: MBZ_KAISER_CHIEFS, name: 'Kaiser Chiefs', comment: 'Leeds indie rock', type: 'Group', score: 2600 },
    { artist_mbid: MBZ_BLOC_PARTY, name: 'Bloc Party', comment: 'British indie rock', type: 'Group', score: 1500 },
  ],
  [MBZ_BOWIE]: [
    { artist_mbid: MBZ_EDITORS, name: 'Editors', comment: 'UK dark post-punk', type: 'Group', score: 2000 },
  ],
  [MBZ_INLIB_STROKES]: [
    { artist_mbid: MBZ_JULIAN_PLENTI, name: 'Julian Plenti', comment: 'Paul Banks solo', type: 'Person', score: 6500 },
    { artist_mbid: MBZ_INTERPOL, name: 'Interpol', comment: 'NYC post-punk', type: 'Group', score: 6000 },
  ],
  [MBZ_BLOC_PARTY]: [
    { artist_mbid: MBZ_FOALS, name: 'Foals', comment: 'Math-indie rock', type: 'Group', score: 9500 },
  ],
  [MBZ_TO_DISMISS]: [
    { artist_mbid: MBZ_DISMISS_SIBLING, name: 'The Sound', comment: 'Coldwave post-punk', type: 'Group', score: 8500 },
  ],
};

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

function makeReq(url: string, method = 'GET', body?: unknown, origin?: string): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: origin ?? new URL(url).origin,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

let plexTvServer: http.Server;
let plexMediaServer: http.Server;
let lidarrServer: http.Server;
let listenBrainzServer: http.Server;
let deezerServer: http.Server;

const listenBrainzBatchCalls: string[][] = [];
let customHistoryMetadata: Array<Record<string, unknown>> | null = null;

let prisma: typeof import('@/lib/db')['prisma'];
let ensureDbInitialized: typeof import('@/lib/db')['ensureDbInitialized'];
let updateSettings: typeof import('@/lib/settings')['updateSettings'];
let clearSettingsCache: typeof import('@/lib/settings')['clearSettingsCache'];
let clearLidarrCache: typeof import('@/lib/lidarr/client')['clearLidarrCache'];
let clearPlexHistoryCache: typeof import('@/lib/discovery/plex-history')['clearPlexHistoryCache'];
let playRecencyWeight: typeof import('@/lib/discovery/plex-history')['playRecencyWeight'];
let artistFreshnessMultiplier: typeof import('@/lib/discovery/plex-history')['artistFreshnessMultiplier'];
let clearDeezerPreviewCache: typeof import('@/lib/discovery/deezer')['clearDeezerPreviewCache'];
let invalidateUserDiscoveryCache: typeof import('@/lib/discovery/engine')['invalidateUserDiscoveryCache'];
let seedRecencyDecay: typeof import('@/lib/discovery/engine')['seedRecencyDecay'];

let postPlexLogin: typeof import('@/app/api/auth/plex/route')['POST'];
let getDiscover: typeof import('@/app/api/discover/route')['GET'];
let postFeedback: typeof import('@/app/api/discover/feedback/route')['POST'];
let deleteFeedback: typeof import('@/app/api/discover/feedback/route')['DELETE'];
let getPreview: typeof import('@/app/api/discover/preview/route')['GET'];
let getArtistSimilar: typeof import('@/app/api/artist/[mbzId]/similar/route')['GET'];

describe('Markov Discovery Engine, Plex History Seeding & Deezer Previews', () => {
  beforeAll(async () => {
    await fs.rm(dbPath, { force: true }).catch(() => {});
    await fs.rm(snapshotPath, { force: true }).catch(() => {});

    // 1. Mock plex.tv
    const tv = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && u.pathname === '/users/account.json') {
        const token = req.headers['x-plex-token'];
        if (token === 'token-owner') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              user: { id: 1001, username: 'woofleek', email: 'owner@example.com', thumb: null },
            })
          );
          return;
        }
        if (token === 'token-listener') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              user: { id: 5171199, username: 'FamilyListener', email: 'fam@example.com', thumb: null },
            })
          );
          return;
        }
        res.writeHead(401).end();
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/users') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer size="1">
  <User id="5171199" title="FamilyListener" username="FamilyListener" email="fam@example.com">
    <Server id="1" machineIdentifier="${MACHINE_ID}" name="HomePlex" owned="0" />
  </User>
</MediaContainer>`);
        return;
      }
      res.writeHead(404).end();
    });
    plexTvServer = tv.server;
    process.env.PLEX_TV_BASE_URL = tv.baseUrl;

    // 2. Mock local Plex Media Server
    const pms = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/identity') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><MediaContainer size="0" machineIdentifier="${MACHINE_ID}" version="1.44.0"></MediaContainer>`
        );
        return;
      }
      if (u.pathname === '/library/sections') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            MediaContainer: { Directory: [{ key: '3', title: 'Music', type: 'artist' }] },
          })
        );
        return;
      }
      if (u.pathname === '/accounts') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            MediaContainer: {
              Account: [
                { id: 1, name: 'woofleek' },
                { id: 5171199, name: 'FamilyListener' },
              ],
            },
          })
        );
        return;
      }
      if (u.pathname === '/library/sections/3/all') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            MediaContainer: {
              Metadata: [
                {
                  ratingKey: '902',
                  title: 'David Bowie',
                  viewCount: 140,
                  Guid: [{ id: `mbid://${MBZ_BOWIE}` }],
                },
                {
                  ratingKey: '903',
                  title: 'The Strokes',
                  viewCount: 95,
                  Guid: [{ id: `mbid://${MBZ_INLIB_STROKES}` }],
                },
              ],
            },
          })
        );
        return;
      }
      if (u.pathname === '/status/sessions/history/all') {
        const accountId = u.searchParams.get('accountID');
        if (accountId === '5171199') {
          const rows =
            customHistoryMetadata ??
            Array.from({ length: 6 }, (_, i) => ({
              type: 'track',
              title: `Obstacle ${i + 1}`,
              grandparentTitle: 'Interpol',
              grandparentKey: '/library/metadata/901',
              accountID: 5171199,
              viewedAt: 1765000000 - i * 200,
            }));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ MediaContainer: { Metadata: rows } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ MediaContainer: { Metadata: [] } }));
        return;
      }
      if (u.pathname.startsWith('/library/metadata/')) {
        const rawIds = u.pathname.slice('/library/metadata/'.length).split(',');
        const catalogMeta: Record<string, { ratingKey: string; title: string; Guid: Array<{ id: string }> }> = {
          '901': { ratingKey: '901', title: 'Interpol', Guid: [{ id: `mbid://${MBZ_INTERPOL}` }] },
          '904': { ratingKey: '904', title: 'Franz Ferdinand', Guid: [{ id: `mbid://${MBZ_FRANZ}` }] },
        };
        const found = rawIds.map((id) => catalogMeta[id]).filter(Boolean);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ MediaContainer: { Metadata: found } }));
        return;
      }
      res.writeHead(404).end();
    });
    plexMediaServer = pms.server;
    process.env.PLEX_URL = pms.baseUrl;

    // 3. Mock Lidarr (contains Interpol, Franz Ferdinand, David Bowie, and bridge The Strokes)
    const lid = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/api/v1/artist') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 1,
              artistName: 'Interpol',
              foreignArtistId: MBZ_INTERPOL,
              monitored: true,
              images: [],
              statistics: { trackCount: 50, trackFileCount: 50 },
            },
            {
              id: 2,
              artistName: 'Franz Ferdinand',
              foreignArtistId: MBZ_FRANZ,
              monitored: true,
              images: [],
              statistics: { trackCount: 40, trackFileCount: 40 },
            },
            {
              id: 3,
              artistName: 'David Bowie',
              foreignArtistId: MBZ_BOWIE,
              monitored: true,
              images: [],
              statistics: { trackCount: 100, trackFileCount: 100 },
            },
            {
              id: 4,
              artistName: 'The Strokes',
              foreignArtistId: MBZ_INLIB_STROKES,
              monitored: true,
              images: [],
              statistics: { trackCount: 60, trackFileCount: 60 },
            },
          ])
        );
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
    process.env.LIDARR_API_KEY = 'disc-lidarr-key';

    // 4. Mock ListenBrainz Labs
    const lb = await startServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'POST' && u.pathname === '/similar-artists/json') {
        const body = (await readJsonBody(req)) as Array<{
          artist_mbids?: string[];
          algorithm?: string;
        }>;
        const seeds = body?.[0]?.artist_mbids ?? [];
        listenBrainzBatchCalls.push(seeds);
        const flat: Array<GraphEdgeSpec & { reference_mbid: string }> = [];
        for (const seed of seeds) {
          for (const edge of SIMILARITY_GRAPH[seed] ?? []) {
            flat.push({ ...edge, reference_mbid: seed });
          }
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(flat));
        return;
      }
      res.writeHead(404).end();
    });
    listenBrainzServer = lb.server;
    process.env.LISTENBRAINZ_LABS_URL = lb.baseUrl;

    // 5. Mock Deezer Public API
    const dz = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/search/artist') {
        const q = (u.searchParams.get('q') || '').toLowerCase();
        if (q.includes('silent') || q.includes('chameleons')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [
                {
                  id: 999,
                  name: 'The Chameleons',
                  picture_big: 'https://cdn-images.dzcdn.net/images/artist//500x500-000000-80-0-0.jpg',
                },
              ],
            })
          );
          return;
        }
        if (q.includes('editors')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [
                {
                  id: 201,
                  name: 'Editors',
                  picture_big: 'https://cdn-images.dzcdn.net/images/artist/editors/500x500.jpg',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 300,
                name: q,
                picture_big: `https://cdn-images.dzcdn.net/images/artist/${encodeURIComponent(q)}/500x500.jpg`,
              },
            ],
          })
        );
        return;
      }
      if (u.pathname === '/artist/201/top') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                title: 'Munich',
                album: { title: 'The Back Room' },
                preview: 'https://cdnt-preview.dzcdn.net/api/1/1/editors-munich.mp3',
              },
            ],
          })
        );
        return;
      }
      if (u.pathname === '/artist/999/top') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      res.writeHead(404).end();
    });
    deezerServer = dz.server;
    process.env.DEEZER_API_URL = dz.baseUrl;

    ({ prisma, ensureDbInitialized } = await import('@/lib/db'));
    ({ updateSettings, clearSettingsCache } = await import('@/lib/settings'));
    ({ clearLidarrCache } = await import('@/lib/lidarr/client'));
    ({
      clearPlexHistoryCache,
      playRecencyWeight,
      artistFreshnessMultiplier,
    } = await import('@/lib/discovery/plex-history'));
    ({ clearDeezerPreviewCache } = await import('@/lib/discovery/deezer'));
    ({ invalidateUserDiscoveryCache, seedRecencyDecay } = await import(
      '@/lib/discovery/engine'
    ));

    ({ POST: postPlexLogin } = await import('@/app/api/auth/plex/route'));
    ({ GET: getDiscover } = await import('@/app/api/discover/route'));
    ({ POST: postFeedback, DELETE: deleteFeedback } = await import(
      '@/app/api/discover/feedback/route'
    ));
    ({ GET: getPreview } = await import('@/app/api/discover/preview/route'));
    ({ GET: getArtistSimilar } = await import('@/app/api/artist/[mbzId]/similar/route'));

    await ensureDbInitialized();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    plexTvServer?.close();
    plexMediaServer?.close();
    lidarrServer?.close();
    listenBrainzServer?.close();
    deezerServer?.close();
    await fs.rm(dbPath, { force: true }).catch(() => {});
    await fs.rm(snapshotPath, { force: true }).catch(() => {});
  });

  beforeEach(async () => {
    activeJar = createCookieJar();
    customHistoryMetadata = null;
    listenBrainzBatchCalls.length = 0;
    clearLidarrCache();
    clearSettingsCache();
    clearPlexHistoryCache();
    clearDeezerPreviewCache();
    invalidateUserDiscoveryCache();
    await fs.rm(snapshotPath, { force: true }).catch(() => {});

    await prisma.artistMediaCache.deleteMany();
    await prisma.artistSimilarityCache.deleteMany();
    await prisma.discoveryFeedback.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.request.deleteMany();
    await prisma.album.deleteMany();
    await prisma.artist.deleteMany();
    await prisma.user.deleteMany();
    await prisma.setting.deleteMany();

    await updateSettings({
      plexMachineId: MACHINE_ID,
      plexToken: 'token-owner',
      lidarrApiKey: 'disc-lidarr-key',
    });
  });

  it('seeds personalized Markov queue from Plex plays + requests, walks 2-hop bridges, excludes owned library artists, and caches ListenBrainz edges', async () => {
    // Admin first user
    const ownerJar = createCookieJar();
    activeJar = ownerJar;
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );

    // Second family listener with Plex history for Interpol
    const listenerJar = createCookieJar();
    activeJar = listenerJar;
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-listener' })
    );
    const listenerUser = await prisma.user.findUniqueOrThrow({ where: { plexId: 5171199 } });

    // Also add a request for Franz Ferdinand so two convergent seeds rank Editors > White Lies
    const franzArtist = await prisma.artist.create({
      data: {
        foreignArtistId: MBZ_FRANZ,
        title: 'Franz Ferdinand',
        status: 'IN_LIBRARY',
        monitored: true,
      },
    });
    await prisma.request.create({
      data: {
        type: 'ARTIST',
        status: 'COMPLETED',
        userId: listenerUser.id,
        artistId: franzArtist.id,
      },
    });

    const res = await getDiscover(makeReq('http://localhost:3600/api/discover'));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      discovery: {
        personalized: boolean;
        activeSeeds: Array<{ foreignArtistId: string; name: string; source: string }>;
        queue: Array<{
          foreignArtistId: string;
          title: string;
          hop: number;
          reason: string;
          coverUrl: string | null;
          deezerArtistId: number | null;
        }>;
        spotlightShelves: Array<{ id: string; title: string; items: Array<{ foreignArtistId: string }> }>;
        libraryBlindSpots: Array<{ foreignArtistId: string; libraryLinkCount?: number }>;
      };
    };

    expect(json.discovery.personalized).toBe(true);
    expect(json.discovery.activeSeeds.some((s) => s.foreignArtistId === MBZ_INTERPOL && s.source === 'plex')).toBe(
      true
    );
    expect(json.discovery.activeSeeds.some((s) => s.foreignArtistId === MBZ_FRANZ && s.source === 'requested')).toBe(
      true
    );

    const queueIds = json.discovery.queue.map((q) => q.foreignArtistId);
    // In-library artists (including 2-hop bridge The Strokes) MUST be excluded
    expect(queueIds).not.toContain(MBZ_INLIB_STROKES);
    expect(queueIds).not.toContain(MBZ_INTERPOL);
    expect(queueIds).not.toContain(MBZ_FRANZ);

    // Editors (convergent from Interpol + Franz Ferdinand) outranks White Lies (single Interpol seed)
    expect(queueIds.indexOf(MBZ_EDITORS)).toBe(0);
    expect(queueIds.indexOf(MBZ_EDITORS)).toBeLessThan(queueIds.indexOf(MBZ_WHITE_LIES));
    expect(json.discovery.queue[0].reason).toContain('Similar to');

    // 2-hop neighbor Julian Plenti reached via Interpol -> The Strokes
    const julian = json.discovery.queue.find((q) => q.foreignArtistId === MBZ_JULIAN_PLENTI);
    expect(julian).toBeDefined();
    expect(julian?.hop).toBe(2);
    expect(julian?.reason).toContain('The Strokes');

    // Spotlight shelves populated & valid Deezer covers kept while blank silhouette URL rejected
    expect(json.discovery.spotlightShelves.length).toBeGreaterThanOrEqual(1);
    const editorsItem = json.discovery.queue[0];
    expect(editorsItem.coverUrl).toBe('https://cdn-images.dzcdn.net/images/artist/editors/500x500.jpg');
    expect(editorsItem.deezerArtistId).toBe(201);
    const chameleons = json.discovery.queue.find((q) => q.foreignArtistId === MBZ_TO_DISMISS);
    expect(chameleons?.coverUrl).toBeNull();

    // Library blind spots aggregate Editors across Bowie/Interpol/Franz
    expect(json.discovery.libraryBlindSpots.length).toBeGreaterThan(0);

    // SQLite ArtistSimilarityCache avoids calling ListenBrainz again on forced refresh
    const callsBeforeRefresh = listenBrainzBatchCalls.length;
    expect(callsBeforeRefresh).toBeGreaterThan(0);
    const refreshRes = await getDiscover(makeReq('http://localhost:3600/api/discover?refresh=1'));
    expect(refreshRes.status).toBe(200);
    expect(listenBrainzBatchCalls.length).toBe(callsBeforeRefresh);
  });

  it('steers queue dynamically on TUNE_IN, hides/dampens on DISMISS, supports RESET_DISMISSED, and enforces CSRF', async () => {
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );
    activeJar = createCookieJar();
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-listener' })
    );

    // CSRF rejection
    const csrfRes = await postFeedback(
      makeReq(
        'http://localhost:3600/api/discover/feedback',
        'POST',
        { foreignArtistId: MBZ_BLOC_PARTY, artistName: 'Bloc Party', action: 'TUNE_IN' },
        'https://evil.example'
      )
    );
    expect(csrfRes.status).toBe(403);

    // Tune in Bloc Party -> Foals joins the queue
    const tuneRes = await postFeedback(
      makeReq('http://localhost:3600/api/discover/feedback', 'POST', {
        foreignArtistId: MBZ_BLOC_PARTY,
        artistName: 'Bloc Party',
        action: 'TUNE_IN',
      })
    );
    expect(tuneRes.status).toBe(200);

    const afterTuneRes = await getDiscover(makeReq('http://localhost:3600/api/discover'));
    const afterTune = (await afterTuneRes.json()) as {
      discovery: {
        activeSeeds: Array<{ foreignArtistId: string; source: string }>;
        queue: Array<{ foreignArtistId: string; matchPercent: number }>;
      };
    };
    expect(
      afterTune.discovery.activeSeeds.some(
        (s) => s.foreignArtistId === MBZ_BLOC_PARTY && s.source === 'tuned'
      )
    ).toBe(true);
    expect(afterTune.discovery.queue.some((q) => q.foreignArtistId === MBZ_FOALS)).toBe(true);

    // Delete tuned seed
    const delRes = await deleteFeedback(
      makeReq(`http://localhost:3600/api/discover/feedback?mbid=${MBZ_BLOC_PARTY}`, 'DELETE')
    );
    expect(delRes.status).toBe(200);

    // Dismiss The Chameleons -> removed from queue AND neighbor The Sound dampened below White Lies
    const dismissRes = await postFeedback(
      makeReq('http://localhost:3600/api/discover/feedback', 'POST', {
        foreignArtistId: MBZ_TO_DISMISS,
        artistName: 'The Chameleons',
        action: 'DISMISS',
      })
    );
    expect(dismissRes.status).toBe(200);

    const afterDismissRes = await getDiscover(makeReq('http://localhost:3600/api/discover'));
    const afterDismiss = (await afterDismissRes.json()) as {
      discovery: {
        dismissedCount: number;
        queue: Array<{ foreignArtistId: string }>;
      };
    };
    expect(afterDismiss.discovery.dismissedCount).toBe(1);
    expect(afterDismiss.discovery.queue.some((q) => q.foreignArtistId === MBZ_TO_DISMISS)).toBe(
      false
    );
    const ids = afterDismiss.discovery.queue.map((q) => q.foreignArtistId);
    expect(ids.indexOf(MBZ_WHITE_LIES)).toBeLessThan(ids.indexOf(MBZ_DISMISS_SIBLING));

    // Reset dismissed restores count to 0 and surfaces artist again
    const resetRes = await postFeedback(
      makeReq('http://localhost:3600/api/discover/feedback', 'POST', {
        action: 'RESET_DISMISSED',
      })
    );
    expect(resetRes.status).toBe(200);
    const afterResetRes = await getDiscover(makeReq('http://localhost:3600/api/discover'));
    const afterReset = (await afterResetRes.json()) as {
      discovery: { dismissedCount: number; queue: Array<{ foreignArtistId: string }> };
    };
    expect(afterReset.discovery.dismissedCount).toBe(0);
    expect(afterReset.discovery.queue.some((q) => q.foreignArtistId === MBZ_TO_DISMISS)).toBe(
      true
    );
  });

  it('serves Deezer 30s audio preview tracks and handles missing previews cleanly', async () => {
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );

    const hitRes = await getPreview(
      makeReq(
        `http://localhost:3600/api/discover/preview?artist=Editors&mbid=${MBZ_EDITORS}&deezerId=201`
      )
    );
    expect(hitRes.status).toBe(200);
    const hitJson = (await hitRes.json()) as {
      preview: { trackTitle: string; previewUrl: string; deezerArtistId: number } | null;
    };
    expect(hitJson.preview).toMatchObject({
      trackTitle: 'Munich',
      previewUrl: 'https://cdnt-preview.dzcdn.net/api/1/1/editors-munich.mp3',
      deezerArtistId: 201,
    });

    const emptyRes = await getPreview(
      makeReq('http://localhost:3600/api/discover/preview?artist=The%20Chameleons&deezerId=999')
    );
    expect(emptyRes.status).toBe(200);
    const emptyJson = (await emptyRes.json()) as { preview: unknown };
    expect(emptyJson.preview).toBeNull();
  });

  it('operates seamlessly via parameterized $queryRaw/$executeRaw fallback when Prisma delegates are absent', async () => {
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );
    activeJar = createCookieJar();
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-listener' })
    );

    const origFeedback = prisma.discoveryFeedback;
    const origSim = prisma.artistSimilarityCache;
    const origMedia = prisma.artistMediaCache;

    Object.defineProperty(prisma, 'discoveryFeedback', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(prisma, 'artistSimilarityCache', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(prisma, 'artistMediaCache', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    try {
      const tuneRes = await postFeedback(
        makeReq('http://localhost:3600/api/discover/feedback', 'POST', {
          foreignArtistId: MBZ_BLOC_PARTY,
          artistName: 'Bloc Party',
          action: 'TUNE_IN',
        })
      );
      expect(tuneRes.status).toBe(200);

      const discRes = await getDiscover(
        makeReq('http://localhost:3600/api/discover?refresh=1')
      );
      expect(discRes.status).toBe(200);
      const discJson = (await discRes.json()) as {
        discovery: {
          personalized: boolean;
          activeSeeds: Array<{ foreignArtistId: string; source: string }>;
          queue: Array<{ foreignArtistId: string; coverUrl: string | null }>;
        };
      };
      expect(discJson.discovery.personalized).toBe(true);
      expect(
        discJson.discovery.activeSeeds.some(
          (s) => s.foreignArtistId === MBZ_BLOC_PARTY && s.source === 'tuned'
        )
      ).toBe(true);
      expect(discJson.discovery.queue.some((q) => q.foreignArtistId === MBZ_FOALS)).toBe(true);

      // Re-run via SQLite cache in raw mode (should not hit ListenBrainz again)
      const callsBefore = listenBrainzBatchCalls.length;
      const discCachedRes = await getDiscover(
        makeReq('http://localhost:3600/api/discover?refresh=1')
      );
      expect(discCachedRes.status).toBe(200);
      expect(listenBrainzBatchCalls.length).toBe(callsBefore);

      const delRes = await deleteFeedback(
        makeReq(`http://localhost:3600/api/discover/feedback?mbid=${MBZ_BLOC_PARTY}`, 'DELETE')
      );
      expect(delRes.status).toBe(200);

      const resetRes = await postFeedback(
        makeReq('http://localhost:3600/api/discover/feedback', 'POST', {
          action: 'RESET_DISMISSED',
        })
      );
      expect(resetRes.status).toBe(200);
    } finally {
      Object.defineProperty(prisma, 'discoveryFeedback', {
        value: origFeedback,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(prisma, 'artistSimilarityCache', {
        value: origSim,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(prisma, 'artistMediaCache', {
        value: origMedia,
        configurable: true,
        writable: true,
      });
    }
  });

  it('supports stochastic reshuffle draws with exclude rotation and artist stem deduplication', async () => {
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );
    activeJar = createCookieJar();
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-listener' })
    );

    const draw1Res = await getDiscover(makeReq('http://localhost:3600/api/discover'));
    expect(draw1Res.status).toBe(200);
    const draw1 = (await draw1Res.json()) as {
      discovery: {
        totalPoolCount: number;
        queue: Array<{ foreignArtistId: string; title: string }>;
      };
    };

    const draw1Ids = draw1.discovery.queue.map((q) => q.foreignArtistId);
    // "Elvis Costello" & "Elvis Costello & The Attractions" collapse to one variant stem
    const elvisMatches = draw1Ids.filter(
      (id) => id === MBZ_ELVIS_BAND || id === MBZ_ELVIS_SOLO
    );
    expect(elvisMatches).toHaveLength(1);
    expect(draw1.discovery.totalPoolCount).toBeGreaterThanOrEqual(6);

    // Reshuffle excluding the top 2 unseen candidates pushes them behind remaining unseen items
    const excludedTop2 = draw1Ids.slice(0, 2);
    const draw2Res = await getDiscover(
      makeReq(
        `http://localhost:3600/api/discover?refresh=1&shuffle=1&exclude=${excludedTop2.join(',')}`
      )
    );
    expect(draw2Res.status).toBe(200);
    const draw2 = (await draw2Res.json()) as {
      discovery: { queue: Array<{ foreignArtistId: string }> };
    };
    const draw2Ids = draw2.discovery.queue.map((q) => q.foreignArtistId);
    const remainingUnseenCount = draw1Ids.length - 2;
    expect(draw2Ids.slice(0, remainingUnseenCount)).not.toContain(excludedTop2[0]);
    expect(draw2Ids.slice(0, remainingUnseenCount)).not.toContain(excludedTop2[1]);
    // Still backfills excluded items at the tail when pool < 18
    expect(draw2Ids).toContain(excludedTop2[0]);
  });

  it('returns similar artists for any artist page with Lidarr availability, counts, Deezer covers, and New Draw shuffle', async () => {
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );

    // Invalid MBID -> 400
    const badRes = await getArtistSimilar(
      makeReq('http://localhost:3600/api/artist/not-a-uuid/similar'),
      { params: Promise.resolve({ mbzId: 'not-a-uuid' }) }
    );
    expect(badRes.status).toBe(400);

    // Interpol has in-library neighbor The Strokes + missing neighbors (Editors, White Lies, Bloc Party...)
    const simRes = await getArtistSimilar(
      makeReq(`http://localhost:3600/api/artist/${MBZ_INTERPOL}/similar?name=Interpol`),
      { params: Promise.resolve({ mbzId: MBZ_INTERPOL }) }
    );
    expect(simRes.status).toBe(200);
    const simJson = (await simRes.json()) as {
      counts: { missing: number; total: number };
      similar: Array<{
        foreignArtistId: string;
        title: string;
        availability: string;
        inLibrary: boolean;
        coverUrl: string | null;
      }>;
    };

    expect(simJson.counts.total).toBeGreaterThanOrEqual(6);
    expect(simJson.counts.missing).toBeLessThan(simJson.counts.total);

    const strokes = simJson.similar.find((s) => s.foreignArtistId === MBZ_INLIB_STROKES);
    expect(strokes).toMatchObject({ inLibrary: true, availability: 'AVAILABLE' });

    const editors = simJson.similar.find((s) => s.foreignArtistId === MBZ_EDITORS);
    expect(editors).toMatchObject({
      inLibrary: false,
      availability: 'NONE',
      coverUrl: 'https://cdn-images.dzcdn.net/images/artist/editors/500x500.jpg',
    });

    // Variant stem dedup on similar shelf too
    const elvisMatches = simJson.similar.filter(
      (s) => s.foreignArtistId === MBZ_ELVIS_BAND || s.foreignArtistId === MBZ_ELVIS_SOLO
    );
    expect(elvisMatches).toHaveLength(1);

    // Shuffle with exclude pushes Editors behind unseen missing neighbors
    const shuffleRes = await getArtistSimilar(
      makeReq(
        `http://localhost:3600/api/artist/${MBZ_INTERPOL}/similar?name=Interpol&shuffle=1&exclude=${MBZ_EDITORS}`
      ),
      { params: Promise.resolve({ mbzId: MBZ_INTERPOL }) }
    );
    expect(shuffleRes.status).toBe(200);
    const shuffleJson = (await shuffleRes.json()) as {
      similar: Array<{ foreignArtistId: string }>;
    };
    const shuffleMissing = shuffleJson.similar
      .filter((s) => s.foreignArtistId !== MBZ_INLIB_STROKES)
      .map((s) => s.foreignArtistId);
    expect(shuffleMissing[shuffleMissing.length - 1]).toBe(MBZ_EDITORS);

    // Dismissing an artist hides it from artist similar lists too
    await postFeedback(
      makeReq('http://localhost:3600/api/discover/feedback', 'POST', {
        foreignArtistId: MBZ_TO_DISMISS,
        artistName: 'The Chameleons',
        action: 'DISMISS',
      })
    );
    const afterDismissRes = await getArtistSimilar(
      makeReq(`http://localhost:3600/api/artist/${MBZ_INTERPOL}/similar?name=Interpol`),
      { params: Promise.resolve({ mbzId: MBZ_INTERPOL }) }
    );
    const afterDismissJson = (await afterDismissRes.json()) as {
      similar: Array<{ foreignArtistId: string }>;
    };
    expect(afterDismissJson.similar.some((s) => s.foreignArtistId === MBZ_TO_DISMISS)).toBe(
      false
    );
  });

  it('biases Markov seed distribution toward recent Plex listens over higher-count older history while retaining older favorites and balancing request slots', async () => {
    const fixedNow = 1_797_200_000_000;
    const dayMs = 86_400_000;

    // Unit checks on recency decay helpers
    expect(playRecencyWeight(fixedNow, fixedNow)).toBeCloseTo(1.0, 5);
    expect(playRecencyWeight(fixedNow + 60_000, fixedNow)).toBeCloseTo(1.0, 5);
    expect(playRecencyWeight(fixedNow - 14 * dayMs, fixedNow)).toBeCloseTo(0.6, 4);
    expect(playRecencyWeight(fixedNow - 45 * dayMs, fixedNow)).toBeLessThan(
      playRecencyWeight(fixedNow - 14 * dayMs, fixedNow)
    );
    expect(playRecencyWeight(fixedNow - 365 * dayMs, fixedNow)).toBeGreaterThanOrEqual(0.2);
    expect(playRecencyWeight(null, fixedNow)).toBeCloseTo(0.55, 4);

    expect(artistFreshnessMultiplier(fixedNow, fixedNow)).toBeCloseTo(1.35, 4);
    expect(artistFreshnessMultiplier(fixedNow - 5 * dayMs, fixedNow)).toBeCloseTo(1.175, 4);
    expect(artistFreshnessMultiplier(fixedNow - 60 * dayMs, fixedNow)).toBeCloseTo(1.0, 2);

    expect(seedRecencyDecay(fixedNow, fixedNow)).toBeCloseTo(1.0, 5);
    expect(seedRecencyDecay(fixedNow - 21 * dayMs, fixedNow)).toBeCloseTo(0.625, 4);
    expect(seedRecencyDecay(fixedNow - 365 * dayMs, fixedNow)).toBeGreaterThanOrEqual(0.25);

    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-owner' })
    );
    activeJar = createCookieJar();
    await postPlexLogin(
      makeReq('http://localhost:3600/api/auth/plex', 'POST', { authToken: 'token-listener' })
    );
    const listenerUser = await prisma.user.findUniqueOrThrow({ where: { plexId: 5171199 } });

    const nowSec = Math.floor(Date.now() / 1000);
    // 4 recent plays (~2h ago) vs 9 older plays (40 days ago)
    customHistoryMetadata = [
      ...Array.from({ length: 4 }, (_, i) => ({
        type: 'track',
        title: `Take Me Out ${i + 1}`,
        grandparentTitle: 'Franz Ferdinand',
        grandparentKey: '/library/metadata/904',
        accountID: 5171199,
        viewedAt: nowSec - 7200 - i * 180,
      })),
      ...Array.from({ length: 9 }, (_, i) => ({
        type: 'track',
        title: `PDA ${i + 1}`,
        grandparentTitle: 'Interpol',
        grandparentKey: '/library/metadata/901',
        accountID: 5171199,
        viewedAt: nowSec - 40 * 86400 - i * 180,
      })),
    ];

    const res = await getDiscover(makeReq('http://localhost:3600/api/discover?refresh=1'));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      discovery: {
        activeSeeds: Array<{ foreignArtistId: string; name: string; source: string; recent?: boolean }>;
        queue: Array<{ foreignArtistId: string; title: string; reason: string }>;
        spotlightShelves: Array<{ eyebrow: string; title: string }>;
      };
    };

    const seedIds = json.discovery.activeSeeds.map((s) => s.foreignArtistId);
    expect(seedIds.indexOf(MBZ_FRANZ)).toBeGreaterThanOrEqual(0);
    expect(seedIds.indexOf(MBZ_INTERPOL)).toBeGreaterThanOrEqual(0);
    expect(seedIds.indexOf(MBZ_FRANZ)).toBeLessThan(seedIds.indexOf(MBZ_INTERPOL));
    expect(json.discovery.activeSeeds.find((s) => s.foreignArtistId === MBZ_FRANZ)).toMatchObject({
      source: 'plex',
      recent: true,
    });
    expect(json.discovery.activeSeeds.find((s) => s.foreignArtistId === MBZ_INTERPOL)).toMatchObject({
      source: 'plex',
      recent: false,
    });

    const queueIds = json.discovery.queue.map((q) => q.foreignArtistId);
    const kaiserIdx = queueIds.indexOf(MBZ_KAISER_CHIEFS);
    const whiteLiesIdx = queueIds.indexOf(MBZ_WHITE_LIES);
    expect(kaiserIdx).toBeGreaterThanOrEqual(0);
    expect(whiteLiesIdx).toBeGreaterThanOrEqual(0);
    expect(kaiserIdx).toBeLessThan(whiteLiesIdx);
    expect(json.discovery.queue[kaiserIdx]?.reason).toBe('Because you recently played Franz Ferdinand');
    expect(json.discovery.queue[whiteLiesIdx]?.reason).toBe('Because you like Interpol');

    expect(
      json.discovery.spotlightShelves.some(
        (s) =>
          s.eyebrow === 'Recent Plex rotation' &&
          s.title === 'Because you recently played Franz Ferdinand'
      )
    ).toBe(true);

    // 12 bulk requests must not crowd out recent Plex plays from activeSeeds
    for (let i = 0; i < 12; i++) {
      const dummyId = `99999999-9999-4999-8999-${String(i).padStart(12, '0')}`;
      const artist = await prisma.artist.create({
        data: {
          foreignArtistId: dummyId,
          title: `Bulk Request Artist ${i + 1}`,
          status: 'REQUESTED',
          monitored: true,
        },
      });
      await prisma.request.create({
        data: {
          type: 'ARTIST',
          status: 'APPROVED',
          userId: listenerUser.id,
          artistId: artist.id,
        },
      });
    }

    const balancedRes = await getDiscover(
      makeReq('http://localhost:3600/api/discover?refresh=1')
    );
    expect(balancedRes.status).toBe(200);
    const balancedJson = (await balancedRes.json()) as {
      discovery: {
        activeSeeds: Array<{ foreignArtistId: string; source: string; recent?: boolean }>;
      };
    };
    expect(
      balancedJson.discovery.activeSeeds.some(
        (s) => s.foreignArtistId === MBZ_FRANZ && s.source === 'plex' && s.recent === true
      )
    ).toBe(true);
    expect(
      balancedJson.discovery.activeSeeds.some((s) => s.source === 'requested')
    ).toBe(true);
  });
});
