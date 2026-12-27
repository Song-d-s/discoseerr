import axios from 'axios';
import { ensureDbInitialized, prisma } from '@/lib/db';
import { noStoreJson } from '@/lib/security';
import { getSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

async function probePlex(url: string | undefined): Promise<string> {
  if (!url) return 'unconfigured';
  try {
    const res = await axios.get(`${url.replace(/\/$/, '')}/identity`, {
      timeout: 4000,
      validateStatus: () => true,
    });
    return res.status >= 200 && res.status < 500 ? 'reachable' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

async function probeLidarr(
  url: string | undefined,
  apiKey: string
): Promise<{ status: string; auth: string }> {
  if (!url) return { status: 'unconfigured', auth: 'unconfigured' };
  const target = `${url.replace(/\/$/, '')}/api/v1/system/status`;

  if (apiKey) {
    try {
      const res = await axios.get(target, {
        headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        timeout: 4000,
        validateStatus: () => true,
      });
      if (res.status >= 200 && res.status < 300) {
        return { status: 'reachable', auth: 'authenticated' };
      }
      if (res.status === 401 || res.status === 403) {
        return { status: 'unauthorized', auth: 'unauthorized' };
      }
      return { status: 'unreachable', auth: 'unreachable' };
    } catch {
      return { status: 'unreachable', auth: 'unreachable' };
    }
  }

  try {
    const res = await axios.get(target, {
      timeout: 4000,
      validateStatus: () => true,
    });
    return res.status >= 200 && res.status < 500
      ? { status: 'reachable', auth: 'unconfigured' }
      : { status: 'unreachable', auth: 'unreachable' };
  } catch {
    return { status: 'unreachable', auth: 'unreachable' };
  }
}

export async function GET() {
  await ensureDbInitialized();
  const [settings, adminCount] = await Promise.all([
    getSettings(),
    prisma.user.count({ where: { role: 'ADMIN' } }),
  ]);

  const [plex, lidarrResult] = await Promise.all([
    probePlex(settings.plexUrl),
    probeLidarr(settings.lidarrUrl, settings.lidarrApiKey),
  ]);

  return noStoreJson({
    app: 'discoseerr',
    version: process.env.npm_package_version ?? '0.1.0',
    uptimeSeconds: Math.round(process.uptime()),
    integrations: {
      plex,
      lidarr: lidarrResult.status,
    },
    auth: {
      plexTokenConfigured: Boolean(settings.plexToken),
      lidarr: lidarrResult.auth,
    },
    setup: {
      hasAdmin: adminCount > 0,
      lidarrConfigured: Boolean(settings.lidarrApiKey),
      setupComplete: Boolean(settings.setupComplete || settings.lidarrApiKey),
    },
    timestamp: new Date().toISOString(),
  });
}
