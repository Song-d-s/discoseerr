import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse, requireAdmin } from '@/lib/auth/session';
import {
  ConflictError,
  decideRequest,
  NotFoundError,
} from '@/lib/requests/engine';
import { assertSameOrigin, safeErrorMessage } from '@/lib/security';

export async function POST(
  request: NextRequest,
  context: RouteContext<'/api/request/[id]/decide'>
) {
  try {
    assertSameOrigin(request);
    const adminUser = await requireAdmin();
    const { id } = await context.params;
    const requestId = Number(id);
    if (!Number.isInteger(requestId) || requestId <= 0) {
      return NextResponse.json({ error: 'Invalid request id' }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as {
      action?: string;
    } | null;
    if (body?.action !== 'approve' && body?.action !== 'decline') {
      return NextResponse.json(
        { error: 'action must be "approve" or "decline"' },
        { status: 400 }
      );
    }

    const updated = await decideRequest({
      adminUser,
      requestId,
      action: body.action,
    });
    return NextResponse.json({ request: updated });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof NotFoundError || err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: safeErrorMessage(err, 'Failed to decide request') },
      { status: 500 }
    );
  }
}
