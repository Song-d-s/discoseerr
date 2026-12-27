import { authErrorResponse, requireUser } from '@/lib/auth/session';
import {
  LidarrApiError,
  LidarrNotConfiguredError,
  lidarrClient,
} from '@/lib/lidarr/client';
import { noStoreJson, safeErrorMessage } from '@/lib/security';
import { getSettings } from '@/lib/settings';

/**
 * Quality profiles selectable at request time. Available to every logged-in
 * user (the request modals render the picker); names and ids only — never
 * any Lidarr connection detail. The Lidarr client caches the underlying
 * call for 1h, so this endpoint is cheap to poll per modal open.
 */
export async function GET() {
  try {
    await requireUser();

    const [profiles, settings] = await Promise.all([
      lidarrClient.getQualityProfiles(),
      getSettings(),
    ]);

    const defaultQualityProfileId =
      settings.lidarrQualityProfileId &&
      profiles.some((p) => p.id === settings.lidarrQualityProfileId)
        ? settings.lidarrQualityProfileId
        : (profiles[0]?.id ?? null);

    return noStoreJson({
      qualityProfiles: profiles.map((p) => ({ id: p.id, name: p.name })),
      defaultQualityProfileId,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof LidarrNotConfiguredError) {
      return noStoreJson({ error: err.message }, { status: 503 });
    }
    if (err instanceof LidarrApiError) {
      return noStoreJson(
        { error: safeErrorMessage(err, 'Failed to load quality profiles') },
        { status: err.status }
      );
    }
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to load quality profiles') },
      { status: 500 }
    );
  }
}
