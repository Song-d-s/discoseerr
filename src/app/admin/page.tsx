'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Check,
  Loader2,
  RefreshCw,
  Save,
  Shield,
  Sliders,
  Users as UsersIcon,
  XCircle,
} from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';

interface AdminRequestRow {
  id: number;
  type: 'ARTIST' | 'ALBUM';
  status: string;
  error: string | null;
  createdAt: string;
  user: { plexUsername: string | null };
  artist: { foreignArtistId: string; title: string };
  album: { foreignAlbumId: string; title: string } | null;
  progress?: {
    trackCount: number;
    trackFileCount: number;
    percent: number;
    albumCount: number | null;
    downloading: number;
    queuedBytesLeft: number | null;
  } | null;
}

interface AdminUserRow {
  id: number;
  plexUsername: string | null;
  email: string | null;
  role: 'USER' | 'ADMIN';
  totalRequests: number;
  quota: { bypass: boolean; used: number; limit: number };
}

interface ProfileOption {
  id: number;
  name: string;
}

interface FolderOption {
  id: number;
  path: string;
}

export default function AdminPage() {
  const router = useRouter();
  const { user, loading: authLoading, refreshAuth } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'queue' | 'settings' | 'users'>('queue');
  const [requests, setRequests] = useState<AdminRequestRow[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const [actingId, setActingId] = useState<number | null>(null);

  // Settings form state
  const [plexUrl, setPlexUrl] = useState('');
  const [plexToken, setPlexToken] = useState('');
  const [plexMachineId, setPlexMachineId] = useState('');
  const [lidarrUrl, setLidarrUrl] = useState('');
  const [lidarrApiKey, setLidarrApiKey] = useState('');
  const [qualityProfiles, setQualityProfiles] = useState<ProfileOption[]>([]);
  const [metadataProfiles, setMetadataProfiles] = useState<ProfileOption[]>([]);
  const [rootFolders, setRootFolders] = useState<FolderOption[]>([]);
  const [qualityProfileId, setQualityProfileId] = useState<number | ''>('');
  const [metadataProfileId, setMetadataProfileId] = useState<number | ''>('');
  const [rootFolderPath, setRootFolderPath] = useState('');
  const [quotaLimit, setQuotaLimit] = useState(10);
  const [quotaDays, setQuotaDays] = useState(7);
  const [autoApprove, setAutoApprove] = useState(true);
  const [newPlexLogin, setNewPlexLogin] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [testingPlex, setTestingPlex] = useState(false);
  const [testingLidarr, setTestingLidarr] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [reqRes, setRes, usrRes] = await Promise.all([
        fetch('/api/requests?scope=all', { cache: 'no-store' }),
        fetch('/api/settings', { cache: 'no-store' }),
        fetch('/api/users', { cache: 'no-store' }),
      ]);

      if (reqRes.ok) {
        const reqData = (await reqRes.json()) as { requests: AdminRequestRow[] };
        setRequests(reqData.requests);
      }

      if (setRes.ok) {
        const setData = (await setRes.json()) as {
          settings: {
            plexUrl: string;
            plexToken: string;
            plexMachineId: string;
            lidarrUrl: string;
            lidarrApiKey: string;
            lidarrApiKeyConfigured: boolean;
            lidarrQualityProfileId: number | null;
            lidarrMetadataProfileId: number | null;
            lidarrRootFolderPath: string | null;
            quotaLimit: number;
            quotaDays: number;
            autoApprove: boolean;
            newPlexLogin: boolean;
          };
        };
        const s = setData.settings;
        setPlexUrl(s.plexUrl);
        setPlexToken(s.plexToken);
        setPlexMachineId(s.plexMachineId);
        setLidarrUrl(s.lidarrUrl);
        setLidarrApiKey(s.lidarrApiKey);
        setQualityProfileId(s.lidarrQualityProfileId ?? '');
        setMetadataProfileId(s.lidarrMetadataProfileId ?? '');
        setRootFolderPath(s.lidarrRootFolderPath ?? '');
        setQuotaLimit(s.quotaLimit);
        setQuotaDays(s.quotaDays);
        setAutoApprove(s.autoApprove);
        setNewPlexLogin(s.newPlexLogin);

        if (s.lidarrApiKeyConfigured) {
          fetch('/api/settings/test-lidarr', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (!d?.ok) return;
              setQualityProfiles(d.qualityProfiles ?? []);
              setMetadataProfiles(d.metadataProfiles ?? []);
              setRootFolders(d.rootFolders ?? []);
            })
            .catch(() => {});
        }
      }

      if (usrRes.ok) {
        const usrData = (await usrRes.json()) as { users: AdminUserRow[] };
        setUsers(usrData.users);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (user && user.role !== 'ADMIN') {
      router.replace('/discover');
      return;
    }
    if (!user) return;
    const timer = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(timer);
  }, [authLoading, user, router, loadAll]);

  const decide = async (id: number, action: 'approve' | 'decline') => {
    setActingId(id);
    try {
      const res = await fetch(`/api/request/${id}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as { error?: string; request?: { status: string } };
      if (!res.ok) {
        showToast(data.error || 'Action failed', 'error');
        return;
      }
      showToast(
        action === 'approve' ? 'Request processed' : 'Request declined',
        'success'
      );
      await loadAll();
    } finally {
      setActingId(null);
    }
  };

  const pollNow = async () => {
    setPolling(true);
    try {
      const res = await fetch('/api/admin/poll', { method: 'POST' });
      const data = (await res.json()) as {
        checked?: number;
        completed?: number;
        errors?: number;
        error?: string;
      };
      if (!res.ok) {
        showToast(data.error || 'Poll failed', 'error');
        return;
      }
      showToast(
        `Checked ${data.checked ?? 0}, completed ${data.completed ?? 0}`,
        'success'
      );
      await refreshAuth();
      await loadAll();
    } finally {
      setPolling(false);
    }
  };

  const testPlex = async () => {
    setTestingPlex(true);
    try {
      const res = await fetch('/api/settings/test-plex', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plexUrl, plexToken }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        machineIdentifier?: string;
        version?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Plex connection failed', 'error');
        return;
      }
      if (data.machineIdentifier) setPlexMachineId(data.machineIdentifier);
      showToast(`Plex v${data.version} connected`, 'success');
    } finally {
      setTestingPlex(false);
    }
  };

  const testLidarr = async () => {
    setTestingLidarr(true);
    try {
      const res = await fetch('/api/settings/test-lidarr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lidarrUrl, lidarrApiKey }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        version?: string;
        qualityProfiles?: ProfileOption[];
        metadataProfiles?: ProfileOption[];
        rootFolders?: FolderOption[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Lidarr connection failed', 'error');
        return;
      }
      const qps = data.qualityProfiles ?? [];
      const mps = data.metadataProfiles ?? [];
      const rfs = data.rootFolders ?? [];
      setQualityProfiles(qps);
      setMetadataProfiles(mps);
      setRootFolders(rfs);
      if (!qualityProfileId && qps[0]) setQualityProfileId(qps[0].id);
      if (!metadataProfileId && mps[0]) setMetadataProfileId(mps[0].id);
      if (!rootFolderPath && rfs[0]) setRootFolderPath(rfs[0].path);
      showToast(`Lidarr v${data.version} connected`, 'success');
    } finally {
      setTestingLidarr(false);
    }
  };

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plexUrl,
          plexToken,
          plexMachineId,
          lidarrUrl,
          lidarrApiKey,
          lidarrQualityProfileId: qualityProfileId === '' ? null : Number(qualityProfileId),
          lidarrMetadataProfileId:
            metadataProfileId === '' ? null : Number(metadataProfileId),
          lidarrRootFolderPath: rootFolderPath || null,
          quotaLimit,
          quotaDays,
          autoApprove,
          newPlexLogin,
          setupComplete: true,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        showToast(err.error || 'Failed to save settings', 'error');
        return;
      }
      await refreshAuth();
      showToast('Settings saved', 'success');
      await loadAll();
    } finally {
      setSavingSettings(false);
    }
  };

  const toggleUserRole = async (target: AdminUserRow) => {
    const nextRole = target.role === 'ADMIN' ? 'USER' : 'ADMIN';
    const res = await fetch(`/api/users/${target.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: nextRole }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      showToast(data.error || 'Failed to change role', 'error');
      return;
    }
    showToast(`Updated ${target.plexUsername ?? 'user'} to ${nextRole}`, 'success');
    await loadAll();
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white">Administration</h1>
            <p className="mt-1 text-xs text-brand-muted">
              Manage family requests, Lidarr/Plex integrations, and user access.
            </p>
          </div>

          <button
            type="button"
            disabled={polling}
            onClick={() => void pollNow()}
            className="inline-flex min-h-11 items-center gap-2 border border-brand-mid/50 px-4 font-display text-xs font-semibold text-brand-neutral-dark transition-colors hover:border-brand-secondary/60 hover:text-white disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${polling ? 'animate-spin' : ''}`} />
            Poll Lidarr Now
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            { id: 'queue', label: 'Request Queue', icon: Shield },
            { id: 'settings', label: 'Settings', icon: Sliders },
            { id: 'users', label: 'Users', icon: UsersIcon },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as 'queue' | 'settings' | 'users')}
                className={`inline-flex min-h-11 items-center gap-2 px-4 font-display text-xs font-semibold transition-colors ${ tab === item.id ? 'bg-brand-secondary text-brand-deep' : 'border border-brand-mid/40 bg-brand-surface/75 text-brand-neutral-dark hover:bg-brand-surface' }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {loading ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-brand-secondary-light" />
          </div>
        ) : tab === 'queue' ? (
          <div className="space-y-3">
            {requests.length === 0 ? (
              <div className="border border-dashed border-brand-mid/40 bg-brand-surface/40 p-10 text-center text-sm text-brand-muted">
                No requests yet.
              </div>
            ) : (
              requests.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-col gap-3 border border-brand-mid/40 bg-brand-surface/75 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={r.status} />
                      <span className="text-xs font-medium text-brand-muted">
                        {r.type} · {r.user.plexUsername ?? 'User'} ·{' '}
                        {new Date(r.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <Link
                      href={
                        r.type === 'ALBUM' && r.album
                          ? `/album/${r.album.foreignAlbumId}`
                          : `/artist/${r.artist.foreignArtistId}`
                      }
                      className="mt-1 block truncate py-2 font-display text-sm font-semibold text-white transition-colors hover:text-brand-secondary"
                    >
                      {r.type === 'ALBUM' && r.album
                        ? `${r.album.title} — ${r.artist.title}`
                        : r.artist.title}
                    </Link>
                    {r.status === 'APPROVED' &&
                      r.progress &&
                      (r.progress.trackCount > 0 || r.progress.downloading > 0) && (
                        <div className="mt-2 max-w-sm">
                          <div className="h-1.5 w-full overflow-hidden bg-brand-mid/40">
                            <div
                              className="h-full bg-brand-secondary transition-all"
                              style={{ width: `${r.progress.percent}%` }}
                            />
                          </div>
                          <p className="mt-1 text-[11px] text-brand-muted">
                            {r.progress.trackCount > 0 &&
                              `${r.progress.trackFileCount}/${r.progress.trackCount} tracks`}
                            {r.progress.albumCount != null
                              ? ` · ${r.progress.albumCount} albums`
                              : ''}
                            {r.progress.downloading > 0
                              ? ` · ${r.progress.downloading} downloading`
                              : ''}
                          </p>
                        </div>
                      )}
                    {r.error && (
                      <p className="mt-1 text-xs text-brand-danger-light">{r.error}</p>
                    )}
                  </div>

                  {(r.status === 'PENDING' ||
                    r.status === 'FAILED' ||
                    r.status === 'APPROVED') && (
                    <div className="flex shrink-0 gap-2">
                      {(r.status === 'PENDING' || r.status === 'FAILED') && (
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void decide(r.id, 'approve')}
                          className="inline-flex items-center gap-1 bg-brand-secondary px-3 py-1.5 text-xs font-semibold text-brand-deep hover:bg-brand-accent-dim"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {r.status === 'FAILED' ? 'Retry' : 'Approve'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={actingId === r.id}
                        onClick={() => void decide(r.id, 'decline')}
                        className="inline-flex items-center gap-1 border border-brand-danger/35 bg-brand-danger/10 px-3 py-1.5 text-xs font-semibold text-brand-danger-light hover:bg-brand-danger/20"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Decline
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : tab === 'settings' ? (
          <form
            onSubmit={saveSettings}
            className="space-y-6 border border-brand-mid/40 bg-brand-surface/80 p-6"
          >
            <div className="space-y-4">
              <h2 className="text-base font-bold text-white">Plex</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Plex URL
                  </label>
                  <input
                    type="url"
                    value={plexUrl}
                    onChange={(e) => setPlexUrl(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Plex Owner Token
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={plexToken}
                    onChange={(e) => setPlexToken(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Plex Machine ID
                  </label>
                  <input
                    type="text"
                    value={plexMachineId}
                    onChange={(e) => setPlexMachineId(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 font-mono text-xs text-brand-neutral-dark"
                  />
                </div>
                <button
                  type="button"
                  disabled={testingPlex}
                  onClick={() => void testPlex()}
                  className="inline-flex h-10 items-center gap-2 border border-brand-mid/50 bg-brand-surface px-4 text-xs font-semibold text-white hover:bg-brand-mid/40"
                >
                  {testingPlex && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Test Plex
                </button>
              </div>
            </div>

            <div className="space-y-4 border-t border-brand-mid/40 pt-5">
              <h2 className="text-base font-bold text-white">Lidarr</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Lidarr URL
                  </label>
                  <input
                    type="url"
                    value={lidarrUrl}
                    onChange={(e) => setLidarrUrl(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Lidarr API Key
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={lidarrApiKey}
                    onChange={(e) => setLidarrApiKey(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={testingLidarr}
                onClick={() => void testLidarr()}
                className="inline-flex items-center gap-2 border border-brand-secondary-light/35 bg-brand-secondary/15 px-4 py-2 text-xs font-semibold text-brand-secondary-light hover:bg-brand-secondary/25"
              >
                {testingLidarr && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Test &amp; Load Lidarr Profiles
              </button>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Quality Profile
                  </label>
                  <select
                    value={qualityProfileId}
                    onChange={(e) =>
                      setQualityProfileId(
                        e.target.value ? Number(e.target.value) : ''
                      )
                    }
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  >
                    <option value="">First available</option>
                    {qualityProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Metadata Profile
                  </label>
                  <select
                    value={metadataProfileId}
                    onChange={(e) =>
                      setMetadataProfileId(
                        e.target.value ? Number(e.target.value) : ''
                      )
                    }
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  >
                    <option value="">First available</option>
                    {metadataProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Root Folder
                  </label>
                  <select
                    value={rootFolderPath}
                    onChange={(e) => setRootFolderPath(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  >
                    <option value="">First available</option>
                    {rootFolders.map((f) => (
                      <option key={f.id} value={f.path}>
                        {f.path}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="space-y-4 border-t border-brand-mid/40 pt-5">
              <h2 className="text-base font-bold text-white">Quotas &amp; Access</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Quota Limit (0 = unlimited)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={quotaLimit}
                    onChange={(e) => setQuotaLimit(Number(e.target.value))}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-brand-neutral-dark">
                    Window Days
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={quotaDays}
                    onChange={(e) => setQuotaDays(Number(e.target.value))}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between border border-brand-mid/40 bg-brand-deep/60 px-4 py-3 text-sm">
                <span>Auto-approve requests under quota</span>
                <input
                  type="checkbox"
                  checked={autoApprove}
                  onChange={(e) => setAutoApprove(e.target.checked)}
                  className="h-4 w-4 accent-brand-secondary"
                />
              </label>

              <label className="flex items-center justify-between border border-brand-mid/40 bg-brand-deep/60 px-4 py-3 text-sm">
                <span>Allow new Plex share users to sign in</span>
                <input
                  type="checkbox"
                  checked={newPlexLogin}
                  onChange={(e) => setNewPlexLogin(e.target.checked)}
                  className="h-4 w-4 accent-brand-secondary"
                />
              </label>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex items-center gap-2 bg-brand-secondary px-5 py-2.5 text-sm font-semibold text-brand-deep hover:bg-brand-secondary-light disabled:opacity-60 clip-oblique min-h-11"
              >
                {savingSettings ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Save Settings
              </button>
            </div>
          </form>
        ) : (
          <div className="overflow-x-auto border border-brand-mid/40 bg-brand-surface/80">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-brand-mid/40 text-xs text-brand-muted uppercase">
                <tr>
                  <th className="px-5 py-3.5">User</th>
                  <th className="px-5 py-3.5">Role</th>
                  <th className="px-5 py-3.5">Weekly Usage</th>
                  <th className="px-5 py-3.5">Total Requests</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-white">
                        {u.plexUsername ?? 'Plex User'}
                      </p>
                      {u.email && (
                        <p className="text-xs text-brand-muted">{u.email}</p>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`px-2.5 py-0.5 text-[11px] font-semibold ${ u.role === 'ADMIN' ? 'bg-brand-secondary/20 text-brand-secondary-light' : 'bg-brand-mid/40 text-brand-neutral-dark' }`}
                      >
                        {u.role}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-brand-neutral-dark">
                      {u.quota.bypass
                        ? 'Unlimited'
                        : `${u.quota.used} / ${u.quota.limit}`}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-brand-neutral-dark">
                      {u.totalRequests}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => void toggleUserRole(u)}
                        className="border border-brand-mid/50 bg-brand-surface px-3 py-1 text-xs font-medium text-brand-text hover:bg-brand-mid/40"
                      >
                        {u.role === 'ADMIN' ? 'Make User' : 'Make Admin'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
