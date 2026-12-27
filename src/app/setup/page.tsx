'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Disc3, Loader2, Server, Sliders } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';

interface ProfileOption {
  id: number;
  name: string;
}

interface FolderOption {
  id: number;
  path: string;
}

export default function SetupWizardPage() {
  const router = useRouter();
  const { user, loading: authLoading, refreshAuth } = useAuth();
  const { showToast } = useToast();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [plexUrl, setPlexUrl] = useState('');
  const [plexToken, setPlexToken] = useState('');
  const [plexMachineId, setPlexMachineId] = useState('');
  const [plexStatus, setPlexStatus] = useState<string | null>(null);
  const [testingPlex, setTestingPlex] = useState(false);

  const [lidarrUrl, setLidarrUrl] = useState('');
  const [lidarrApiKey, setLidarrApiKey] = useState('');
  const [lidarrStatus, setLidarrStatus] = useState<string | null>(null);
  const [testingLidarr, setTestingLidarr] = useState(false);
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

  useEffect(() => {
    if (authLoading) return;
    if (user && user.role !== 'ADMIN') {
      router.replace('/discover');
      return;
    }
    if (!user) return;

    fetch('/api/settings', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.settings) return;
        const s = data.settings;
        setPlexUrl(s.plexUrl || '');
        setPlexToken(s.plexToken || '');
        setPlexMachineId(s.plexMachineId || '');
        setLidarrUrl(s.lidarrUrl || '');
        setLidarrApiKey(s.lidarrApiKey || '');
        setQualityProfileId(s.lidarrQualityProfileId ?? '');
        setMetadataProfileId(s.lidarrMetadataProfileId ?? '');
        setRootFolderPath(s.lidarrRootFolderPath ?? '');
        setQuotaLimit(s.quotaLimit ?? 10);
        setQuotaDays(s.quotaDays ?? 7);
        setAutoApprove(Boolean(s.autoApprove));
        setNewPlexLogin(Boolean(s.newPlexLogin));
      })
      .finally(() => setLoading(false));
  }, [authLoading, user, router]);

  const testPlex = async () => {
    setTestingPlex(true);
    setPlexStatus(null);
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
        setPlexStatus(data.error || 'Failed to connect to Plex');
        showToast(data.error || 'Plex connection failed', 'error');
        return;
      }
      if (data.machineIdentifier) setPlexMachineId(data.machineIdentifier);
      setPlexStatus(
        `Connected (v${data.version || 'unknown'}, Machine ID ${data.machineIdentifier?.slice(0, 12)}...)`
      );
      showToast('Plex server verified', 'success');
    } finally {
      setTestingPlex(false);
    }
  };

  const testLidarr = async () => {
    setTestingLidarr(true);
    setLidarrStatus(null);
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
        setLidarrStatus(data.error || 'Failed to connect to Lidarr');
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
      setLidarrStatus(`Connected to Lidarr v${data.version}`);
      showToast('Lidarr connected and profiles loaded', 'success');
    } finally {
      setTestingLidarr(false);
    }
  };

  const finishSetup = async () => {
    setSaving(true);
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
        showToast(err.error || 'Failed to save setup', 'error');
        return;
      }
      await refreshAuth();
      showToast('Discoseerr setup complete!', 'success');
      router.push('/discover');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-white">Discoseerr Setup Wizard</h1>
          <p className="mt-1 text-sm text-brand-muted">
            Verify Plex share identity, connect Lidarr, and set family request quotas.
          </p>

          <div className="mt-6 grid grid-cols-3 gap-2">
            {[
              { id: 1, label: '1. Plex', icon: Server },
              { id: 2, label: '2. Lidarr', icon: Disc3 },
              { id: 3, label: '3. Policy', icon: Sliders },
            ].map((item) => {
              const Icon = item.icon;
              const active = step === item.id;
              const done = step > item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setStep(item.id as 1 | 2 | 3)}
                  className={`flex items-center justify-center gap-2 border px-3 py-2.5 text-xs font-semibold transition ${ active ? 'border-brand-secondary/60 bg-brand-secondary/20 text-brand-secondary-light' : done ? 'border-brand-accent-dim/40 bg-brand-accent-dim/10 text-brand-accent' : 'border-brand-mid/40 bg-brand-surface/70 text-brand-muted' }`}
                >
                  {done ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <Icon className="h-4 w-4" />
                  )}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {loading ? (
          <div className="flex h-48 items-center justify-center border border-brand-mid/40 bg-brand-surface/70">
            <Loader2 className="h-6 w-6 animate-spin text-brand-secondary-light" />
          </div>
        ) : (
          <div className="border border-brand-mid/40 bg-brand-surface/80 p-6">
            {step === 1 && (
              <div className="space-y-4">
                <h2 className="text-lg font-semibold text-white">
                  Plex Server Verification
                </h2>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                    Plex Server URL
                  </label>
                  <input
                    type="url"
                    value={plexUrl}
                    onChange={(e) => setPlexUrl(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                    Plex Owner Token (captured on first sign-in)
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={plexToken}
                    onChange={(e) => setPlexToken(e.target.value)}
                    placeholder="Captured automatically or paste X-Plex-Token"
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                    Machine Identifier
                  </label>
                  <input
                    type="text"
                    value={plexMachineId}
                    onChange={(e) => setPlexMachineId(e.target.value)}
                    placeholder="Auto-discovered via Test Plex"
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 font-mono text-xs text-brand-neutral-dark outline-none focus:border-brand-secondary"
                  />
                </div>

                {plexStatus && (
                  <p className="border border-brand-mid/40 bg-brand-surface px-3 py-2 text-xs text-brand-text">
                    {plexStatus}
                  </p>
                )}

                <div className="flex items-center justify-between pt-3">
                  <button
                    type="button"
                    disabled={testingPlex}
                    onClick={() => void testPlex()}
                    className="inline-flex items-center gap-2 border border-brand-mid/50 bg-brand-surface px-4 py-2 text-sm font-medium text-white hover:bg-brand-mid/40"
                  >
                    {testingPlex && <Loader2 className="h-4 w-4 animate-spin" />}
                    Test Plex Connection
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="bg-brand-secondary px-5 py-2 text-sm font-semibold text-brand-deep hover:bg-brand-secondary-light clip-oblique min-h-11"
                  >
                    Next: Lidarr
                  </button>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-4">
                <h2 className="text-lg font-semibold text-white">
                  Lidarr Connection &amp; Defaults
                </h2>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                    Lidarr URL
                  </label>
                  <input
                    type="url"
                    value={lidarrUrl}
                    onChange={(e) => setLidarrUrl(e.target.value)}
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                    Lidarr API Key (Settings &rarr; General)
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={lidarrApiKey}
                    onChange={(e) => setLidarrApiKey(e.target.value)}
                    placeholder="Paste Lidarr API key"
                    className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
                  />
                </div>

                <div>
                  <button
                    type="button"
                    disabled={testingLidarr}
                    onClick={() => void testLidarr()}
                    className="inline-flex items-center gap-2 border border-brand-secondary-light/40 bg-brand-secondary/15 px-4 py-2 text-xs font-semibold text-brand-secondary-light hover:bg-brand-secondary/25"
                  >
                    {testingLidarr && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Test &amp; Load Lidarr Profiles
                  </button>
                </div>

                {lidarrStatus && (
                  <p className="border border-brand-mid/40 bg-brand-surface px-3 py-2 text-xs text-brand-text">
                    {lidarrStatus}
                  </p>
                )}

                <div className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                      Quality Profile
                    </label>
                    <select
                      value={qualityProfileId}
                      onChange={(e) =>
                        setQualityProfileId(e.target.value ? Number(e.target.value) : '')
                      }
                      className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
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
                    <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                      Metadata Profile
                    </label>
                    <select
                      value={metadataProfileId}
                      onChange={(e) =>
                        setMetadataProfileId(
                          e.target.value ? Number(e.target.value) : ''
                        )
                      }
                      className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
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
                    <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                      Root Folder
                    </label>
                    <select
                      value={rootFolderPath}
                      onChange={(e) => setRootFolderPath(e.target.value)}
                      className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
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

                <div className="flex items-center justify-between pt-3">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="border border-brand-mid/40 px-4 py-2 text-sm text-brand-neutral-dark hover:bg-brand-surface"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="bg-brand-secondary px-5 py-2 text-sm font-semibold text-brand-deep hover:bg-brand-secondary-light clip-oblique min-h-11"
                  >
                    Next: Family Policy
                  </button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4">
                <h2 className="text-lg font-semibold text-white">
                  Request Quotas &amp; Access Policy
                </h2>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                      Weekly Request Quota (0 = Unlimited)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={quotaLimit}
                      onChange={(e) => setQuotaLimit(Number(e.target.value))}
                      className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-brand-neutral-dark">
                      Rolling Window (Days)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={quotaDays}
                      onChange={(e) => setQuotaDays(Number(e.target.value))}
                      className="h-10 w-full border border-brand-mid/40 bg-brand-deep px-3 text-sm text-white outline-none focus:border-brand-secondary"
                    />
                  </div>
                </div>

                <label className="flex items-center justify-between border border-brand-mid/40 bg-brand-deep/60 p-4">
                  <div>
                    <p className="text-sm font-medium text-white">
                      Auto-approve requests
                    </p>
                    <p className="text-xs text-brand-muted">
                      Push requests directly to Lidarr when under weekly quota.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoApprove}
                    onChange={(e) => setAutoApprove(e.target.checked)}
                    className="h-4 w-4 accent-brand-secondary"
                  />
                </label>

                <label className="flex items-center justify-between border border-brand-mid/40 bg-brand-deep/60 p-4">
                  <div>
                    <p className="text-sm font-medium text-white">
                      Allow new shared Plex logins
                    </p>
                    <p className="text-xs text-brand-muted">
                      Family members with access to your Plex server can sign in automatically.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={newPlexLogin}
                    onChange={(e) => setNewPlexLogin(e.target.checked)}
                    className="h-4 w-4 accent-brand-secondary"
                  />
                </label>

                <div className="flex items-center justify-between pt-3">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="border border-brand-mid/40 px-4 py-2 text-sm text-brand-neutral-dark hover:bg-brand-surface"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void finishSetup()}
                    className="inline-flex items-center gap-2 bg-brand-secondary px-5 py-2 text-sm font-semibold text-brand-deep hover:bg-brand-accent-dim disabled:opacity-60 clip-oblique min-h-11"
                  >
                    {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                    Complete Setup
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
