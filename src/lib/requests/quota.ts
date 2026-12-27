import { ensureDbInitialized, prisma } from '@/lib/db';
import { getSettings } from '@/lib/settings';

export interface QuotaStatus {
  bypass: boolean;
  used: number;
  limit: number;
  days: number;
  remaining: number | null;
}

export async function getUserQuota(userId: number, role: string): Promise<QuotaStatus> {
  await ensureDbInitialized();
  const settings = await getSettings();
  const limit = settings.quotaLimit;
  const days = settings.quotaDays;
  const windowStart = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const used = await prisma.request.count({
    where: {
      userId,
      createdAt: { gte: windowStart },
      status: { in: ['PENDING', 'APPROVED', 'COMPLETED'] },
    },
  });

  if (role === 'ADMIN' || limit <= 0) {
    return {
      bypass: true,
      used,
      limit,
      days,
      remaining: null,
    };
  }

  return {
    bypass: false,
    used,
    limit,
    days,
    remaining: Math.max(0, limit - used),
  };
}
