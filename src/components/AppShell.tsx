'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Compass,
  Disc3,
  ListMusic,
  LogOut,
  Search,
  Settings,
  ShieldCheck,
  User as UserIcon,
  Wand2,
} from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { NotificationBell } from '@/components/NotificationBell';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, quota, setupComplete, logout } = useAuth();
  const [searchInput, setSearchInput] = useState('');

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) {
      router.push('/search');
      return;
    }
    router.push(`/search?q=${encodeURIComponent(q)}`);
  };

  const navItems = [
    { href: '/discover', label: 'Discover', icon: Compass, match: ['/', '/discover'] },
    { href: '/search', label: 'Search', icon: Search, match: ['/search', '/artist', '/album'] },
    { href: '/requests', label: 'Requests', icon: ListMusic, match: ['/requests'] },
    { href: '/profile', label: 'Profile', icon: UserIcon, match: ['/profile'] },
  ];

  if (user?.role === 'ADMIN') {
    navItems.push({
      href: '/admin',
      label: 'Admin',
      icon: ShieldCheck,
      match: ['/admin', '/setup'],
    });
  }

  const isActive = (match: string[]) =>
    match.some((m) => (m === '/' ? pathname === '/' : pathname.startsWith(m)));

  return (
    <div className="min-h-screen bg-brand-deep text-brand-text">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-brand-mid/40 bg-brand-deep/95 backdrop-blur-xl md:flex">
        <div className="flex h-16 items-center gap-3 border-b border-brand-mid/40 px-5">
          <Link href="/discover" className="flex items-center gap-3">
            <span
              className="clip-oblique-sm flex h-9 w-9 items-center justify-center bg-brand-secondary text-brand-deep"
              aria-hidden="true"
            >
              <Disc3 className="h-[18px] w-[18px]" strokeWidth={2.25} />
            </span>
            <span>
              <span className="block font-display text-base font-bold tracking-tight text-white">
                Discoseerr
              </span>
              <span className="block font-mono text-[10px] tracking-[0.2em] text-brand-muted uppercase">
                Family Portal
              </span>
            </span>
          </Link>
        </div>

        <nav className="flex-1 px-3 py-5" aria-label="Primary">
          <ul className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.match);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`relative flex min-h-11 items-center gap-3 px-3 text-sm font-medium transition-colors ${ active ? 'bg-brand-secondary/5 text-brand-secondary' : 'text-brand-muted hover:bg-brand-surface hover:text-white' }`}
                  >
                    {active && (
                      <span
                        className="absolute inset-y-1.5 left-0 w-0.5 bg-brand-secondary"
                        aria-hidden="true"
                      />
                    )}
                    <Icon className="h-[18px] w-[18px] shrink-0" />
                    <span className="font-display">{item.label}</span>
                  </Link>
                </li>
              );
            })}
            {user?.role === 'ADMIN' && !setupComplete && (
              <li>
                <Link
                  href="/setup"
                  className="mt-4 flex min-h-11 items-center gap-3 border border-brand-warn/40 bg-brand-warn/10 px-3 text-sm font-medium text-brand-warn transition-colors hover:bg-brand-warn/20"
                >
                  <Wand2 className="h-[18px] w-[18px] shrink-0" />
                  <span className="font-display">Finish Setup</span>
                </Link>
              </li>
            )}
          </ul>
        </nav>

        {user && (
          <div className="border-t border-brand-mid/40 p-3">
            <div className="flex items-center gap-3 border border-brand-mid/40 bg-brand-surface p-2.5">
              {user.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={user.avatar}
                  alt={user.plexUsername ?? 'User'}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 object-cover ring-1 ring-brand-mid/50"
                />
              ) : (
                <div className="flex h-9 w-9 items-center justify-center bg-brand-mid/40 text-brand-muted">
                  <UserIcon className="h-4 w-4" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-sm font-semibold text-white">
                  {user.plexUsername ?? user.email ?? 'Plex User'}
                </p>
                <p className="font-mono text-[10px] tracking-[0.15em] text-brand-muted uppercase">
                  {user.role === 'ADMIN' ? 'Admin' : 'Family'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void logout()}
                className="flex h-9 w-9 items-center justify-center text-brand-muted transition-colors hover:text-brand-danger-light"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </aside>

      {/* Main column */}
      <div className="flex min-h-screen flex-col md:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-brand-mid/40 bg-brand-deep/95 px-4 backdrop-blur-xl sm:px-6">
          <Link href="/discover" className="flex items-center md:hidden" aria-label="Discoseerr home">
            <span className="clip-oblique-sm flex h-8 w-8 items-center justify-center bg-brand-secondary text-brand-deep">
              <Disc3 className="h-4 w-4" strokeWidth={2.25} />
            </span>
          </Link>

          <form onSubmit={handleSearch} className="relative max-w-2xl flex-1" role="search">
            <label htmlFor="global-search" className="sr-only">
              Search artists, albums, or MBID
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-brand-muted"
              aria-hidden="true"
            />
            <input
              id="global-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search artists, albums, or MBID..."
              className="h-11 w-full border border-brand-mid/50 bg-brand-surface pr-4 pl-10 text-sm text-white placeholder:text-brand-muted hover:border-brand-mid/80"
            />
          </form>

          <div className="ml-auto flex items-center gap-2">
            {quota && (
              <Link
                href="/profile"
                className="hidden min-h-11 items-center gap-2 border border-brand-mid/40 bg-brand-surface px-3 font-mono text-[11px] tracking-[0.1em] text-brand-neutral-dark uppercase transition-colors hover:border-brand-mid/80 sm:inline-flex"
              >
                <span
                  className="h-2 w-2 rounded-full bg-brand-accent shadow-[0_0_8px_var(--glow-accent)]"
                  aria-hidden="true"
                />
                {quota.bypass ? 'Unlimited' : `${quota.remaining ?? 0}/${quota.limit} left`}
              </Link>
            )}

            {user?.role === 'ADMIN' && (
              <Link
                href="/admin"
                className="hidden h-11 w-11 items-center justify-center border border-brand-mid/40 bg-brand-surface text-brand-muted transition-colors hover:border-brand-mid/80 hover:text-white sm:flex"
                title="Admin settings"
                aria-label="Admin settings"
              >
                <Settings className="h-[18px] w-[18px]" />
              </Link>
            )}

            <NotificationBell />
          </div>
        </header>

        <main id="main-content" className="flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-10">
          <div className="mx-auto max-w-7xl">{children}</div>
        </main>
      </div>

      {/* Mobile bottom nav */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 flex h-16 items-center justify-around border-t border-brand-mid/40 bg-brand-deep/95 px-2 backdrop-blur-xl md:hidden"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.match);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-11 min-w-11 flex-col items-center justify-center gap-1 px-3 font-mono text-[10px] tracking-[0.1em] uppercase transition-colors ${ active ? 'text-brand-secondary' : 'text-brand-muted hover:text-white' }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}