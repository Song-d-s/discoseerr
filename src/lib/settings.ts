import crypto from 'node:crypto';
import { ensureDbInitialized, prisma } from '@/lib/db';

export interface AppSettings {
  clientId: string;
  sessionSecret: string;
  appUrl: string;
  plexUrl: string;
  plexToken: string;
  plexMachineId: string;
  plexServerName: string;
  lidarrUrl: string;
  lidarrApiKey: string;
  lidarrQualityProfileId: number | null;
  lidarrMetadataProfileId: number | null;
  lidarrRootFolderPath: string | null;
  quotaLimit: number;
  quotaDays: number;
  autoApprove: boolean;
  newPlexLogin: boolean;
  setupComplete: boolean;
}

export interface MaskedAppSettings {
  clientId: string;
  appUrl: string;
  plexUrl: string;
  plexToken: string;
  plexTokenConfigured: boolean;
  plexMachineId: string;
  plexServerName: string;
  lidarrUrl: string;
  lidarrApiKey: string;
  lidarrApiKeyConfigured: boolean;
  lidarrQualityProfileId: number | null;
  lidarrMetadataProfileId: number | null;
  lidarrRootFolderPath: string | null;
  quotaLimit: number;
  quotaDays: number;
  autoApprove: boolean;
  newPlexLogin: boolean;
  setupComplete: boolean;
}

const SETTING_KEYS = {
  clientId: 'plex.clientId',
  sessionSecret: 'auth.sessionSecret',
  appUrl: 'app.url',
  plexUrl: 'plex.url',
  plexToken: 'plex.token',
  plexMachineId: 'plex.machineId',
  plexServerName: 'plex.serverName',
  lidarrUrl: 'lidarr.url',
  lidarrApiKey: 'lidarr.apiKey',
  lidarrQualityProfileId: 'lidarr.qualityProfileId',
  lidarrMetadataProfileId: 'lidarr.metadataProfileId',
  lidarrRootFolderPath: 'lidarr.rootFolderPath',
  quotaLimit: 'requests.quotaLimit',
  quotaDays: 'requests.quotaDays',
  autoApprove: 'requests.autoApprove',
  newPlexLogin: 'auth.newPlexLogin',
  setupComplete: 'app.setupComplete',
} as const;

type SettingKey = keyof typeof SETTING_KEYS;

const SETTINGS_CACHE_TTL_MS = 5_000;

const globalForSettings = globalThis as unknown as {
  settingsBootstrapLock?: Promise<void>;
  settingsCache?: Map<string, { expiresAt: number; value: AppSettings }>;
  bootstrappedDbs?: Set<string>;
};

export function clearSettingsCache(): void {
  globalForSettings.settingsCache?.clear();
  globalForSettings.bootstrappedDbs?.clear();
}

export function isPlaceholder(val?: string | null): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return trimmed === '' || /^<.*>$/.test(trimmed);
}

export function maskSecret(secret?: string | null): string {
  if (!secret || secret.trim() === '') return '';
  if (secret.length < 12) return '••••••••';
  return `••••••••${secret.slice(-4)}`;
}

export function isMaskedSecret(val?: string | null): boolean {
  return typeof val === 'string' && val.startsWith('••••');
}

function parseJsonValue<T>(raw: string | undefined, fallback: T): T {
  if (raw === undefined) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return (raw as unknown as T) ?? fallback;
  }
}

async function setSettingRaw(dbKey: string, value: unknown): Promise<void> {
  const encoded = JSON.stringify(value);
  await prisma.setting.upsert({
    where: { key: dbKey },
    update: { value: encoded },
    create: { key: dbKey, value: encoded },
  });
}

async function ensureBootstrapKeys(): Promise<void> {
  const dbKey = process.env.DATABASE_URL ?? 'default';
  if (!globalForSettings.bootstrappedDbs) {
    globalForSettings.bootstrappedDbs = new Set();
  }
  if (globalForSettings.bootstrappedDbs.has(dbKey)) {
    return;
  }
  if (!globalForSettings.settingsBootstrapLock) {
    globalForSettings.settingsBootstrapLock = Promise.resolve();
  }
  const run = globalForSettings.settingsBootstrapLock.then(async () => {
    if (globalForSettings.bootstrappedDbs?.has(dbKey)) return;
    const existing = await prisma.setting.findMany({
      where: {
        key: { in: [SETTING_KEYS.clientId, SETTING_KEYS.sessionSecret] },
      },
    });
    const map = new Map(existing.map((r) => [r.key, r.value]));

    const rawClientId = parseJsonValue<string>(map.get(SETTING_KEYS.clientId), '');
    if (!rawClientId) {
      await setSettingRaw(SETTING_KEYS.clientId, crypto.randomUUID());
    }

    const envSecret = !isPlaceholder(process.env.SESSION_SECRET)
      ? process.env.SESSION_SECRET!.trim()
      : '';
    const rawSessionSecret = parseJsonValue<string>(map.get(SETTING_KEYS.sessionSecret), '');
    if (envSecret.length < 32 && rawSessionSecret.length < 32) {
      await setSettingRaw(
        SETTING_KEYS.sessionSecret,
        crypto.randomBytes(32).toString('base64')
      );
    }
    globalForSettings.bootstrappedDbs?.add(dbKey);
  });
  globalForSettings.settingsBootstrapLock = run.catch(() => {});
  await run;
}

