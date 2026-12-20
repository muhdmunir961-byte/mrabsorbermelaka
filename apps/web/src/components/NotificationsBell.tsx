import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { NotificationList } from '@mr/shared';
import { ApiError, api } from '../lib/api';

const ReadResult = z.object({ id: z.string(), read: z.boolean() });
const ReadAllResult = z.object({ updated: z.number() });

type NotificationItems = z.infer<typeof NotificationList>['items'];

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.max(1, Math.round(diff / 60_000));
  if (minutes < 60) return `${minutes} min lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  return new Intl.DateTimeFormat('ms-MY', { dateStyle: 'medium' }).format(new Date(iso));
}

export function NotificationsBell() {
  const [data, setData] = useState<{ items: NotificationItems; unreadCount: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setData(await api('/notifications', NotificationList));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        // Keep the bell quiet on transient errors; the page's main error handles connectivity.
      }
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    function onClick(event: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  async function markAll() {
    setBusy(true);
    try {
      await api('/notifications/read-all', ReadAllResult, { method: 'POST' }).catch(
        () => undefined,
      );
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function markOne(id: string) {
    await api(`/notifications/${id}/read`, ReadResult, { method: 'PATCH' }).catch(() => undefined);
    await load();
  }

  const unread = data?.unreadCount ?? 0;

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value);
          if (!open) void load();
        }}
        aria-label={unread > 0 ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'}
        aria-expanded={open}
        className="relative grid h-10 w-10 place-items-center rounded-control border border-border text-ink hover:bg-canvas"
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="h-5 w-5 fill-none stroke-current stroke-2"
        >
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
          <path d="M10 21h4" />
        </svg>
        {unread > 0 ? (
          <span className="tabular absolute -right-1 -top-1 min-w-5 rounded-full bg-accent px-1 text-center text-[10px] font-bold leading-5 text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-panel border border-border bg-surface shadow-lg">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <p className="text-sm font-bold">Notifikasi</p>
            {unread > 0 ? (
              <button
                type="button"
                onClick={() => void markAll()}
                disabled={busy}
                className="text-xs font-semibold text-accent underline disabled:opacity-50"
              >
                Tanda semua dibaca
              </button>
            ) : null}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {!data || data.items.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-ink-muted">Tiada notifikasi.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => void markOne(item.id)}
                      className={`block w-full px-4 py-3 text-left hover:bg-canvas ${
                        item.readAt ? 'opacity-70' : ''
                      }`}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="text-sm font-semibold">{item.title}</span>
                        {!item.readAt ? (
                          <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-accent" />
                        ) : null}
                      </span>
                      <span className="mt-1 block text-xs text-ink-muted">{item.body}</span>
                      <span className="mt-1 block text-[11px] text-ink-muted">
                        {relativeTime(item.createdAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
