import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse, requireUser } from '@/lib/auth/session';
import {
  LidarrApiError,
  LidarrNotConfiguredError,
  lidarrClient,
  toLidarrApiMediaCoverPath,
} from '@/lib/lidarr/client';

export async function GET(request: NextRequest) {
  try {
    await requireUser();

    const mediaPath = request.nextUrl.searchParams.get('path') || '';
    if (!toLidarrApiMediaCoverPath(mediaPath)) {
      return NextResponse.json({ error: 'Invalid media cover path' }, { status: 400 });
    }

    const { data, contentType } = await lidarrClient.fetchBinaryMedia(mediaPath);
    return new NextResponse(Buffer.from(data), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch (err) {
    const authRes = authErrorResponse(err);
    if (authRes) return authRes;
    if (err instanceof LidarrNotConfiguredError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    if (err instanceof LidarrApiError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: 'Failed to fetch cover image' }, { status: 502 });
  }
}