function nonPlaceholderEnv(key: string): string {
  const val = process.env[key];
  return isPlaceholder(val) ? '' : val!.trim();
}

export async function getSettings(): Promise<AppSettings> {
  const dbKey = process.env.DATABASE_URL ?? 'default';
  if (!globalForSettings.settingsCache) {
    globalForSettings.settingsCache = new Map();
  }
  const hit = globalForSettings.settingsCache.get(dbKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value;
  }

  await ensureDbInitialized();
  await ensureBootstrapKeys();

  const rows = await prisma.setting.findMany();
  const map = new Map(rows.map((r) => [r.key, r.value]));

  const read = <T>(k: SettingKey, fallback: T): T =>
    parseJsonValue<T>(map.get(SETTING_KEYS[k]), fallback);

  const envSecret = nonPlaceholderEnv('SESSION_SECRET');
  const dbSecret = read<string>('sessionSecret', '');
  const sessionSecret = envSecret.length >= 32 ? envSecret : dbSecret;

  const dbPlexUrl = read<string>('plexUrl', '');
  const dbPlexToken = read<string>('plexToken', '');
  const dbLidarrUrl = read<string>('lidarrUrl', '');
  const dbLidarrApiKey = read<string>('lidarrApiKey', '');
  const dbAppUrl = read<string>('appUrl', '');

  const value: AppSettings = {
    clientId: read<string>('clientId', ''),
    sessionSecret,
    appUrl: !isPlaceholder(dbAppUrl) ? dbAppUrl.trim() : nonPlaceholderEnv('APP_URL'),
    plexUrl: !isPlaceholder(dbPlexUrl)
      ? dbPlexUrl.trim().replace(/\/$/, '')
      : nonPlaceholderEnv('PLEX_URL').replace(/\/$/, ''),
    plexToken: !isPlaceholder(dbPlexToken) ? dbPlexToken.trim() : nonPlaceholderEnv('PLEX_TOKEN'),
    plexMachineId: read<string>('plexMachineId', '').trim(),
    plexServerName: read<string>('plexServerName', '').trim(),
    lidarrUrl: !isPlaceholder(dbLidarrUrl)
      ? dbLidarrUrl.trim().replace(/\/$/, '')
      : nonPlaceholderEnv('LIDARR_URL').replace(/\/$/, ''),
    lidarrApiKey: !isPlaceholder(dbLidarrApiKey)
      ? dbLidarrApiKey.trim()
      : nonPlaceholderEnv('LIDARR_API_KEY'),
    lidarrQualityProfileId: read<number | null>('lidarrQualityProfileId', null),
    lidarrMetadataProfileId: read<number | null>('lidarrMetadataProfileId', null),
    lidarrRootFolderPath: read<string | null>('lidarrRootFolderPath', null),
    quotaLimit: Number(read<number>('quotaLimit', 10)),
    quotaDays: Number(read<number>('quotaDays', 7)),
    autoApprove: Boolean(read<boolean>('autoApprove', true)),
    newPlexLogin: Boolean(read<boolean>('newPlexLogin', true)),
    setupComplete: Boolean(read<boolean>('setupComplete', false)),
  };

  globalForSettings.settingsCache.set(dbKey, {
    expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS,
    value,
  });

  return value;
}

export async function updateSettings(
  partial: Partial<Omit<AppSettings, 'clientId' | 'sessionSecret'>>
): Promise<AppSettings> {
  await ensureDbInitialized();

  const entries: Array<[SettingKey, unknown]> = [];
  for (const [k, v] of Object.entries(partial) as Array<[SettingKey, unknown]>) {
    if (!(k in SETTING_KEYS) || k === 'clientId' || k === 'sessionSecret') continue;
    if (v === undefined) continue;
    if ((k === 'plexToken' || k === 'lidarrApiKey') && typeof v === 'string') {
      if (v.trim() === '' || isMaskedSecret(v)) continue;
      entries.push([k, v.trim()]);
      continue;
    }
    if ((k === 'plexUrl' || k === 'lidarrUrl' || k === 'appUrl') && typeof v === 'string') {
      entries.push([k, v.trim().replace(/\/$/, '')]);
      continue;
    }
    entries.push([k, v]);
  }

  for (const [k, v] of entries) {
    await setSettingRaw(SETTING_KEYS[k], v);
  }

  globalForSettings.settingsCache?.delete(process.env.DATABASE_URL ?? 'default');
  return getSettings();
}

export async function getMaskedSettings(): Promise<MaskedAppSettings> {
  const s = await getSettings();
  return {
    clientId: s.clientId,
    appUrl: s.appUrl,
    plexUrl: s.plexUrl,
    plexToken: maskSecret(s.plexToken),
    plexTokenConfigured: Boolean(s.plexToken),
    plexMachineId: s.plexMachineId,
    plexServerName: s.plexServerName,
    lidarrUrl: s.lidarrUrl,
    lidarrApiKey: maskSecret(s.lidarrApiKey),
    lidarrApiKeyConfigured: Boolean(s.lidarrApiKey),
    lidarrQualityProfileId: s.lidarrQualityProfileId,
    lidarrMetadataProfileId: s.lidarrMetadataProfileId,
    lidarrRootFolderPath: s.lidarrRootFolderPath,
    quotaLimit: s.quotaLimit,
    quotaDays: s.quotaDays,
    autoApprove: s.autoApprove,
    newPlexLogin: s.newPlexLogin,
    setupComplete: s.setupComplete,
  };
}
