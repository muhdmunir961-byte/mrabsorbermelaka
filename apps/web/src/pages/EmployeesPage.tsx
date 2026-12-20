import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { Link } from 'react-router-dom';
import { BranchCode, EmployeeCreateInput, Role } from '@mr/shared';
import { ApiError, api } from '../lib/api';

const DirectorySchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      fullName: z.string(),
      role: z.enum(['STAFF', 'FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER']),
      branchCode: z.enum(['MELAKA_UTAMA', 'AYER_KEROH', 'SUNGAI_UDANG']),
      status: z.enum(['ACTIVE', 'SUSPENDED', 'TERMINATED']),
      avatarUrl: z.string().nullable(),
    }),
  ),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});

const CreatedSchema = z.object({
  id: z.uuid(),
  fullName: z.string(),
  phone: z.string(),
  email: z.string().nullable().optional(),
  role: z.string(),
});

const ROLE_LABEL: Record<string, string> = {
  STAFF: 'Mekanik',
  FOREMAN: 'Foreman',
  ADMIN_HR: 'Admin / HR',
  OWNER: 'Pemilik',
  PRODUCER: 'Producer',
};

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Aktif',
  SUSPENDED: 'Digantung',
  TERMINATED: 'Berhenti',
};

export function EmployeesPage() {
  const [items, setItems] = useState<z.infer<typeof DirectorySchema>['items']>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [phone, setPhone] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'STAFF' | 'FOREMAN' | 'ADMIN_HR' | 'OWNER' | 'PRODUCER'>(
    'STAFF',
  );
  const [branchCode, setBranchCode] = useState<'MELAKA_UTAMA' | 'AYER_KEROH' | 'SUNGAI_UDANG'>(
    'MELAKA_UTAMA',
  );
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const query = new URLSearchParams();
    if (search.trim()) query.set('search', search.trim());
    query.set('pageSize', '50');
    const data = await api(`/employees?${query.toString()}`, DirectorySchema);
    setItems(data.items);
    setTotal(data.total);
  }, [search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load()
        .catch((caught: unknown) =>
          setError(
            caught instanceof ApiError ? caught.message : 'Senarai pekerja gagal dimuatkan.',
          ),
        )
        .finally(() => setLoaded(true));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const input = EmployeeCreateInput.parse({
        phone,
        fullName,
        email: email.trim() === '' ? null : email.trim(),
        role,
        branchCode,
      });
      const created = await api('/employees', CreatedSchema, {
        method: 'POST',
        body: JSON.stringify(input),
      });
      setNotice(`${created.fullName} didaftarkan. Mereka boleh log masuk dengan Google sekarang.`);
      setPhone('');
      setFullName('');
      setEmail('');
      setRole('STAFF');
      setBranchCode('MELAKA_UTAMA');
      setShowCreate(false);
      await load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Pekerja gagal didaftarkan.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Pekerja</h1>
          <p className="mt-1 text-sm text-ink-muted">{total} pekerja dalam rekod.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="employee-search" className="sr-only">
            Cari pekerja
          </label>
          <input
            id="employee-search"
            type="search"
            placeholder="Cari nama…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="min-h-10 w-56 rounded-control border border-border-strong bg-surface px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={() => setShowCreate((value) => !value)}
            aria-expanded={showCreate}
            className="min-h-10 rounded-control bg-accent px-4 py-2 text-sm font-bold text-accent-ink"
          >
            {showCreate ? 'Tutup borang' : 'Daftar pekerja'}
          </button>
        </div>
      </header>

      {notice ? (
        <p role="status" className="text-sm font-medium text-success">
          {notice}
        </p>
      ) : null}
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-accent">
        {error}
      </p>

      {showCreate ? (
        <section
          aria-labelledby="create-employee-heading"
          className="rounded-panel border border-border bg-surface p-5"
        >
          <h2
            id="create-employee-heading"
            className="text-sm font-semibold uppercase tracking-wide text-ink-muted"
          >
            Daftar pekerja baharu
          </h2>
          <form
            onSubmit={(event) => void create(event)}
            className="mt-4 grid gap-3 sm:grid-cols-2"
            noValidate
          >
            <div>
              <label htmlFor="emp-name" className="block text-sm font-medium">
                Nama penuh
              </label>
              <input
                id="emp-name"
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                required
                className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="emp-phone" className="block text-sm font-medium">
                No. telefon
              </label>
              <input
                id="emp-phone"
                type="tel"
                placeholder="+60 12-345 6789"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                required
                className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="emp-email" className="block text-sm font-medium">
                E-mel Google
              </label>
              <input
                id="emp-email"
                type="email"
                placeholder="nama@gmail.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="emp-role" className="block text-sm font-medium">
                Peranan
              </label>
              <select
                id="emp-role"
                value={role}
                onChange={(event) => setRole(event.target.value as typeof role)}
                className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
              >
                {Role.options.map((value) => (
                  <option key={value} value={value}>
                    {ROLE_LABEL[value]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="emp-branch" className="block text-sm font-medium">
                Cawangan
              </label>
              <select
                id="emp-branch"
                value={branchCode}
                onChange={(event) => setBranchCode(event.target.value as typeof branchCode)}
                className="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm"
              >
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
            <div className="flex items-end">
              <button
                type="submit"
                disabled={busy}
                className="min-h-11 w-full rounded-control bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink disabled:opacity-50"
              >
                {busy ? 'Mendaftar…' : 'Simpan pekerja'}
              </button>
            </div>
          </form>
          <p className="mt-3 text-xs text-ink-muted">
            IC, alamat dan gaji diisi sebagai placeholder. Kemas kini melalui profil pekerja.
          </p>
        </section>
      ) : null}

      {!loaded ? (
        <p role="status" className="text-sm text-ink-muted">
          Memuatkan senarai pekerja…
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-panel border border-border bg-surface p-4 text-sm text-ink-muted">
          Tiada pekerja sepadan dengan carian.
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((person) => (
            <li key={person.id}>
              <Link
                to={`/employees/${person.id}`}
                className="flex min-h-14 flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-surface p-4 hover:bg-canvas"
              >
                <span>
                  <span className="block font-semibold">{person.fullName}</span>
                  <span className="block text-xs text-ink-muted">
                    {ROLE_LABEL[person.role] ?? person.role} ·{' '}
                    {person.branchCode === 'MELAKA_UTAMA'
                      ? 'Melaka Utama'
                      : person.branchCode === 'AYER_KEROH'
                        ? 'Ayer Keroh'
                        : 'Sungai Udang'}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                    person.status === 'ACTIVE'
                      ? 'bg-accent-soft text-accent-strong'
                      : 'bg-warning-soft text-warning'
                  }`}
                >
                  {STATUS_LABEL[person.status] ?? person.status}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
