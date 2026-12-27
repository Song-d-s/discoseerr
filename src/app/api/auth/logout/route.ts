import { NextRequest } from 'next/server';
import {
  authErrorResponse,
  clearPendingPins,
  getSession,
} from '@/lib/auth/session';
import { assertSameOrigin, noStoreJson } from '@/lib/security';

export async function POST(request?: NextRequest) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    session.destroy();
    await clearPendingPins();
    return noStoreJson({ ok: true });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson({ error: 'Logout failed' }, { status: 500 });
  }
}
