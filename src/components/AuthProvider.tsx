'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';

export interface AuthUser {
  id: number;
  plexId: number | null;
  plexUsername: string | null;
  email: string | null;
  avatar: string | null;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

export interface AuthQuota {
  bypass: boolean;
  used: number;
  limit: number;
  days: number;
  remaining: number | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  quota: AuthQuota | null;
  unreadNotifications: number;
  setupComplete: boolean;
  loading: boolean;
  refreshAuth: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  quota: null,
  unreadNotifications: 0,
  setupComplete: true,
  loading: true,
  refreshAuth: async () => {},
  logout: async () => {},
});

const PUBLIC_ROUTES = ['/login', '/login/callback'];

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [quota, setQuota] = useState<AuthQuota | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [setupComplete, setSetupComplete] = useState(true);
  const [loading, setLoading] = useState(true);

  const isPublic = PUBLIC_ROUTES.some(
    (r) => pathname === r || pathname.startsWith(`${r}/`)
  );

  const refreshAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as {
          user: AuthUser;
          quota: AuthQuota;
          unreadNotifications: number;
          setupComplete: boolean;
        };
        setUser(data.user);
        setQuota(data.quota);
        setUnreadNotifications(data.unreadNotifications);
        setSetupComplete(data.setupComplete);
      } else {
        setUser(null);
        setQuota(null);
        setUnreadNotifications(0);
        if (!isPublic) {
          router.replace('/login');
        }
      }
    } catch {
      // keep existing state on transient error
    } finally {
      setLoading(false);
    }
  }, [isPublic, router]);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then(async (res) => {
        if (!active) return;
        if (res.ok) {
          const data = (await res.json()) as {
            user: AuthUser;
            quota: AuthQuota;
            unreadNotifications: number;
            setupComplete: boolean;
          };
          if (!active) return;
          setUser(data.user);
          setQuota(data.quota);
          setUnreadNotifications(data.unreadNotifications);
          setSetupComplete(data.setupComplete);
        } else {
          setUser(null);
          setQuota(null);
          setUnreadNotifications(0);
          if (!isPublic) {
            router.replace('/login');
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isPublic, router]);

  const logout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setQuota(null);
    setUnreadNotifications(0);
    router.replace('/login');
  }, [router]);

  return (
    <AuthContext.Provider
      value={{
        user,
        quota,
        unreadNotifications,
        setupComplete,
        loading,
        refreshAuth,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
