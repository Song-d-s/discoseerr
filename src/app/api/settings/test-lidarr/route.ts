import { NextRequest } from 'next/server';
import { authErrorResponse, requireAdmin } from '@/lib/auth/session';
import { LidarrApiError, LidarrClient } from '@/lib/lidarr/client';
import {
  assertSameOrigin,
  isSameServiceOrigin,
  noStoreJson,
  parseHttpServiceUrl,
  safeErrorMessage,
  ServiceUrlError,
} from '@/lib/security';
import { getSettings, isMaskedSecret } from '@/lib/settings';

export async function POST(request: NextRequest) {
  let rawLidarrKey: string | undefined;
  let storedLidarrKey = '';

  try {
    assertSameOrigin(request);
    await requireAdmin();
    const settings = await getSettings();
    storedLidarrKey = settings.lidarrApiKey;

    const body = (await request.json().catch(() => null)) as {
      lidarrUrl?: string;
      lidarrApiKey?: string;
    } | null;

    const rawLidarrUrl = (body?.lidarrUrl ?? settings.lidarrUrl).trim();
    const { normalized: lidarrUrl } = parseHttpServiceUrl(rawLidarrUrl, 'Lidarr URL');

    const hasExplicitKey = Boolean(
      body?.lidarrApiKey &&
        !isMaskedSecret(body.lidarrApiKey) &&
        body.lidarrApiKey.trim()
    );
    if (
      !hasExplicitKey &&
      settings.lidarrApiKey &&
      !isSameServiceOrigin(lidarrUrl, settings.lidarrUrl)
    ) {
      return noStoreJson(
        {
          ok: false,
          error: 'Enter a Lidarr API key when testing a different Lidarr server URL.',
        },
        { status: 400 }
      );
    }

    const lidarrApiKey = hasExplicitKey
      ? body!.lidarrApiKey!.trim()
      : settings.lidarrApiKey;
    rawLidarrKey = lidarrApiKey;

    if (!lidarrApiKey) {
      return noStoreJson(
        { ok: false, error: 'Lidarr URL and API key are required' },
        { status: 400 }
      );
    }

    const client = new LidarrClient({ url: lidarrUrl, apiKey: lidarrApiKey });
    const [status, qualityProfiles, metadataProfiles, rootFolders] =
      await Promise.all([
        client.getSystemStatus(),
        client.getQualityProfiles(),
        client.getMetadataProfiles(),
        client.getRootFolders(),
      ]);

    return noStoreJson({
      ok: true,
      version: status.version,
      appName: status.appName ?? 'Lidarr',
      qualityProfiles,
      metadataProfiles,
      rootFolders,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof ServiceUrlError) {
      return noStoreJson({ ok: false, error: err.message }, { status: 400 });
    }
    if (err instanceof LidarrApiError) {
      return noStoreJson(
        {
          ok: false,
          error: safeErrorMessage(err, 'Failed to connect to Lidarr', [
            rawLidarrKey,
            storedLidarrKey,
          ]),
        },
        { status: err.status }
      );
    }
    return noStoreJson(
      {
        ok: false,
        error: safeErrorMessage(err, 'Failed to connect to Lidarr', [
          rawLidarrKey,
          storedLidarrKey,
        ]),
      },
      { status: 502 }
    );
  }
}
