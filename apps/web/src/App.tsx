import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { z } from 'zod';
import { AppShell } from './components/AppShell';
import { ApiError, api } from './lib/api';
import { useSession } from './lib/session';
import { AdminPage } from './pages/AdminPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { ClockInPage } from './pages/ClockInPage';
import { DashboardPage } from './pages/DashboardPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { EmployeeProfilePage } from './pages/EmployeeProfilePage';
import { EmployeesPage } from './pages/EmployeesPage';
import { FaceSetupPage } from './pages/FaceSetupPage';
import { LeavePage } from './pages/LeavePage';
import { MedicalCertificatePage } from './pages/MedicalCertificatePage';
import { LoginPage } from './pages/LoginPage';
import { OperationsPage } from './pages/OperationsPage';
import { PayslipPage } from './pages/PayslipPage';
import { StaffHomePage } from './pages/StaffHomePage';

const PinStateSchema = z.object({ hasPin: z.boolean() });

function PinSetupGate({ onDone }: { onDone: () => void }) {
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (pin !== confirm) {
      setError('PIN dan ulangannya tidak sama.');
      return;
    }
    setBusy(true);
    try {
      await api('/auth/pin', z.undefined(), {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      onDone();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'PIN gagal disimpan.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-canvas px-4">
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
        className="w-full max-w-sm rounded-panel border border-border bg-surface p-6"
        noValidate
      >
        <h1 className="text-xl font-bold">Tetapkan PIN kehadiran</h1>
        <p className="mt-1 text-sm text-ink-muted">
          PIN 6 digit digunakan untuk daftar masuk dan keluar. Elakkan PIN mudah seperti 123456.
        </p>

        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="new-pin" className="block text-sm font-medium">
              PIN baharu
            </label>
            <input
              id="new-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={pin}
              onChange={(event) => setPin(event.target.value)}
              className="tabular mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-center text-lg tracking-[0.4em]"
            />
          </div>
          <div>
            <label htmlFor="confirm-pin" className="block text-sm font-medium">
              Ulang PIN
            </label>
            <input
              id="confirm-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              className="tabular mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-center text-lg tracking-[0.4em]"
            />
          </div>
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-sm text-accent">
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={busy}
          className="mt-5 w-full rounded-control bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink disabled:opacity-60"
        >
          {busy ? 'Menyimpan…' : 'Simpan PIN'}
        </button>
      </form>
    </main>
  );
}

export function App() {
  const { user, loading } = useSession();
  const [hasPin, setHasPin] = useState<boolean | null>(null);

  useEffect(() => {
    if (!user) {
      setHasPin(null);
      return;
    }
    let active = true;
    api('/auth/pin', PinStateSchema)
      .then((state) => {
        if (active) setHasPin(state.hasPin);
      })
      .catch(() => {
        if (active) setHasPin(true);
      });
    return () => {
      active = false;
    };
  }, [user]);

  if (loading) {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas">
        <p className="text-sm text-ink-muted" role="status">
          Memuatkan…
        </p>
      </main>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  if (hasPin === null) {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas">
        <p className="text-sm text-ink-muted" role="status">
          Menyediakan akaun…
        </p>
      </main>
    );
  }
  if (!hasPin) {
    return <PinSetupGate onDone={() => setHasPin(true)} />;
  }

  const isOperations = user.role === 'FOREMAN' || user.role === 'ADMIN_HR' || user.role === 'OWNER';
  const canApprove = user.role === 'ADMIN_HR' || user.role === 'OWNER';

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/home" replace />} />
      <Route element={<AppShell />}>
        <Route
          path="/dashboard"
          element={canApprove ? <DashboardPage /> : <Navigate to="/home" replace />}
        />
        <Route
          path="/analytics"
          element={canApprove ? <AnalyticsPage /> : <Navigate to="/home" replace />}
        />
        <Route
          path="/employees"
          element={canApprove ? <EmployeesPage /> : <Navigate to="/home" replace />}
        />
        <Route path="/employees/:employeeId" element={<EmployeeProfilePage />} />
        <Route path="/home" element={<StaffHomePage />} />
        <Route path="/clock" element={<ClockInPage />} />
        <Route path="/mc" element={<MedicalCertificatePage />} />
        <Route path="/face" element={<FaceSetupPage />} />
        <Route path="/leave" element={<LeavePage />} />
        <Route path="/payslips" element={<PayslipPage />} />
        <Route
          path="/approvals"
          element={canApprove ? <ApprovalsPage /> : <Navigate to="/home" replace />}
        />
        <Route
          path="/operations"
          element={isOperations ? <OperationsPage /> : <Navigate to="/home" replace />}
        />
        <Route
          path="/admin"
          element={canApprove ? <AdminPage /> : <Navigate to="/home" replace />}
        />
      </Route>
      <Route path="*" element={<Navigate to="/home" replace />} />
    </Routes>
  );
}
