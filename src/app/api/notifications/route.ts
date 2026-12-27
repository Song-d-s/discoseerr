import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import { assertSameOrigin, safeErrorMessage } from '@/lib/security';

export async function GET() {
  try {
    const user = await requireUser();
    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 40,
      }),
      prisma.notification.count({
        where: { userId: user.id, read: false },
      }),
    ]);

    return NextResponse.json({ notifications, unreadCount });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return NextResponse.json(
      { error: safeErrorMessage(err, 'Failed to load notifications') },
      { status: 500 }
    );
  }
}

async function markReadHandler(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const body = (await request.json().catch(() => null)) as {
      ids?: number[];
      all?: boolean;
    } | null;

    if (body?.all) {
      await prisma.notification.updateMany({
        where: { userId: user.id, read: false },
        data: { read: true },
      });
    } else if (Array.isArray(body?.ids) && body.ids.length > 0) {
      const validIds = body.ids.filter(
        (id): id is number => typeof id === 'number' && Number.isInteger(id)
      );
      if (validIds.length > 0) {
        await prisma.notification.updateMany({
          where: { userId: user.id, id: { in: validIds } },
          data: { read: true },
        });
      }
    }

    const unreadCount = await prisma.notification.count({
      where: { userId: user.id, read: false },
    });
    return NextResponse.json({ ok: true, unreadCount });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return NextResponse.json(
      { error: safeErrorMessage(err, 'Failed to update notifications') },
      { status: 500 }
    );
  }
}

export const POST = markReadHandler;
export const PATCH = markReadHandler;
