import { useState } from 'react';
import { apiUrl } from '../lib/config';

const ERROR_MESSAGES: Record<string, string> = {
  cancelled: 'Log masuk Google dibatalkan. Anda boleh cuba lagi.',
  state: 'Sesi log masuk tamat. Sila cuba lagi.',
  nonce: 'Pengesahan log masuk tidak sepadan. Sila cuba lagi.',
  denied: 'Akaun Google ini tidak berdaftar sebagai pekerja aktif. Hubungi HR.',
  failed: 'Log masuk gagal. Sila cuba lagi sebentar lagi.',
};

export function LoginPage() {
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const loginError = params.get('login');
  const provider = params.get('provider');
  const errorText =
    provider === 'google' && loginError
      ? (ERROR_MESSAGES[loginError] ?? ERROR_MESSAGES.failed)
      : null;

  return (
    <div className="grid min-h-dvh bg-canvas lg:grid-cols-[minmax(22rem,0.9fr)_minmax(30rem,1.1fr)]">
      <section className="flex min-h-56 flex-col justify-between bg-ink px-6 py-6 text-white sm:px-10 sm:py-8 lg:min-h-dvh lg:p-10">
        <p className="text-xl font-black tracking-tight">
          <span className="text-accent">MR.</span> ABSORBER
          <span className="mt-1 block text-xs font-medium uppercase tracking-[0.2em] text-white/60">
            Melaka HR System
          </span>
        </p>

        <div className="hidden lg:block">
          <h1 className="max-w-md text-4xl font-black leading-tight">
            Pakar Absorber <span className="text-accent">Melaka Anda.</span>
          </h1>
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-white/70">
            Sistem pengurusan HR bengkel Mr. Absorber. Efisien, cepat, dan mesra bengkel.
          </p>
        </div>

        <p className="text-xs text-white/50">Melaka Utama · Ayer Keroh</p>
      </section>

      <section className="flex items-start justify-center px-4 py-10 sm:px-8 sm:py-14 lg:items-center lg:px-12">
        <div className="w-full max-w-md">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-muted">
            Log masuk
          </p>
          <h2 className="mt-2 text-2xl font-bold">Selamat kembali</h2>
          <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-muted">
            Gunakan akaun Google yang didaftarkan oleh HR untuk masuk ke sistem bengkel.
          </p>

          {errorText ? (
            <p
              role="alert"
              className="mt-6 rounded-control border border-accent-soft bg-warning-soft px-3 py-3 text-sm text-warning"
            >
              {errorText}
            </p>
          ) : null}

          <a
            href={apiUrl('/auth/google/start')}
            onClick={() => setBusy(true)}
            aria-disabled={busy}
            className="mt-8 flex w-full items-center justify-center gap-3 rounded-control border border-border-strong bg-surface px-4 py-3 text-sm font-semibold text-ink shadow-sm transition-colors hover:bg-canvas aria-disabled:opacity-60"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5">
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.96-1.07 7.95-2.9l-3.88-3c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.26v3.09A12 12 0 0 0 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.27 14.29A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.37-2.29V6.62H1.26A12 12 0 0 0 0 12c0 1.94.46 3.77 1.26 5.38l4.01-3.09Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.26 6.62l4.01 3.09C6.22 6.86 8.87 4.75 12 4.75Z"
              />
            </svg>
            {busy ? 'Membuka Google…' : 'Log masuk dengan Google'}
          </a>

          <p className="mt-6 text-xs leading-relaxed text-ink-muted">
            Tidak boleh log masuk? Pastikan HR telah mendaftarkan e-mel Google anda dan status
            pekerja anda aktif.
          </p>
        </div>
      </section>
    </div>
  );
}
