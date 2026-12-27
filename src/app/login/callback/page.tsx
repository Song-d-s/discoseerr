'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Disc3, Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';

function CallbackContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshAuth } = useAuth();
  const pinId = searchParams.get('pinId');

  const [statusMessage, setStatusMessage] = useState('Completing Plex authentication...');
  const [error, setError] = useState<string | null>(null);
  const [popupNotified, setPopupNotified] = useState(false);

  const finalizeInTab = useCallback(
    async (id: string) => {
      for (let attempt = 0; attempt < 20; attempt++) {
        const pinRes = await fetch(`/api/auth/pin/${encodeURIComponent(id)}`, {
          cache: 'no-store',
        });
        if (pinRes.ok) {
          const pinData = (await pinRes.json()) as { authToken?: string | null };
          if (pinData.authToken) {
            setStatusMessage('Verifying authorization with Plex...');
            const loginRes = await fetch('/api/auth/plex', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ authToken: pinData.authToken }),
            });
            const loginData = (await loginRes.json()) as {
              error?: string;
              user?: { role: string };
              setupComplete?: boolean;
            };
            if (!loginRes.ok) {
              setError(loginData.error || 'Plex authentication failed.');
              return;
            }
            await refreshAuth();
            if (loginData.user?.role === 'ADMIN' && !loginData.setupComplete) {
              router.replace('/setup');
            } else {
              router.replace('/discover');
            }
            return;
          }
        }
        await new Promise((r) => setTimeout(r, 1000));
      }

      setError('Timed out waiting for Plex authorization token.');
    },
    [refreshAuth, router]
  );

  useEffect(() => {
    if (!pinId) return;

    if (window.opener && !window.opener.closed) {
      try {
        window.opener.postMessage(
          { type: 'PLEX_AUTH_CALLBACK', pinId },
          window.location.origin
        );
        const timer = setTimeout(() => {
          setPopupNotified(true);
          setStatusMessage('Authorized! Returning to Discoseerr...');
        }, 0);
        window.close();
        return () => clearTimeout(timer);
      } catch {
        // fallback to in-tab completion below
      }
    }

    const timer = setTimeout(() => {
      void finalizeInTab(pinId);
    }, 0);
    return () => clearTimeout(timer);
  }, [pinId, finalizeInTab]);

  const displayError = !pinId ? 'Missing Plex PIN reference in callback URL.' : error;

  return (
    <div className="flex min-h-screen items-center justify-center bg-brand-deep px-4 text-brand-text">
      <div className="w-full max-w-md border border-brand-mid/40 bg-brand-surface p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center bg-brand-secondary/10 text-brand-secondary">
          {displayError ? (
            <ShieldAlert className="h-7 w-7 text-brand-danger-light" />
          ) : (
            <Disc3 className="h-7 w-7" />
          )}
        </div>

        <h1 className="mt-4 text-lg font-bold text-white">Plex Sign-In</h1>

        {displayError ? (
          <div className="mt-4 space-y-4">
            <p className="border border-brand-danger/40 bg-brand-danger/10 p-3 text-sm text-brand-danger-light">
              {displayError}
            </p>
            <Link
              href="/login"
              className="inline-flex bg-brand-secondary px-4 py-2 text-sm font-semibold text-brand-deep hover:bg-brand-secondary-light clip-oblique min-h-11"
            >
              Back to Login
            </Link>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <p className="inline-flex items-center gap-2 text-sm text-brand-neutral-dark">
              <Loader2 className="h-4 w-4 animate-spin text-brand-secondary" />
              {statusMessage}
            </p>
            {popupNotified && pinId && (
              <div>
                <button
                  type="button"
                  onClick={() => void finalizeInTab(pinId)}
                  className="border border-brand-mid/50 bg-brand-surface px-4 py-2 text-xs font-medium text-brand-text hover:bg-brand-mid/40"
                >
                  Complete Sign-In in this window
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function LoginCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-brand-deep text-brand-neutral-dark">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      }
    >
      <CallbackContent />
    </Suspense>
  );
}
