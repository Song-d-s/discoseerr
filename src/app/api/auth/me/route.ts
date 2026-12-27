import { prisma } from '@/lib/db';
import { getCurrentUser, sanitizeUser } from '@/lib/auth/session';
import { noStoreJson } from '@/lib/security';
import { getSettings } from '@/lib/settings';
import { getUserQuota } from '@/lib/requests/quota';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return noStoreJson({ error: 'Not authenticated' }, { status: 401 });
  }

  const [quota, unreadNotifications, settings] = await Promise.all([
    getUserQuota(user.id, user.role),
    prisma.notification.count({
      where: { userId: user.id, read: false },
    }),
    getSettings(),
  ]);

  return noStoreJson({
    user: sanitizeUser(user),
    quota,
    unreadNotifications,
    setupComplete: Boolean(settings.setupComplete || settings.lidarrApiKey),
  });
}
