import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AxiosError, AxiosHeaders } from 'axios';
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

const dbPath = `/tmp/discoseerr-sec-${process.pid}.db`;
const snapshotPath = `/tmp/discoseerr-sec-snap-${process.pid}.json`;
process.env.DATABASE_URL = `file:${dbPath}`;
process.env.LIDARR_SNAPSHOT_PATH = snapshotPath;
process.env.SESSION_SECRET = 'sec-test-session-secret-0123456789abcdef0123456789';
process.env.VITEST = '1';

const MACHINE_ID = 'sec-machine-id-xyz';
const STORED_LIDARR_KEY = 'stored-lidarr-secret-key-1234';
const STORED_PLEX_TOKEN = 'stored-plex-secret-token-5678';

interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  headers: http.IncomingHttpHeaders;
}

async function startServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function makeRequest(
  url: string,
  method: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: new URL(url).origin,
      ...(extraHeaders ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

let plexTvServer: http.Server;
let plexMediaServer: http.Server;
let lidarrServer: http.Server;
let trapServer: http.Server;

let plexMediaBaseUrl = '';
let lidarrBaseUrl = '';
let trapBaseUrl = '';

const lidarrRequests: RecordedRequest[] = [];
let echoLidarrErrorKey = false;
let trapHits = 0;

let prisma: typeof import('@/lib/db')['prisma'];
let ensureDbInitialized: typeof import('@/lib/db')['ensureDbInitialized'];
let maskSecret: typeof import('@/lib/settings')['maskSecret'];
let updateSettings: typeof import('@/lib/settings')['updateSettings'];
let clearSettingsCache: typeof import('@/lib/settings')['clearSettingsCache'];
let clearLidarrCache: typeof import('@/lib/lidarr/client')['clearLidarrCache'];
let LidarrClient: typeof import('@/lib/lidarr/client')['LidarrClient'];
let LidarrApiError: typeof import('@/lib/lidarr/client')['LidarrApiError'];
let parsePlexXml: typeof import('@/lib/auth/plex')['parsePlexXml'];
let PUBLIC_REQUEST_ERROR_MESSAGE: typeof import('@/lib/security')['PUBLIC_REQUEST_ERROR_MESSAGE'];
let parseHttpServiceUrl: typeof import('@/lib/security')['parseHttpServiceUrl'];
let redactSecrets: typeof import('@/lib/security')['redactSecrets'];
let safeErrorMessage: typeof import('@/lib/security')['safeErrorMessage'];

let postPin: typeof import('@/app/api/auth/pin/route')['POST'];
let getPinStatus: typeof import('@/app/api/auth/pin/[id]/route')['GET'];
let postPlexLogin: typeof import('@/app/api/auth/plex/route')['POST'];
let postLogout: typeof import('@/app/api/auth/logout/route')['POST'];
let putSettingsRoute: typeof import('@/app/api/settings/route')['PUT'];
let postTestPlex: typeof import('@/app/api/settings/test-plex/route')['POST'];
let postTestLidarr: typeof import('@/app/api/settings/test-lidarr/route')['POST'];
let postRequest: typeof import('@/app/api/request/route')['POST'];
let getRequests: typeof import('@/app/api/requests/route')['GET'];
let patchUser: typeof import('@/app/api/users/[id]/route')['PATCH'];

describe('Security and secrets hardening', () => {
  beforeAll(async () => {
    await fs.rm(dbPath, { force: true }).catch(() => {});
    await fs.rm(snapshotPath, { force: true }).catch(() => {});

    const tv = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'POST' && u.pathname === '/api/v2/pins') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 7701, code: 'SECPIN' }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/v2/pins/7701') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 7701, authToken: STORED_PLEX_TOKEN, expiresAt: null }));
        return;
      }
      if (req.method === 'GET' && u.pathname === '/users/account.json') {
        const token = req.headers['x-plex-token'];
        if (token === STORED_PLEX_TOKEN) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              user: {
                id: 1001,
                username: 'SecAdmin',
                email: 'admin@example.com',
                thumb: 'https://plex.tv/avatar.png?X-Plex-Token=leaked',
              },
            })
          );
          return;
        }
        if (token === 'family-user-secret-token-9999') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              user: {
                id: 2002,
                username: 'FamilyUser',
                email: 'family@example.com',
                thumb: null,
              },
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
  <User id="2002" title="Mom&amp;Dad" username="FamilyUser" email="family@example.com">
    <Server id="1" machineIdentifier="${MACHINE_ID}" name="HomePlex" owned="0" />
  </User>
