import fs from 'node:fs/promises';
import path from 'node:path';
import axios from 'axios';

async function loadEnvIfPresent() {
  try {
    const raw = await fs.readFile(path.resolve(process.cwd(), '.env'), 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^"|"$/g, '');
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore missing .env
  }
}

function redactSecrets(text: string, extraSecrets: Array<string | undefined>): string {
  let out = text;
  for (const s of extraSecrets) {
    if (s && s.length >= 6) {
      out = out.replaceAll(s, '[REDACTED]');
    }
  }
  return out
    .replace(/([?&]apikey=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(x-api-key\s*[:=]\s*)[^\s"',;}\]]+/gi, '$1[REDACTED]');
}

async function main() {
  await loadEnvIfPresent();
  const url = (process.env.LIDARR_URL || '').replace(/\/$/, '');
  const apiKey = process.env.LIDARR_API_KEY || '';
  if (!url || /^<.*>$/.test(url)) {
    console.error('LIDARR_URL is not set in environment or .env');
    process.exit(1);
  }
  if (!apiKey || /^<.*>$/.test(apiKey)) {
    console.error('LIDARR_API_KEY is not set in environment or .env');
    process.exit(1);
  }

  const client = axios.create({
    baseURL: url,
    headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
    timeout: 30000,
  });

  const writeFixtures = process.argv.includes('--write-fixtures');
  const fixtureDir = path.resolve(process.cwd(), 'src/lib/lidarr/fixtures');

  const [status, qualityProfiles, metadataProfiles, rootFolders, queue, artistLookup, albumLookup] =
    await Promise.all([
      client.get('/api/v1/system/status'),
      client.get('/api/v1/qualityprofile'),
      client.get('/api/v1/metadataprofile'),
      client.get('/api/v1/rootfolder'),
      client.get('/api/v1/queue?page=1&pageSize=20&includeAlbum=true&includeArtist=true'),
      client.get('/api/v1/artist/lookup', { params: { term: 'Daft Punk' } }),
      client.get('/api/v1/album/lookup', { params: { term: 'Discovery Daft Punk' } }),
    ]);

  console.log('Lidarr version:', status.data?.version);
  console.log('Quality profiles:', qualityProfiles.data?.length);
  console.log('Metadata profiles:', metadataProfiles.data?.length);
  console.log('Root folders:', rootFolders.data?.map((r: { path: string }) => r.path));
  console.log('Queue records:', queue.data?.totalRecords);
  console.log('Artist lookup hits:', artistLookup.data?.length);
  console.log('Album lookup hits:', albumLookup.data?.length);

  if (writeFixtures) {
    await fs.writeFile(
      path.join(fixtureDir, 'system-status.json'),
      JSON.stringify(
        {
          appName: status.data?.appName ?? 'Lidarr',
          version: status.data?.version,
          instanceName: status.data?.instanceName ?? 'Lidarr',
        },
        null,
        2
      ) + '\n'
    );
    await fs.writeFile(
      path.join(fixtureDir, 'profiles-and-folders.json'),
      JSON.stringify(
        {
          qualityProfiles: Array.isArray(qualityProfiles.data)
            ? qualityProfiles.data.map(({ id, name }: { id: number; name: string }) => ({
                id,
                name,
              }))
            : [],
          metadataProfiles: Array.isArray(metadataProfiles.data)
            ? metadataProfiles.data.map(({ id, name }: { id: number; name: string }) => ({
                id,
                name,
              }))
            : [],
          rootFolders: Array.isArray(rootFolders.data)
            ? rootFolders.data.map(
                ({
                  id,
                  path: p,
                  accessible,
                  freeSpace,
                }: {
                  id: number;
                  path: string;
                  accessible?: boolean;
                  freeSpace?: number;
                }) => ({ id, path: p, accessible, freeSpace })
              )
            : [],
        },
        null,
        2
      ) + '\n'
    );
    await fs.writeFile(
      path.join(fixtureDir, 'artist-lookup.json'),
      JSON.stringify(artistLookup.data.slice(0, 3), null, 2) + '\n'
    );
    await fs.writeFile(
      path.join(fixtureDir, 'album-lookup.json'),
      JSON.stringify(albumLookup.data.slice(0, 3), null, 2) + '\n'
    );
    console.log('Updated live fixtures under', fixtureDir);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactSecrets(msg, [process.env.LIDARR_API_KEY]));
  process.exit(1);
});
