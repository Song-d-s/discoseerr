'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Disc3, ExternalLink, Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';

interface StatusResponse {
  integrations: {
    plex: string;
    lidarr: string;
  };
}

export default function LoginPage() {
  const router = useRouter();
  const { user, setupComplete, refreshAuth } = useAuth();
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popupRef = useRef<Window | null>(null);
  const activePinRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (user) {
      router.replace(user.role === 'ADMIN' && !setupComplete ? '/setup' : '/discover');
    }
  }, [user, setupComplete, router]);

  useEffect(() => {
    fetch('/api/status', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setStatus(data as StatusResponse);
      })
      .catch(() => {});
  }, []);

  const completePlexLogin = useCallback(
    async (authToken: string) => {
      stopPolling();
      try {
        popupRef.current?.close();
      } catch {
        // ignore cross-origin window close warnings
      }

      const res = await fetch('/api/auth/plex', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authToken }),
      });
      const data = (await res.json()) as {
        error?: string;
        user?: { role: string };
        setupComplete?: boolean;
      };

      if (!res.ok) {
        setError(data.error || 'Plex sign-in was rejected.');
        setLoading(false);
        return;
      }

      await refreshAuth();
      if (data.user?.role === 'ADMIN' && !data.setupComplete) {
        router.replace('/setup');
      } else {
        router.replace('/discover');
      }
    },
    [refreshAuth, router, stopPolling]
  );

  const checkPinOnce = useCallback(
    async (pinId: number) => {
      try {
        const res = await fetch(`/api/auth/pin/${pinId}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { authToken?: string | null };
        if (data.authToken) {
          await completePlexLogin(data.authToken);
        }
      } catch {
        // retry on next interval
      }
    },
    [completePlexLogin]
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as { type?: string; pinId?: string } | null;
      if (payload?.type === 'PLEX_AUTH_CALLBACK') {
        const pid = Number(payload.pinId) || activePinRef.current;
        if (pid) {
          void checkPinOnce(pid);
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPolling();
    };
  }, [checkPinOnce, stopPolling]);

  const startPlexSignIn = async () => {
    setError(null);
    setPopupBlocked(false);
    setLoading(true);
    stopPolling();

    try {
      const res = await fetch('/api/auth/pin', { method: 'POST' });
      const data = (await res.json()) as {
        id?: number;
        authUrl?: string;
        error?: string;
      };

      if (!res.ok || !data.id || !data.authUrl) {
        setError(data.error || 'Failed to start Plex sign-in.');
        setLoading(false);
        return;
      }

      const pinId = data.id;
      activePinRef.current = pinId;
      setPendingAuthUrl(data.authUrl);

      const width = 600;
      const height = 720;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

      const popup = window.open(
        data.authUrl,
        'DiscoseerrPlexAuth',
        `width=${width},height=${height},left=${left},top=${top},toolbar=no,menubar=no`
      );

      if (!popup || popup.closed) {
        setPopupBlocked(true);
      } else {
        popupRef.current = popup;
      }

      pollTimerRef.current = setInterval(() => {
        void checkPinOnce(pinId);
      }, 1500);
    } catch {
      setError('Network error while contacting Discoseerr.');
      setLoading(false);
    }
  };

  return (
    <div className="bg-dot-grid relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-brand-deep px-4 py-12 text-brand-neutral">
      <span
        className="pointer-events-none absolute -top-32 -right-24 h-80 w-80 rotate-45 bg-brand-secondary/5"
        aria-hidden="true"
      />

      <div className="relative w-full max-w-md border border-brand-mid/40 bg-brand-surface p-8">
        <div className="flex flex-col items-start">
          <div className="flex items-center gap-3">
            <span
              className="clip-oblique-sm flex h-11 w-11 items-center justify-center bg-brand-secondary text-brand-deep"
              aria-hidden="true"
            >
              <Disc3 className="h-5 w-5" strokeWidth={2.25} />
            </span>
            <span>
              <span className="block font-display text-lg font-bold tracking-tight text-white">
                Discoseerr
              </span>
              <span className="block font-mono text-[10px] tracking-[0.2em] text-brand-muted uppercase">
                Family Portal
              </span>
            </span>
          </div>
          <h1 className="mt-6 font-display text-2xl font-bold tracking-tight text-white">
            Sign in to request music
          </h1>
          <p className="mt-2 text-sm text-brand-muted">
            Use your Plex account to browse and request artists &amp; albums for the family library.
          </p>
        </div>

        {error && (
          <div className="mt-6 flex items-start gap-2.5 border border-brand-danger/40 bg-brand-danger/10 p-3.5 text-sm text-brand-danger-light">
            <ShieldAlert className="mt-0.5 h-4.5 w-4.5 shrink-0 text-brand-danger-light" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-7 space-y-3">
          <button
            type="button"
            disabled={loading}
            onClick={() => void startPlexSignIn()}
            className="clip-oblique flex h-11 w-full items-center justify-center gap-2.5 bg-brand-secondary px-5 font-display text-sm font-semibold text-brand-deep transition-colors hover:bg-brand-secondary-light hover:shadow-[0_0_20px_var(--glow-secondary)] disabled:opacity-70 min-h-11"
          >
            {loading ? (
              <>
                <Loader2 className="h-4.5 w-4.5 animate-spin" />
                Waiting for Plex authorization...
              </>
            ) : (
              'Sign in with Plex'
            )}
          </button>

          {pendingAuthUrl && (
            <a
              href={pendingAuthUrl}
              className="flex h-10 w-full items-center justify-center gap-2 border border-brand-mid/50 bg-brand-surface text-xs font-medium text-brand-text transition hover:bg-brand-mid/40"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {popupBlocked ? 'Popup blocked — Continue in this tab' : 'Open Plex login in this tab'}
            </a>
          )}
        </div>

        <div className="mt-8 flex items-center justify-center gap-6 border-t border-brand-mid/40 pt-5 font-mono text-[10px] tracking-[0.15em] text-brand-muted uppercase">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${ status?.integrations.plex === 'reachable' ? 'bg-brand-accent' : 'bg-brand-mid' }`}
            />
            <span>Plex {status?.integrations.plex ?? 'checking'}</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${ status?.integrations.lidarr === 'reachable' ? 'bg-brand-accent' : status?.integrations.lidarr === 'unauthorized' ? 'bg-brand-warn' : 'bg-brand-mid' }`}
            />
            <span>Lidarr {status?.integrations.lidarr ?? 'checking'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
