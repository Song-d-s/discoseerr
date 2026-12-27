import { NextRequest } from 'next/server';
import { pollPlexPin } from '@/lib/auth/plex';
import { verifyPendingPin } from '@/lib/auth/session';
import { noStoreJson, safeErrorMessage } from '@/lib/security';

export async function GET(
  _request: NextRequest,
  context: RouteContext<'/api/auth/pin/[id]'>
) {
  try {
    const { id } = await context.params;
    if (!id || !/^\d+$/.test(id)) {
      return noStoreJson({ error: 'Invalid PIN id' }, { status: 400 });
    }
    if (!(await verifyPendingPin(Number(id)))) {
      return noStoreJson({ error: 'PIN poll session mismatch' }, { status: 403 });
    }
    const status = await pollPlexPin(id);
    return noStoreJson(status);
  } catch (err) {
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to poll Plex auth PIN') },
      { status: 502 }
    );
  }
}
