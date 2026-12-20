import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { AnnouncementInput, AnnouncementItem, AuditEventItem, BranchCode } from '@mr/shared';
import { ApiError, api } from '../lib/api';
import { apiUrl } from '../lib/config';

const AuditList = z.object({ items: z.array(AuditEventItem) });
const AnnouncementList = z.object({ items: z.array(AnnouncementItem) });

const ACTION_LABEL: Record<string, string> = {
  LOGIN: 'Log masuk',
  PIN_UPDATED: 'PIN dikemas kini',
  CLOCK_IN: 'Daftar masuk',
  CLOCK_OUT: 'Daftar keluar',
  LEAVE_SUBMITTED: 'Permohonan cuti',
  LEAVE_DECIDED: 'Keputusan cuti',
  JOB_TRANSITION: 'Status kerja',
  DOCUMENT_UPLOADED: 'Dokumen dimuat naik',
  DOCUMENT_DELETED: 'Dokumen dipadam',
  EMPLOYEE_CREATED: 'Pekerja didaftarkan',
  EMPLOYEE_RENAMED: 'Nama pekerja dikemas kini',
  EMPLOYEE_EMAIL_UPDATED: 'E-mel pekerja dikemas kini',
  EMPLOYEE_STATUS_CHANGED: 'Status pekerja diubah',
  PAYROLL_APPROVED: 'Payroll diluluskan',
  ANNOUNCEMENT_CREATED: 'Pengumuman dibuat',
};

function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('ms-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso));
}

export function AdminPage() {
  const [events, setEvents] = useState<z.infer<typeof AuditList>['items']>([]);
  const [announcements, setAnnouncements] = useState<z.infer<typeof AnnouncementList>['items']>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [branch, setBranch] = useState<'' | 'MELAKA_UTAMA' | 'AYER_KEROH' | 'SUNGAI_UDANG'>('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const [audit, ann] = await Promise.all([
      api('/audit?limit=50', AuditList),
      api('/announcements', AnnouncementList),
    ]);
    setEvents(audit.items);
    setAnnouncements(ann.items);
  }, []);

  useEffect(() => {
    void load()
      .catch((caught: unknown) =>
        setError(caught instanceof ApiError ? caught.message : 'Data admin tidak dapat dimuatkan.'),
      )
      .finally(() => setLoaded(true));
  }, [load]);

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const input = AnnouncementInput.parse({
        title,
        body,
        branchId: branch === '' ? null : branch,
      });
      await api('/announcements', AnnouncementItem, {
        method: 'POST',
        body: JSON.stringify(input),
      });
      setTitle('');
      setBody('');
      setBranch('');
      setNotice('Pengumuman diterbitkan.');
      await load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Pengumuman gagal diterbitkan.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Admin</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Pengumuman pekerja dan jejak audit tindakan sensitif.
        </p>
      </header>

      {notice ? (
        <p role="status" className="text-sm font-medium text-success">
          {notice}
        </p>
      ) : null}
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-accent">
        {error}
      </p>

      <section
        aria-labelledby="announcement-heading"
        className="rounded-panel border border-border bg-surface p-5"
      >
        <h2
          id="announcement-heading"
          className="text-sm font-semibold uppercase tracking-wide text-ink-muted"
        >
          Pengumuman baharu
        </h2>
        <form onSubmit={(event) => void publish(event)} className="mt-4 space-y-3" noValidate>
          <div>
            <label htmlFor="ann-title" className="block text-sm font-medium">
              Tajuk
            </label>
            <input
              id="ann-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={160}
              required
              className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ann-body" className="block text-sm font-medium">
              Kandungan
            </label>
            <textarea
              id="ann-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              maxLength={2000}
              rows={3}
              required
              className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ann-branch" className="block text-sm font-medium">
              Cawangan
            </label>
            <select
              id="ann-branch"
              value={branch}
              onChange={(event) =>
                setBranch(event.target.value as '' | 'MELAKA_UTAMA' | 'AYER_KEROH' | 'SUNGAI_UDANG')
              }
              className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
            >
              <option value="">Semua cawangan</option>
              {BranchCode.options.map((code) => (
                <option key={code} value={code}>
                  {code === 'MELAKA_UTAMA'
                    ? 'Melaka Utama'
                    : code === 'AYER_KEROH'
                      ? 'Melaka Ayer Keroh'
                      : 'Sungai Udang'}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-control bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink disabled:opacity-50"
          >
            {busy ? 'Menerbitkan…' : 'Terbitkan pengumuman'}
          </button>
        </form>

        <div className="mt-5 border-t border-border pt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
            Pengumuman terkini
          </h3>
          {announcements.length === 0 ? (
            <p className="mt-2 text-sm text-ink-muted">Belum ada pengumuman.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {announcements.map((item) => (
                <li key={item.id} className="rounded-control border border-border p-3">
                  <p className="text-sm font-semibold">{item.title}</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    {item.authorName} · {formatDateTime(item.publishedAt)}
                  </p>
                  <p className="mt-1 text-sm">{item.body}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section
        aria-labelledby="exports-heading"
        className="rounded-panel border border-border bg-surface p-5"
      >
        <h2
          id="exports-heading"
          className="text-sm font-semibold uppercase tracking-wide text-ink-muted"
        >
          Eksport data
        </h2>
        <p className="mt-2 text-sm text-ink-muted">
          Muat turun laporan CSV untuk rekod atau analisis.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <a
            href={apiUrl('/exports/employees.csv')}
            className="min-h-10 rounded-control border border-border-strong px-4 py-2 text-sm font-semibold"
          >
            Pekerja CSV
          </a>
          <a
            href={apiUrl('/exports/attendance.csv')}
            className="min-h-10 rounded-control border border-border-strong px-4 py-2 text-sm font-semibold"
          >
            Kehadiran 30 hari CSV
          </a>
          <a
            href={apiUrl('/exports/leave.csv')}
            className="min-h-10 rounded-control border border-border-strong px-4 py-2 text-sm font-semibold"
          >
            Cuti tahun ini CSV
          </a>
        </div>
      </section>

      <section
        aria-labelledby="audit-heading"
        className="rounded-panel border border-border bg-surface p-5"
      >
        <h2
          id="audit-heading"
          className="text-sm font-semibold uppercase tracking-wide text-ink-muted"
        >
          Jejak audit
        </h2>
        {!loaded ? (
          <p role="status" className="mt-2 text-sm text-ink-muted">
            Memuatkan…
          </p>
        ) : events.length === 0 ? (
          <p className="mt-2 text-sm text-ink-muted">Tiada rekod audit lagi.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border text-sm">
            {events.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap items-baseline justify-between gap-2 py-2"
              >
                <span>
                  <span className="font-medium">{ACTION_LABEL[event.action] ?? event.action}</span>
                  {event.actorName ? (
                    <span className="text-ink-muted"> · {event.actorName}</span>
                  ) : null}
                </span>
                <span className="tabular text-xs text-ink-muted">
                  {formatDateTime(event.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
