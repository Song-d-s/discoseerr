import { NextRequest } from 'next/server';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import { invalidateUserDiscoveryCache } from '@/lib/discovery/engine';
import {
  deleteDiscoveryFeedback,
  resetDismissedDiscoveryFeedback,
  upsertDiscoveryFeedback,
} from '@/lib/discovery/store';
import { assertSameOrigin, noStoreJson, safeErrorMessage } from '@/lib/security';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const body = (await request.json().catch(() => null)) as {
      foreignArtistId?: unknown;
      artistName?: unknown;
      action?: unknown;
    } | null;

    if (body?.action === 'RESET_DISMISSED') {
      await resetDismissedDiscoveryFeedback(user.id);
      invalidateUserDiscoveryCache(user.id);
      return noStoreJson({ ok: true });
    }

    const action = body?.action;
    if (action !== 'TUNE_IN' && action !== 'DISMISS') {
      return noStoreJson(
        { error: 'action must be TUNE_IN, DISMISS, or RESET_DISMISSED' },
        { status: 400 }
      );
    }

    const foreignArtistId =
      typeof body?.foreignArtistId === 'string'
        ? body.foreignArtistId.trim().toLowerCase()
        : '';
    if (!UUID_RE.test(foreignArtistId)) {
      return noStoreJson({ error: 'Valid foreignArtistId is required' }, { status: 400 });
    }

    const artistName =
      typeof body?.artistName === 'string' ? body.artistName.trim() : '';
    if (!artistName || artistName.length > 200) {
      return noStoreJson(
        { error: 'artistName must be between 1 and 200 characters' },
        { status: 400 }
      );
    }

    const feedback = await upsertDiscoveryFeedback({
      userId: user.id,
      foreignArtistId,
      artistName,
      action,
    });

    invalidateUserDiscoveryCache(user.id);
    return noStoreJson({ ok: true, feedback });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to save discovery feedback') },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();

    let rawMbid = request.nextUrl.searchParams.get('mbid') ?? '';
    if (!rawMbid) {
      const body = (await request.json().catch(() => null)) as {
        foreignArtistId?: unknown;
      } | null;
      if (typeof body?.foreignArtistId === 'string') {
        rawMbid = body.foreignArtistId;
      }
    }

    const foreignArtistId = rawMbid.trim().toLowerCase();
    if (!UUID_RE.test(foreignArtistId)) {
      return noStoreJson({ error: 'Valid foreignArtistId is required' }, { status: 400 });
    }

    await deleteDiscoveryFeedback(user.id, foreignArtistId);
    invalidateUserDiscoveryCache(user.id);
    return noStoreJson({ ok: true });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    return noStoreJson(
      { error: safeErrorMessage(err, 'Failed to remove discovery feedback') },
      { status: 500 }
    );
  }
}
