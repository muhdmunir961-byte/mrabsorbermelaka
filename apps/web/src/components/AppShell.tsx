import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../lib/session';
import { NotificationsBell } from './NotificationsBell';

const roleLabel: Record<string, string> = {
  STAFF: 'Mekanik',
  FOREMAN: 'Foreman',
  ADMIN_HR: 'Admin / HR',
  OWNER: 'Pemilik',
  PRODUCER: 'Producer',
};

export function AppShell() {
  const { user, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  if (!user) return null;

  const canSeeOperations =
    user.role === 'FOREMAN' ||
    user.role === 'ADMIN_HR' ||
    user.role === 'OWNER' ||
    user.role === 'PRODUCER';
  const canApprove = user.role === 'ADMIN_HR' || user.role === 'OWNER' || user.role === 'PRODUCER';

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    [
      'block rounded-control px-3 py-2 text-sm font-medium transition-colors',
      isActive
        ? 'bg-accent-soft text-accent-strong'
        : 'text-ink-muted hover:bg-canvas hover:text-ink',
    ].join(' ');

  const links = (
    <>
      <NavLink to="/home" className={linkClass}>
        Utama
      </NavLink>
      {canApprove ? (
        <NavLink to="/dashboard" className={linkClass}>
          Dashboard
        </NavLink>
      ) : null}
      {canApprove ? (
        <NavLink to="/analytics" className={linkClass}>
          Analitik
        </NavLink>
      ) : null}
      <NavLink to="/leave" className={linkClass}>
        Cuti
      </NavLink>
      <NavLink to="/clock" className={linkClass}>
        Daftar Masuk
      </NavLink>
      <NavLink to="/mc" className={linkClass}>
        Hantar MC
      </NavLink>
      <NavLink to="/payslips" className={linkClass}>
        Gaji
      </NavLink>
      {canApprove ? (
        <NavLink to="/approvals" className={linkClass}>
          Kelulusan
        </NavLink>
      ) : null}
      {canApprove ? (
        <NavLink to="/employees" className={linkClass}>
          Pekerja
        </NavLink>
      ) : null}
      {canApprove ? (
        <NavLink to="/admin" className={linkClass}>
          Admin
        </NavLink>
      ) : null}
      {canSeeOperations ? (
        <NavLink to="/operations" className={linkClass}>
          Operasi
        </NavLink>
      ) : null}
    </>
  );

  return (
    <div className="min-h-dvh bg-canvas">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-control focus:bg-ink focus:px-3 focus:py-2 focus:text-sm focus:text-white"
      >
        Lompat ke kandungan
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
          <p className="text-lg font-black tracking-tight">
            <span className="text-accent">MR.</span> ABSORBER
          </p>

          <nav
            className="ml-2 hidden flex-wrap items-center gap-1 lg:flex"
            aria-label="Navigasi utama"
          >
            {links}
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <NotificationsBell />
            <div className="hidden text-right sm:block">
              <p className="text-sm font-semibold leading-tight">{user.fullName}</p>
              <p className="text-xs text-ink-muted">{roleLabel[user.role] ?? user.role}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                void signOut().then(() => navigate('/login'));
              }}
              className="hidden min-h-10 rounded-control border border-border px-3 py-2 text-sm font-medium text-ink hover:bg-canvas sm:block"
            >
              Log keluar
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen((value) => !value)}
              aria-label="Buka menu navigasi"
              aria-expanded={menuOpen}
              className="grid h-10 w-10 place-items-center rounded-control border border-border lg:hidden"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5 stroke-current">
                <path d="M4 7h16M4 12h16M4 17h16" strokeWidth="2" fill="none" />
              </svg>
            </button>
          </div>
        </div>

        {menuOpen ? (
          <nav
            aria-label="Navigasi mudah alih"
            className="border-t border-border px-4 py-3 lg:hidden"
          >
            <div className="flex flex-col gap-1">{links}</div>
            <button
              type="button"
              onClick={() => {
                void signOut().then(() => navigate('/login'));
              }}
              className="mt-3 w-full rounded-control border border-border px-3 py-2 text-sm font-medium text-ink hover:bg-canvas"
            >
              Log keluar
            </button>
          </nav>
        ) : null}
      </header>

      <main id="main-content" className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
