'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, LogOut, ShieldCheck, User as UserIcon } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { useAuth } from '@/components/AuthProvider';

interface MyRequestItem {
  id: number;
  type: string;
  status: string;
  createdAt: string;
  artist: { foreignArtistId: string; title: string };
  album: { foreignAlbumId: string; title: string } | null;
}

export default function ProfilePage() {
  const { user, quota, logout } = useAuth();
  const [requests, setRequests] = useState<MyRequestItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/requests?scope=mine', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.requests) setRequests(data.requests);
      })
      .finally(() => setLoading(false));
  }, []);

  const quotaPct =
    quota && !quota.bypass && quota.limit > 0
      ? Math.min(100, Math.round((quota.used / quota.limit) * 100))
      : 0;

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="border border-brand-mid/40 bg-brand-surface/80 p-6">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              {user?.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={user.avatar}
                  alt={user.plexUsername ?? 'User'}
                  referrerPolicy="no-referrer"
                  className="h-16 w-16 object-cover ring-2 ring-brand-secondary/40"
                />
              ) : (
                <div className="flex h-16 w-16 items-center justify-center bg-brand-secondary/20 text-brand-secondary-light">
                  <UserIcon className="h-8 w-8" />
                </div>
              )}
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-white">
                    {user?.plexUsername ?? 'Plex User'}
                  </h1>
                  <span className="inline-flex items-center gap-1 border border-brand-secondary-light/30 bg-brand-secondary/15 px-2.5 py-0.5 text-[11px] font-semibold text-brand-secondary-light">
                    {user?.role === 'ADMIN' && <ShieldCheck className="h-3 w-3" />}
                    {user?.role ?? 'USER'}
                  </span>
                </div>
                {user?.email && (
                  <p className="mt-0.5 text-xs text-brand-muted">{user.email}</p>
                )}
                {user?.createdAt && (
                  <p className="mt-1 text-[11px] text-brand-muted">
                    Joined {new Date(user.createdAt).toLocaleDateString()}
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center justify-center gap-2 border border-brand-mid/40 bg-brand-surface px-4 py-2 text-xs font-semibold text-brand-text hover:bg-brand-danger/15 hover:text-brand-danger-light"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>

          {quota && (
            <div className="mt-6 border border-brand-mid/40 bg-brand-deep/60 p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-brand-neutral-dark">
                  Rolling {quota.days}-Day Request Quota
                </span>
                <span className="font-bold text-brand-secondary-light">
                  {quota.bypass
                    ? 'Unlimited (Admin)'
                    : `${quota.used} / ${quota.limit} used`}
                </span>
              </div>
              {!quota.bypass && (
                <div className="mt-2.5 h-2 overflow-hidden bg-brand-mid">
                  <div
                    className="h-full bg-brand-secondary transition-all"
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="border border-brand-mid/40 bg-brand-surface/80 p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-bold text-white">Recent Requests</h2>
            <Link
              href="/requests"
              className="text-xs font-semibold text-brand-secondary-light hover:text-brand-secondary-light"
            >
              View all &rarr;
            </Link>
          </div>

          {loading ? (
            <div className="flex h-32 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-brand-secondary-light" />
            </div>
          ) : requests.length === 0 ? (
            <p className="text-sm text-brand-muted">
              You have not made any music requests yet.
            </p>
          ) : (
            <div className="divide-y divide-white/5">
              {requests.slice(0, 10).map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-4 py-3"
                >
                  <div className="min-w-0">
                    <Link
                      href={
                        r.type === 'ALBUM' && r.album
                          ? `/album/${r.album.foreignAlbumId}`
                          : `/artist/${r.artist.foreignArtistId}`
                      }
                      className="block truncate text-sm font-semibold text-white hover:text-brand-secondary-light"
                    >
                      {r.type === 'ALBUM' && r.album ? r.album.title : r.artist.title}
                    </Link>
                    <p className="text-xs text-brand-muted">
                      {r.type === 'ALBUM' ? r.artist.title : 'Full Discography'} ·{' '}
                      {new Date(r.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <StatusBadge status={r.status} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
