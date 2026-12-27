import { prisma } from '@/lib/db';
import { authErrorResponse, requireAdmin, sanitizeUser } from '@/lib/auth/session';
import { noStoreJson, safeErrorMessage } from '@/lib/security';
import { getSettings } from '@/lib/settings';

export async function GET() {
  try {
    await requireAdmin();
    const settings = await getSettings();
    const windowStart = new Date(
      Date.now() - settings.quotaDays * 24 * 60 * 60 * 1000
    );

    const [users, quotaCounts] = await Promise.all([
      prisma.user.findMany({
        orderBy: { createdAt: 'asc' },
        include: {
          _count: { select: { requests: true } },
        },
      }),
      prisma.request.groupBy({
        by: ['userId'],
        where: {
          createdAt: { gte: windowStart },
          status: { in: ['PENDING', 'APPROVED', 'COMPLETED'] },
        },
        _count: { _all: true },
      }),
    ]);

    const usedByUser = new Map(quotaCounts.map((q) => [q.userId, q._count._all]));

    const enriched = users.map((u) => {
      const used = usedByUser.get(u.id) ?? 0;
      const bypass = u.role === 'ADMIN' || settings.quotaLimit <= 0;
      return {
        ...sanitizeUser(u),
        totalRequests: u._count.requests,
        quota: {
          bypass,
          used,
          limit: settings.quotaLimit,
          days: settings.quotaDays,
          remaining: bypass ? null : Math.max(0, settings.quotaLimit - used),
        },
      };
    });

    return noStoreJson({ users: enriched });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to list users') },
      { status: 500 }
    );
  }
}
