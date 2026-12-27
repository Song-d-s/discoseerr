'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';

interface NotificationItem {
  id: number;
  type: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export function NotificationBell() {
  const { unreadNotifications, refreshAuth } = useAuth();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/notifications', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { notifications: NotificationItem[] };
        setItems(data.notifications);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const toggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      void loadNotifications();
    }
  };

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const markAllRead = async () => {
    await fetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true }),
    });
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    await refreshAuth();
  };

  const markOneRead = async (id: number) => {
    await fetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id] }),
    });
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    await refreshAuth();
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={toggleOpen}
        className="relative flex h-10 w-10 items-center justify-center border border-brand-mid/40 bg-brand-surface/80 text-brand-neutral-dark transition hover:border-brand-secondary-light/50 hover:text-white"
        aria-label="Notifications"
      >
        <Bell className="h-5 w-5" />
        {unreadNotifications > 0 && (
          <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center bg-brand-secondary px-1 text-[10px] font-bold text-brand-deep shadow">
            {unreadNotifications > 99 ? '99+' : unreadNotifications}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 overflow-hidden border border-brand-mid/40 bg-brand-surface/95 backdrop-blur-xl sm:w-96 z-40">
          <div className="flex items-center justify-between border-b border-brand-mid/40 px-4 py-3">
            <span className="text-sm font-semibold text-white">Notifications</span>
            {items.some((n) => !n.read) && (
              <button
                type="button"
                onClick={markAllRead}
                className="inline-flex items-center gap-1 text-xs font-medium text-brand-secondary-light hover:text-brand-secondary-light"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Mark all read
              </button>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-white/5">
            {loading && items.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-brand-muted">
                Loading notifications...
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-brand-muted">
                You are all caught up.
              </div>
            ) : (
              items.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    if (!n.read) void markOneRead(n.id);
                  }}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-brand-surface ${ n.read ? 'opacity-65' : 'bg-brand-secondary/5' }`}
                >
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 ${ n.read ? 'bg-brand-mid' : 'bg-brand-secondary-light' }`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs leading-relaxed text-brand-text">{n.message}</p>
                    <p className="mt-1 text-[10px] text-brand-muted">
                      {new Date(n.createdAt).toLocaleString()}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
