import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getIronSession, type IronSession } from 'iron-session';
import type { User } from '@prisma/client';
import { ensureDbInitialized, prisma } from '@/lib/db';
import { AuthError, noStoreJson, sanitizeAvatarUrl } from '@/lib/security';
import { getSettings } from '@/lib/settings';

import {
  COOKIE_NAME,
  PIN_COOKIE_NAME,
  PIN_TTL_SECONDS,
  SESSION_TTL_SECONDS,
} from '@/lib/auth/constants';

export { AuthError, COOKIE_NAME, PIN_COOKIE_NAME, PIN_TTL_SECONDS, SESSION_TTL_SECONDS };

export interface SessionData {
  userId?: number;
  role?: 'USER' | 'ADMIN';
}

export interface SafeUser {
  id: number;
  plexId: number | null;
  plexUsername: string | null;
  email: string | null;
  avatar: string | null;
  role: 'USER' | 'ADMIN';
  createdAt: Date;
}

export function sanitizeUser(user: User): SafeUser {
  return {
    id: user.id,
    plexId: user.plexId,
    plexUsername: user.plexUsername,
    email: user.email,
    avatar: sanitizeAvatarUrl(user.avatar),
    role: user.role === 'ADMIN' ? 'ADMIN' : 'USER',
    createdAt: user.createdAt,
  };
}

interface PendingPinEntry {
  id: number;
  exp: number;
}

function signPendingPins(payloadB64: string, secret: string): Buffer {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest();
}

function decodePendingPinsCookie(
  rawCookie: string | undefined,
  secret: string
): PendingPinEntry[] {
  if (!rawCookie) return [];
  const dotIdx = rawCookie.indexOf('.');
  if (dotIdx <= 0) return [];
  const payloadB64 = rawCookie.slice(0, dotIdx);
  const sigB64 = rawCookie.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return [];

  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return [];
  }
  const expectedSig = signPendingPins(payloadB64, secret);
  if (
    actualSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(actualSig, expectedSig)
  ) {
    return [];
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed.filter(
      (entry): entry is PendingPinEntry =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof entry.id === 'number' &&
        Number.isInteger(entry.id) &&
        typeof entry.exp === 'number' &&
        entry.exp > now
    );
  } catch {
    return [];
  }
}

export async function recordPendingPin(pinId: number): Promise<void> {
  await ensureDbInitialized();
  const settings = await getSettings();
  const cookieStore = await cookies();
  const existing = decodePendingPinsCookie(
    cookieStore.get(PIN_COOKIE_NAME)?.value,
    settings.sessionSecret
  );
  const next = [
    ...existing.filter((e) => e.id !== pinId),
    { id: pinId, exp: Date.now() + PIN_TTL_SECONDS * 1000 },
  ].slice(-5);

  const payloadB64 = Buffer.from(JSON.stringify(next), 'utf8').toString('base64url');
  const sigB64 = signPendingPins(payloadB64, settings.sessionSecret).toString('base64url');

  cookieStore.set(PIN_COOKIE_NAME, `${payloadB64}.${sigB64}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true',
    path: '/',
    maxAge: PIN_TTL_SECONDS,
  });
}

export async function verifyPendingPin(pinId: number): Promise<boolean> {
  await ensureDbInitialized();
  const settings = await getSettings();
  const cookieStore = await cookies();
  const entries = decodePendingPinsCookie(
    cookieStore.get(PIN_COOKIE_NAME)?.value,
    settings.sessionSecret
  );
  return entries.some((e) => e.id === pinId);
}

export async function clearPendingPins(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(PIN_COOKIE_NAME);
}

export async function getSession(): Promise<IronSession<SessionData>> {
  await ensureDbInitialized();
  const settings = await getSettings();
  const cookieStore = await cookies();

  return getIronSession<SessionData>(cookieStore, {
    password: settings.sessionSecret,
    cookieName: COOKIE_NAME,
    ttl: SESSION_TTL_SECONDS,
    cookieOptions: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true',
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    },
  });
}

export async function getCurrentUser(): Promise<User | null> {
  const session = await getSession();
  if (!session.userId) return null;
  return prisma.user.findUnique({ where: { id: session.userId } });
}

export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) {
    throw new AuthError(401, 'Authentication required');
  }
  return user;
}

export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (user.role !== 'ADMIN') {
    throw new AuthError(403, 'Administrator access required');
  }
  return user;
}

export function authErrorResponse(err: unknown): NextResponse | null {
  if (err instanceof AuthError) {
    return noStoreJson({ error: err.message }, { status: err.status });
  }
  return null;
}
