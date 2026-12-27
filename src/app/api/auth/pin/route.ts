import { NextRequest } from 'next/server';
import { createPlexPin } from '@/lib/auth/plex';
import { authErrorResponse, recordPendingPin } from '@/lib/auth/session';
import {
  assertSameOrigin,
  noStoreJson,
  parseHttpServiceUrl,
  safeErrorMessage,
  ServiceUrlError,
} from '@/lib/security';
import { getSettings } from '@/lib/settings';

export async function POST(request: NextRequest) {
  try {
    const settings = await getSettings();
    assertSameOrigin(request, settings.appUrl);

    let forwardOrigin: string;
    if (settings.appUrl) {
      forwardOrigin = parseHttpServiceUrl(settings.appUrl, 'App URL').origin;
    } else {
      const rawProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
      const proto =
        rawProto === 'https' || rawProto === 'http'
          ? rawProto
          : request.nextUrl.protocol.replace(/:$/, '') || 'http';
      const host =
        request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
        request.headers.get('host')?.trim() ||
        request.nextUrl.host;
      forwardOrigin = parseHttpServiceUrl(`${proto}://${host}`, 'Origin').origin;
    }

    const pin = await createPlexPin(forwardOrigin);
    await recordPendingPin(pin.id);
    return noStoreJson(pin);
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof ServiceUrlError) {
      return noStoreJson({ error: err.message }, { status: err.status });
    }
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to create Plex auth PIN') },
      { status: 502 }
    );
  }
}
