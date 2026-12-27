import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import { invalidateUserDiscoveryCache } from '@/lib/discovery/engine';
import { LidarrApiError, LidarrNotConfiguredError } from '@/lib/lidarr/client';
import {
  ConflictError,
  createMusicRequest,
  NotFoundError,
  QuotaExceededError,
  ValidationError,
} from '@/lib/requests/engine';
import { assertSameOrigin, safeErrorMessage } from '@/lib/security';

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const body = (await request.json().catch(() => null)) as {
      type?: string;
      foreignArtistId?: string;
      foreignAlbumId?: string;
      qualityProfileId?: number;
    } | null;

    if (!body?.type) {
      return NextResponse.json({ error: 'type is required' }, { status: 400 });
    }

    const qualityProfileId =
      typeof body.qualityProfileId === 'number' &&
      Number.isInteger(body.qualityProfileId)
        ? body.qualityProfileId
        : undefined;

    const result = await createMusicRequest({
      user,
      type: body.type,
      foreignArtistId: body.foreignArtistId,
      foreignAlbumId: body.foreignAlbumId,
      qualityProfileId,
    });

    invalidateUserDiscoveryCache(user.id);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof QuotaExceededError) {
      return NextResponse.json(
        { error: err.message, quota: err.quota },
        { status: err.status }
      );
    }
    if (
      err instanceof ValidationError ||
      err instanceof NotFoundError ||
      err instanceof ConflictError
    ) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof LidarrNotConfiguredError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    if (err instanceof LidarrApiError) {
      return NextResponse.json(
        { error: safeErrorMessage(err, 'Failed to create request') },
        { status: err.status }
      );
    }
    return NextResponse.json(
      { error: safeErrorMessage(err, 'Failed to create request') },
      { status: 500 }
    );
  }
}
