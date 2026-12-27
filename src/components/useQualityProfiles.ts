'use client';

import { useEffect, useState } from 'react';

export interface QualityProfileOption {
  id: number;
  name: string;
}

interface QualityProfilesResponse {
  qualityProfiles?: QualityProfileOption[];
  defaultQualityProfileId?: number | null;
}

export interface QualityProfilesState {
  profiles: QualityProfileOption[];
  defaultId: number | null;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: (QualityProfilesState & { fetchedAt: number }) | null = null;
let inflight: Promise<QualityProfilesState | null> | null = null;

async function fetchQualityProfiles(): Promise<QualityProfilesState | null> {
  try {
    const res = await fetch('/api/lidarr/profiles', { cache: 'no-store' });
    if (!res.ok) return null;
    const json = (await res.json()) as QualityProfilesResponse;
    const profiles = json.qualityProfiles ?? [];
    if (profiles.length === 0) return null;
    const defaultId =
      json.defaultQualityProfileId != null &&
      profiles.some((p) => p.id === json.defaultQualityProfileId)
        ? json.defaultQualityProfileId
        : profiles[0].id;
    return { profiles, defaultId };
  } catch {
    return null;
  }
}

/**
 * Lidarr quality profiles for the request UI. Cached at module level for
 * 5 minutes so mounting several pickers does not refetch (the Lidarr client
 * already caches the underlying call for 1h server-side). On failure the
 * list stays empty: pickers hide themselves and requests silently fall back
 * to the app's default profile server-side.
 */
export function useQualityProfiles(): QualityProfilesState & {
  loading: boolean;
} {
  const [state, setState] = useState<QualityProfilesState & { loading: boolean }>(
    () =>
      cache
        ? { profiles: cache.profiles, defaultId: cache.defaultId, loading: false }
        : { profiles: [], defaultId: null, loading: true }
  );

  useEffect(() => {
    let active = true;
    // Fresh cache was already served by the useState initializer — nothing to do.
    if (cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return;
    if (!inflight) {
      inflight = fetchQualityProfiles().then((data) => {
        if (data) {
          cache = { ...data, fetchedAt: Date.now() };
        }
        return data;
      });
      inflight.finally(() => {
        inflight = null;
      });
    }
    void inflight.then((data) => {
      if (!active) return;
      setState(
        data
          ? { profiles: data.profiles, defaultId: data.defaultId, loading: false }
          : { profiles: [], defaultId: null, loading: false }
      );
    });
    return () => {
      active = false;
    };
  }, []);

  return state;
}
