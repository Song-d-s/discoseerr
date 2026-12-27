import { NextRequest } from 'next/server';
import { authErrorResponse, requireAdmin } from '@/lib/auth/session';
import { fetchPlexServerIdentity, getPlexAccount } from '@/lib/auth/plex';
import {
  assertSameOrigin,
  isSameServiceOrigin,
  noStoreJson,
  parseHttpServiceUrl,
  safeErrorMessage,
  ServiceUrlError,
} from '@/lib/security';
import { getSettings, isMaskedSecret, updateSettings } from '@/lib/settings';

export async function POST(request: NextRequest) {
  let rawPlexToken: string | undefined;
  let storedPlexToken = '';

  try {
    assertSameOrigin(request);
    await requireAdmin();
    const settings = await getSettings();
    storedPlexToken = settings.plexToken;

    const body = (await request.json().catch(() => null)) as {
      plexUrl?: string;
      plexToken?: string;
    } | null;

    const rawPlexUrl = (body?.plexUrl ?? settings.plexUrl).trim();
    const { normalized: plexUrl } = parseHttpServiceUrl(rawPlexUrl, 'Plex URL');

    const hasExplicitToken = Boolean(
      body?.plexToken && !isMaskedSecret(body.plexToken) && body.plexToken.trim()
    );
    if (
      !hasExplicitToken &&
      settings.plexToken &&
      !isSameServiceOrigin(plexUrl, settings.plexUrl)
    ) {
      return noStoreJson(
        {
          ok: false,
          error: 'Enter a Plex token when testing a different Plex server URL.',
        },
        { status: 400 }
      );
    }

    const plexToken = hasExplicitToken
      ? body!.plexToken!.trim()
      : settings.plexToken;
    rawPlexToken = plexToken;

    const identity = await fetchPlexServerIdentity(plexUrl, plexToken);
    let account = null;
    if (plexToken) {
      account = await getPlexAccount(plexToken).catch(() => null);
    }

    if (isSameServiceOrigin(plexUrl, settings.plexUrl)) {
      await updateSettings({ plexMachineId: identity.machineIdentifier });
    }

    return noStoreJson({
      ok: true,
      machineIdentifier: identity.machineIdentifier,
      version: identity.version,
      account,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof ServiceUrlError) {
      return noStoreJson({ ok: false, error: err.message }, { status: 400 });
    }
    return noStoreJson(
      {
        ok: false,
        error: safeErrorMessage(err, 'Failed to connect to Plex', [
          rawPlexToken,
          storedPlexToken,
        ]),
      },
      { status: 502 }
    );
  }
}