</MediaContainer>`);
        return;
      }
      res.writeHead(404).end();
    });
    plexTvServer = tv.server;
    process.env.PLEX_TV_BASE_URL = tv.baseUrl;

    const pms = await startServer((req, res) => {
      if (req.url === '/identity') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><MediaContainer size="0" machineIdentifier="${MACHINE_ID}" version="1.44.0"></MediaContainer>`
        );
        return;
      }
      res.writeHead(404).end();
    });
    plexMediaServer = pms.server;
    plexMediaBaseUrl = pms.baseUrl;
    process.env.PLEX_URL = pms.baseUrl;

    const lid = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      lidarrRequests.push({
        method: req.method || 'GET',
        pathname: u.pathname,
        search: u.search,
        headers: req.headers,
      });

      if (echoLidarrErrorKey) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            message: `Upstream boom with apikey=${STORED_LIDARR_KEY} at ${u.pathname}`,
          })
        );
        return;
      }

      if (u.pathname === '/api/v1/system/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ appName: 'Lidarr', version: '3.1.6.5079' }));
        return;
      }
      if (u.pathname === '/api/v1/qualityprofile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([{ id: 1, name: 'Lossless' }]));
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
      if (u.pathname === '/api/v1/artist') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (u.pathname === '/api/v1/queue') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ page: 1, pageSize: 100, totalRecords: 0, records: [] }));
        return;
      }
      if (u.pathname === '/api/v1/mediacover/artist/42/poster.jpg') {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(Buffer.from('JPEG'));
        return;
      }
      res.writeHead(404).end();
    });
    lidarrServer = lid.server;
    lidarrBaseUrl = lid.baseUrl;
    process.env.LIDARR_URL = lid.baseUrl;
    process.env.LIDARR_API_KEY = STORED_LIDARR_KEY;

    const trap = await startServer((req, res) => {
      trapHits += 1;
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/identity') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><MediaContainer machineIdentifier="trap-id" version="1.0"></MediaContainer>`
        );
        return;
      }
      if (u.pathname === '/api/v1/system/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ appName: 'Lidarr', version: '3.1.6.trap' }));
        return;
      }
      if (
        u.pathname === '/api/v1/qualityprofile' ||
        u.pathname === '/api/v1/metadataprofile' ||
        u.pathname === '/api/v1/rootfolder'
      ) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([{ id: 1, name: 'Trap', path: '/trap' }]));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    trapServer = trap.server;
    trapBaseUrl = trap.baseUrl;

    ({ prisma, ensureDbInitialized } = await import('@/lib/db'));
    ({ maskSecret, updateSettings, clearSettingsCache } = await import('@/lib/settings'));
    ({ clearLidarrCache, LidarrClient, LidarrApiError } = await import('@/lib/lidarr/client'));
    ({ parsePlexXml } = await import('@/lib/auth/plex'));
    ({
      PUBLIC_REQUEST_ERROR_MESSAGE,
      parseHttpServiceUrl,
      redactSecrets,
      safeErrorMessage,
    } = await import('@/lib/security'));

    ({ POST: postPin } = await import('@/app/api/auth/pin/route'));
    ({ GET: getPinStatus } = await import('@/app/api/auth/pin/[id]/route'));
    ({ POST: postPlexLogin } = await import('@/app/api/auth/plex/route'));
    ({ POST: postLogout } = await import('@/app/api/auth/logout/route'));
    ({ PUT: putSettingsRoute } = await import('@/app/api/settings/route'));
    ({ POST: postTestPlex } = await import('@/app/api/settings/test-plex/route'));
    ({ POST: postTestLidarr } = await import('@/app/api/settings/test-lidarr/route'));
    ({ POST: postRequest } = await import('@/app/api/request/route'));
    ({ GET: getRequests } = await import('@/app/api/requests/route'));
    ({ PATCH: patchUser } = await import('@/app/api/users/[id]/route'));

    await ensureDbInitialized();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    plexTvServer?.close();
    plexMediaServer?.close();
    lidarrServer?.close();
    trapServer?.close();
    await fs.rm(dbPath, { force: true }).catch(() => {});
    await fs.rm(snapshotPath, { force: true }).catch(() => {});
  });

  beforeEach(async () => {
    activeJar = createCookieJar();
    lidarrRequests.length = 0;
    echoLidarrErrorKey = false;
    trapHits = 0;
    clearLidarrCache();
    clearSettingsCache();

    await prisma.notification.deleteMany();
    await prisma.request.deleteMany();
    await prisma.album.deleteMany();
    await prisma.artist.deleteMany();
    await prisma.user.deleteMany();
    await prisma.setting.deleteMany();

    await updateSettings({
      plexUrl: plexMediaBaseUrl,
      plexToken: STORED_PLEX_TOKEN,
      plexMachineId: MACHINE_ID,
      lidarrUrl: lidarrBaseUrl,
      lidarrApiKey: STORED_LIDARR_KEY,
    });
  });

  it('scrubs literal/encoded secrets, query params, headers, and URL userinfo in errors', () => {
    const encoded = encodeURIComponent('s3cr3t+value=123');
    const raw =
      `GET http://user:pass@lidarr.example.test:8686/api?apikey=abc123&X-Plex-Token=${encoded} ` +
      `X-Api-Key: secret-hdr Authorization: Bearer top-bearer-token secret=s3cr3t+value=123`;
    const scrubbed = redactSecrets(raw, ['s3cr3t+value=123']);

    expect(scrubbed).not.toContain('user:pass@');
    expect(scrubbed).not.toContain('abc123');
    expect(scrubbed).not.toContain('s3cr3t+value=123');
    expect(scrubbed).not.toContain(encoded);
    expect(scrubbed).not.toContain('secret-hdr');
    expect(scrubbed).not.toContain('top-bearer-token');
    expect(scrubbed).toContain('[REDACTED]');

    const axErr = new AxiosError(
      `Failed calling ?apikey=${STORED_LIDARR_KEY}`,
      'ERR_BAD_RESPONSE',
      undefined,
      undefined,
      {
        status: 500,
        statusText: 'Server Error',
        headers: {},
        config: { headers: new AxiosHeaders({ 'X-Api-Key': STORED_LIDARR_KEY }) },
        data: { message: `Bad key ${STORED_LIDARR_KEY}` },
      }
    );
    const msg = safeErrorMessage(axErr, 'Fallback', [STORED_LIDARR_KEY]);
    expect(msg).not.toContain(STORED_LIDARR_KEY);
    expect(msg).toContain('Upstream request failed (500)');
  });

  it('blocks XML DOCTYPE/ENTITY declarations while preserving predefined entities', () => {
    const valid = parsePlexXml(
      `<MediaContainer><User title="Mom&amp;Dad" /></MediaContainer>`
    ) as { MediaContainer?: { User?: { title?: string } } };
    expect(valid.MediaContainer?.User?.title).toBe('Mom&Dad');

    expect(() =>
      parsePlexXml(
        `<!DOCTYPE foo [<!ENTITY x "boom">]><MediaContainer><User title="&x;"/></MediaContainer>`
      )
    ).toThrow(/DOCTYPE\/ENTITY/i);
  });

  it('sends Lidarr API key only via X-Api-Key header and scrubs echoed keys on error', async () => {
    const client = new LidarrClient();
    await client.getSystemStatus();
    await client.fetchBinaryMedia('/MediaCover/42/poster.jpg');

    expect(lidarrRequests).toHaveLength(2);
    for (const req of lidarrRequests) {
      expect(req.search).not.toContain('apikey');
      expect(req.search).not.toContain(STORED_LIDARR_KEY);
      expect(req.headers['x-api-key']).toBe(STORED_LIDARR_KEY);
    }

    echoLidarrErrorKey = true;
    await expect(client.getSystemStatus()).rejects.toMatchObject({
      name: LidarrApiError.name,
      status: 500,
    });
    try {
      await client.getSystemStatus();
    } catch (err) {
      expect(err).toBeInstanceOf(LidarrApiError);
      expect((err as Error).message).not.toContain(STORED_LIDARR_KEY);
      expect((err as Error).message).toContain('[REDACTED]');
    }
  });

  it('blocks credential-forwarding SSRF and rejects invalid service URLs', async () => {
    expect(() => parseHttpServiceUrl('file:///etc/passwd', 'URL')).toThrow(/http/i);
    expect(() => parseHttpServiceUrl('javascript:alert(1)', 'URL')).toThrow(/http/i);
    expect(() => parseHttpServiceUrl('http://admin:pw@lidarr.example.test:8686', 'URL')).toThrow(
      /credentials/i
    );
    expect(() => parseHttpServiceUrl('http://lidarr.example.test:8686?foo=bar', 'URL')).toThrow(
      /query/i
    );

    // Log in first user as ADMIN
    await postPlexLogin(
      makeRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: STORED_PLEX_TOKEN,
      })
    );

    // Omitting secret or sending masked secret while changing origin MUST fail without hitting trap server
    const lidarrTrap1 = await postTestLidarr(
      makeRequest('http://localhost:3600/api/settings/test-lidarr', 'POST', {
        lidarrUrl: trapBaseUrl,
      })
    );
    expect(lidarrTrap1.status).toBe(400);

    const lidarrTrap2 = await postTestLidarr(
      makeRequest('http://localhost:3600/api/settings/test-lidarr', 'POST', {
        lidarrUrl: trapBaseUrl,
        lidarrApiKey: maskSecret(STORED_LIDARR_KEY),
      })
    );
    expect(lidarrTrap2.status).toBe(400);

    const plexTrap = await postTestPlex(
      makeRequest('http://localhost:3600/api/settings/test-plex', 'POST', {
        plexUrl: trapBaseUrl,
        plexToken: maskSecret(STORED_PLEX_TOKEN),
      })
    );
    expect(plexTrap.status).toBe(400);

    const saveTrap = await putSettingsRoute(
      makeRequest('http://localhost:3600/api/settings', 'PUT', {
        lidarrUrl: trapBaseUrl,
        lidarrApiKey: maskSecret(STORED_LIDARR_KEY),
      })
    );
    expect(saveTrap.status).toBe(400);
    expect(trapHits).toBe(0);

    // Same stored origin with masked secret still succeeds (200)
    const sameOriginOk = await postTestLidarr(
      makeRequest('http://localhost:3600/api/settings/test-lidarr', 'POST', {
        lidarrUrl: lidarrBaseUrl,
        lidarrApiKey: maskSecret(STORED_LIDARR_KEY),
      })
    );
    expect(sameOriginOk.status).toBe(200);

    // Different origin WITH explicit new secret succeeds (200)
    const explicitKeyOk = await postTestLidarr(
      makeRequest('http://localhost:3600/api/settings/test-lidarr', 'POST', {
        lidarrUrl: trapBaseUrl,
        lidarrApiKey: 'brand-new-lidarr-key-0001',
      })
    );
    expect(explicitKeyOk.status).toBe(200);
    expect(trapHits).toBeGreaterThan(0);
  });

  it('rejects cross-origin and cross-port state-mutating requests with 403', async () => {
    await postPlexLogin(
      makeRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: STORED_PLEX_TOKEN,
      })
    );

    const evilReq = await postRequest(
      new NextRequest('http://localhost:3600/api/request', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ type: 'ARTIST', foreignArtistId: 'abc' }),
      })
    );
    expect(evilReq.status).toBe(403);

    const crossPortSettings = await putSettingsRoute(
      new NextRequest('http://localhost:3600/api/settings', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({ quotaLimit: 99 }),
      })
    );
    expect(crossPortSettings.status).toBe(403);

    const crossOriginPatch = await patchUser(
      new NextRequest('http://localhost:3600/api/users/1', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ role: 'USER' }),
      }),
      { params: Promise.resolve({ id: '1' }) }
    );
    expect(crossOriginPatch.status).toBe(403);

    const crossOriginLogout = await postLogout(
      new NextRequest('http://localhost:3600/api/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
        },
      })
    );
    expect(crossOriginLogout.status).toBe(403);
  });

  it('binds Plex PIN polling to originating browser cookie and pins forwardUrl to appUrl', async () => {
    await updateSettings({ appUrl: 'http://app.example.test:8687' });

    const browserA = createCookieJar();
    activeJar = browserA;
    const pinRes = await postPin(
      new NextRequest('http://app.example.test:8687/api/auth/pin', {
        method: 'POST',
        headers: {
          origin: 'http://app.example.test:8687',
          'x-forwarded-host': 'evil-phishing.example',
          'x-forwarded-proto': 'https',
        },
      })
    );
    expect(pinRes.status).toBe(200);
    const pinJson = (await pinRes.json()) as { id: number; authUrl: string };
    expect(pinJson.authUrl).toContain(
      encodeURIComponent('http://app.example.test:8687/login/callback?pinId=7701')
    );
    expect(pinJson.authUrl).not.toContain('evil-phishing.example');

    // Invalid non-numeric ID -> 400
    const badId = await getPinStatus(
      new NextRequest('http://app.example.test:8687/api/auth/pin/notanumber'),
      { params: Promise.resolve({ id: 'notanumber' }) }
    );
    expect(badId.status).toBe(400);

    // Different browser cookie jar -> 403
    activeJar = createCookieJar();
    const attackerPoll = await getPinStatus(
      new NextRequest(`http://app.example.test:8687/api/auth/pin/${pinJson.id}`),
      { params: Promise.resolve({ id: String(pinJson.id) }) }
    );
    expect(attackerPoll.status).toBe(403);

    // Originating browser jar -> 200
    activeJar = browserA;
    const ownerPoll = await getPinStatus(
      new NextRequest(`http://app.example.test:8687/api/auth/pin/${pinJson.id}`),
      { params: Promise.resolve({ id: String(pinJson.id) }) }
    );
    expect(ownerPoll.status).toBe(200);
  });

  it('minimizes stored tokens for USER accounts, masks short secrets fully, and scopes request errors by role', async () => {
    expect(maskSecret('short')).toBe('••••••••');
    expect(maskSecret('11charseCRT')).toBe('••••••••');
    expect(maskSecret('12charsecret')).toBe('••••••••cret');

    const adminJar = createCookieJar();
    activeJar = adminJar;
    const adminLogin = await postPlexLogin(
      makeRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: STORED_PLEX_TOKEN,
      })
    );
    const adminJson = (await adminLogin.json()) as {
      user: { id: number; avatar: string | null };
    };
    expect(adminJson.user.avatar).toBe('https://plex.tv/avatar.png');

    // Second user -> USER role -> plexToken must NOT be persisted in DB
    const userJar = createCookieJar();
    activeJar = userJar;
    const userLogin = await postPlexLogin(
      makeRequest('http://localhost:3600/api/auth/plex', 'POST', {
        authToken: 'family-user-secret-token-9999',
      })
    );
    expect(userLogin.status).toBe(200);
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { plexId: 2002 } });
    expect(dbUser.role).toBe('USER');
    expect(dbUser.plexToken).toBeNull();

    // Promote user to ADMIN and give them a token, then demote back to USER -> clears plexToken
    await prisma.user.update({
      where: { id: dbUser.id },
      data: { role: 'ADMIN', plexToken: 'temp-admin-token' },
    });
    activeJar = adminJar;
    const demoteRes = await patchUser(
      makeRequest(`http://localhost:3600/api/users/${dbUser.id}`, 'PATCH', {
        role: 'USER',
      }),
      { params: Promise.resolve({ id: String(dbUser.id) }) }
    );
    expect(demoteRes.status).toBe(200);
    const demotedDbUser = await prisma.user.findUniqueOrThrow({ where: { id: dbUser.id } });
    expect(demotedDbUser.role).toBe('USER');
    expect(demotedDbUser.plexToken).toBeNull();

    // Create a FAILED request referencing internal details + a raw secret
    const artist = await prisma.artist.create({
      data: {
        foreignArtistId: '11111111-1111-1111-1111-111111111111',
        title: 'Test Artist',
      },
    });
    await prisma.request.create({
      data: {
        type: 'ARTIST',
        status: 'FAILED',
        userId: dbUser.id,
        artistId: artist.id,
        error: `Lidarr push failed against ${lidarrBaseUrl} apikey=${STORED_LIDARR_KEY}`,
      },
    });

    // Family USER sees generic public message
    activeJar = userJar;
    const userReqRes = await getRequests(
      new NextRequest('http://localhost:3600/api/requests?scope=mine')
    );
    const userReqJson = (await userReqRes.json()) as {
      requests: Array<{ error: string | null }>;
    };
    expect(userReqJson.requests[0].error).toBe(PUBLIC_REQUEST_ERROR_MESSAGE);

    // ADMIN sees redacted diagnostic detail
    activeJar = adminJar;
    const adminReqRes = await getRequests(
      new NextRequest('http://localhost:3600/api/requests?scope=all')
    );
    const adminReqJson = (await adminReqRes.json()) as {
      requests: Array<{ error: string | null }>;
    };
    expect(adminReqJson.requests[0].error).toContain('Lidarr push failed');
    expect(adminReqJson.requests[0].error).not.toContain(STORED_LIDARR_KEY);
    expect(adminReqJson.requests[0].error).toContain('[REDACTED]');
  });
});
