import { NextRequest } from 'next/server';
import { authErrorResponse, requireAdmin } from '@/lib/auth/session';
import { clearLidarrCache } from '@/lib/lidarr/client';
import {
  assertSameOrigin,
  isSameServiceOrigin,
  noStoreJson,
  parseHttpServiceUrl,
  safeErrorMessage,
  ServiceUrlError,
} from '@/lib/security';
import {
  getMaskedSettings,
  getSettings,
  isMaskedSecret,
  updateSettings,
} from '@/lib/settings';

export async function GET() {
  try {
    await requireAdmin();
    const settings = await getMaskedSettings();
    return noStoreJson({ settings });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to read settings') },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  let submittedPlexToken: string | undefined;
  let submittedLidarrApiKey: string | undefined;

  try {
    assertSameOrigin(request);
    await requireAdmin();
    const current = await getSettings();
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return noStoreJson({ error: 'Invalid settings payload' }, { status: 400 });
    }

    submittedPlexToken = typeof body.plexToken === 'string' ? body.plexToken : undefined;
    submittedLidarrApiKey =
      typeof body.lidarrApiKey === 'string' ? body.lidarrApiKey : undefined;

    let nextAppUrl: string | undefined;
    if (typeof body.appUrl === 'string') {
      nextAppUrl = body.appUrl.trim()
        ? parseHttpServiceUrl(body.appUrl, 'App URL').normalized
        : '';
    }

    let nextPlexUrl: string | undefined;
    if (typeof body.plexUrl === 'string') {
      nextPlexUrl = parseHttpServiceUrl(body.plexUrl, 'Plex URL').normalized;
    }

    let nextLidarrUrl: string | undefined;
    if (typeof body.lidarrUrl === 'string') {
      nextLidarrUrl = parseHttpServiceUrl(body.lidarrUrl, 'Lidarr URL').normalized;
    }

    const hasNewPlexToken = Boolean(
      typeof body.plexToken === 'string' &&
        body.plexToken.trim() !== '' &&
        !isMaskedSecret(body.plexToken)
    );
    if (
      nextPlexUrl !== undefined &&
      current.plexToken &&
      !isSameServiceOrigin(nextPlexUrl, current.plexUrl) &&
      !hasNewPlexToken
    ) {
      return noStoreJson(
        { error: 'Enter a new Plex token when changing the Plex server URL.' },
        { status: 400 }
      );
    }

    const hasNewLidarrApiKey = Boolean(
      typeof body.lidarrApiKey === 'string' &&
        body.lidarrApiKey.trim() !== '' &&
        !isMaskedSecret(body.lidarrApiKey)
    );
    if (
      nextLidarrUrl !== undefined &&
      current.lidarrApiKey &&
      !isSameServiceOrigin(nextLidarrUrl, current.lidarrUrl) &&
      !hasNewLidarrApiKey
    ) {
      return noStoreJson(
        { error: 'Enter a new Lidarr API key when changing the Lidarr server URL.' },
        { status: 400 }
      );
    }

    await updateSettings({
      appUrl: nextAppUrl,
      plexUrl: nextPlexUrl,
      plexToken: submittedPlexToken,
      plexMachineId:
        typeof body.plexMachineId === 'string' ? body.plexMachineId : undefined,
      plexServerName:
        typeof body.plexServerName === 'string' ? body.plexServerName : undefined,
      lidarrUrl: nextLidarrUrl,
      lidarrApiKey: submittedLidarrApiKey,
      lidarrQualityProfileId:
        typeof body.lidarrQualityProfileId === 'number' ||
        body.lidarrQualityProfileId === null
          ? (body.lidarrQualityProfileId as number | null)
          : undefined,
      lidarrMetadataProfileId:
        typeof body.lidarrMetadataProfileId === 'number' ||
        body.lidarrMetadataProfileId === null
          ? (body.lidarrMetadataProfileId as number | null)
          : undefined,
      lidarrRootFolderPath:
        typeof body.lidarrRootFolderPath === 'string' ||
        body.lidarrRootFolderPath === null
          ? (body.lidarrRootFolderPath as string | null)
          : undefined,
      quotaLimit:
        typeof body.quotaLimit === 'number' && Number.isFinite(body.quotaLimit)
          ? Math.max(0, Math.floor(body.quotaLimit))
          : undefined,
      quotaDays:
        typeof body.quotaDays === 'number' && Number.isFinite(body.quotaDays)
          ? Math.max(1, Math.floor(body.quotaDays))
          : undefined,
      autoApprove:
        typeof body.autoApprove === 'boolean' ? body.autoApprove : undefined,
      newPlexLogin:
        typeof body.newPlexLogin === 'boolean' ? body.newPlexLogin : undefined,
      setupComplete:
        typeof body.setupComplete === 'boolean' ? body.setupComplete : undefined,
    });

    clearLidarrCache();
    const settings = await getMaskedSettings();
    return noStoreJson({ settings });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof ServiceUrlError) {
      return noStoreJson({ error: err.message }, { status: 400 });
    }
    return noStoreJson(
      {
        error: safeErrorMessage(err, 'Failed to save settings', [
          submittedPlexToken,
          submittedLidarrApiKey,
        ]),
      },
      { status: 500 }
    );
  }
}
