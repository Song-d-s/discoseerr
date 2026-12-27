import { NextRequest } from 'next/server';
import type { User } from '@prisma/client';
import { ensureDbInitialized, prisma } from '@/lib/db';
import { assertSameOrigin, noStoreJson, safeErrorMessage } from '@/lib/security';
import { getSettings, updateSettings } from '@/lib/settings';
import {
  checkUserPlexServerAccess,
  ensurePlexMachineId,
  fetchPlexServerIdentity,
  getPlexAccount,
} from '@/lib/auth/plex';
import {
  authErrorResponse,
  clearPendingPins,
  getSession,
  sanitizeUser,
} from '@/lib/auth/session';

const globalForAuth = globalThis as unknown as {
  plexLoginLock?: Promise<void>;
};

async function withLoginLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalForAuth.plexLoginLock ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalForAuth.plexLoginLock = prev.then(() => next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function findExistingUser(plexId: number, email: string | null): Promise<User | null> {
  const byPlexId = await prisma.user.findUnique({ where: { plexId } });
  if (byPlexId) return byPlexId;

  if (!email) return null;
  const lower = email.toLowerCase();
  const users = await prisma.user.findMany();
  return users.find((u) => u.email?.toLowerCase() === lower) ?? null;
}

export async function POST(request: NextRequest) {
  let authToken = '';
  try {
    const initialSettings = await getSettings();
    assertSameOrigin(request, initialSettings.appUrl);

    const body = (await request.json().catch(() => null)) as { authToken?: unknown } | null;
    authToken = typeof body?.authToken === 'string' ? body.authToken.trim() : '';
    if (!authToken) {
      return noStoreJson({ error: 'authToken is required' }, { status: 400 });
    }

    const account = await getPlexAccount(authToken);

    const result = await withLoginLock(async () => {
      await ensureDbInitialized();
      let settings = await getSettings();
      const userCount = await prisma.user.count();

      let user: User;

      if (userCount === 0) {
        user = await prisma.user.create({
          data: {
            plexId: account.id,
            plexUsername: account.username,
            email: account.email,
            avatar: account.thumb,
            plexToken: authToken,
            role: 'ADMIN',
          },
        });

        const patch: { plexToken?: string; plexMachineId?: string } = {};
        if (!settings.plexToken) {
          patch.plexToken = authToken;
        }
        if (!settings.plexMachineId && settings.plexUrl) {
          try {
            const identity = await fetchPlexServerIdentity(settings.plexUrl, authToken);
            patch.plexMachineId = identity.machineIdentifier;
          } catch {
            // Plex server identity check is best-effort during first login
          }
        }
        if (Object.keys(patch).length > 0) {
          settings = await updateSettings(patch);
        }
      } else {
        const existingUser = await findExistingUser(account.id, account.email);
        const mainAdmin = await prisma.user.findFirst({
          where: { role: 'ADMIN' },
          orderBy: { id: 'asc' },
        });
        const mainToken = settings.plexToken || mainAdmin?.plexToken || '';

        const isAdminAccount =
          existingUser?.role === 'ADMIN' ||
          (mainAdmin?.plexId !== null && mainAdmin?.plexId === account.id);

        if (isAdminAccount) {
          const target = existingUser ?? mainAdmin!;
          user = await prisma.user.update({
            where: { id: target.id },
            data: {
              plexId: account.id,
              plexUsername: account.username,
              email: account.email ?? target.email,
              avatar: account.thumb ?? target.avatar,
              plexToken: authToken,
            },
          });

          if (!settings.plexToken || mainAdmin?.id === target.id) {
            const patch: { plexToken: string; plexMachineId?: string } = {
              plexToken: authToken,
            };
            if (!settings.plexMachineId && settings.plexUrl) {
              try {
                const identity = await fetchPlexServerIdentity(settings.plexUrl, authToken);
                patch.plexMachineId = identity.machineIdentifier;
              } catch {
                // ignore transient Plex server probe errors
              }
            }
            settings = await updateSettings(patch);
          }
        } else {
          if (!existingUser && !settings.newPlexLogin) {
            return {
              error: 'New Plex user sign-in is disabled by the administrator.',
              status: 403 as const,
            };
          }

          if (!mainToken) {
            return {
              error: 'Plex server owner token is not configured yet.',
              status: 403 as const,
            };
          }

          let machineId: string;
          try {
            machineId = await ensurePlexMachineId();
          } catch {
            return {
              error: 'Unable to verify Plex server machine identity.',
              status: 503 as const,
            };
          }

          const hasAccess = await checkUserPlexServerAccess(account, mainToken, machineId);
          if (!hasAccess) {
            return {
              error: 'Your Plex account does not have access to this Plex server.',
              status: 403 as const,
            };
          }

          if (existingUser) {
            user = await prisma.user.update({
              where: { id: existingUser.id },
              data: {
                plexId: account.id,
                plexUsername: account.username,
                email: account.email ?? existingUser.email,
                avatar: account.thumb ?? existingUser.avatar,
                plexToken: null,
              },
            });
          } else {
            user = await prisma.user.create({
              data: {
                plexId: account.id,
                plexUsername: account.username,
                email: account.email,
                avatar: account.thumb,
                plexToken: null,
                role: 'USER',
              },
            });
          }
        }
      }

      const setupComplete = Boolean(settings.setupComplete || settings.lidarrApiKey);
      return { user, setupComplete };
    });

    if ('error' in result) {
      return noStoreJson({ error: result.error }, { status: result.status });
    }

    const session = await getSession();
    session.userId = result.user.id;
    session.role = result.user.role === 'ADMIN' ? 'ADMIN' : 'USER';
    await session.save();
    await clearPendingPins();

    return noStoreJson({
      user: sanitizeUser(result.user),
      setupComplete: result.setupComplete,
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Plex authentication failed', [authToken]) },
      { status: 401 }
    );
  }
}
