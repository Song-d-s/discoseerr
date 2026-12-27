import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { authErrorResponse, requireAdmin, sanitizeUser } from '@/lib/auth/session';
import { assertSameOrigin, noStoreJson, safeErrorMessage } from '@/lib/security';

export async function PATCH(
  request: NextRequest,
  context: RouteContext<'/api/users/[id]'>
) {
  try {
    assertSameOrigin(request);
    await requireAdmin();
    const { id } = await context.params;
    const targetId = Number(id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return noStoreJson({ error: 'Invalid user id' }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as {
      role?: string;
    } | null;
    if (body?.role !== 'ADMIN' && body?.role !== 'USER') {
      return noStoreJson(
        { error: 'role must be ADMIN or USER' },
        { status: 400 }
      );
    }

    const target = await prisma.user.findUnique({ where: { id: targetId } });
    if (!target) {
      return noStoreJson({ error: 'User not found' }, { status: 404 });
    }

    if (target.role === 'ADMIN' && body.role === 'USER') {
      const adminCount = await prisma.user.count({ where: { role: 'ADMIN' } });
      if (adminCount <= 1) {
        return noStoreJson(
          { error: 'Cannot demote the last remaining administrator' },
          { status: 409 }
        );
      }
    }

    const updated = await prisma.user.update({
      where: { id: targetId },
      data: {
        role: body.role,
        ...(body.role === 'USER' ? { plexToken: null } : {}),
      },
    });

    return noStoreJson({ user: sanitizeUser(updated) });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to update user') },
      { status: 500 }
    );
  }
}
