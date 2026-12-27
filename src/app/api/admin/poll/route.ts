import { NextRequest } from 'next/server';
import { authErrorResponse, requireAdmin } from '@/lib/auth/session';
import { pollApprovedRequests } from '@/lib/scheduler/poller';
import { assertSameOrigin, noStoreJson, safeErrorMessage } from '@/lib/security';

export async function POST(request?: NextRequest) {
  try {
    assertSameOrigin(request);
    await requireAdmin();
    const result = await pollApprovedRequests();
    return noStoreJson(result);
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Poll failed') },
      { status: 500 }
    );
  }
}
