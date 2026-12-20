import { useEffect, useState } from 'react';
import { z } from 'zod';
import { ApiError, api } from '../lib/api';
import { PinInput } from '../components/PinInput';

const PinStateSchema = z.object({ hasPin: z.boolean() });

export function PinChangeCard() {
  const [hasPin, setHasPin] = useState<boolean | null>(null);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void api('/auth/pin', PinStateSchema)
      .then((state) => setHasPin(state.hasPin))
      .catch(() => setHasPin(false));
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (newPin.length !== 6) {
      setError('Masukkan PIN baharu 6 digit.');
      return;
    }
    if (newPin !== confirmPin) {
      setError('PIN baharu dan ulangannya tidak sama.');
      return;
    }
    if (hasPin && currentPin.length !== 6) {
      setError('Masukkan PIN semasa 6 digit.');
      return;
    }
    setBusy(true);
    try {
      await api('/auth/pin', z.undefined(), {
        method: 'POST',
        body: JSON.stringify({
          pin: newPin,
          ...(hasPin ? { currentPin } : {}),
        }),
      });
      setNotice('PIN kehadiran dikemas kini.');
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      setHasPin(true);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'PIN gagal dikemas kini.');
    } finally {
      setBusy(false);
    }
  }

  if (hasPin === null) return null;

  return (
    <section
      aria-labelledby="pin-change-heading"
      className="rounded-panel border border-border bg-surface p-5"
    >
      <h2
        id="pin-change-heading"
        className="text-sm font-semibold uppercase tracking-wide text-ink-muted"
      >
        PIN kehadiran
      </h2>
      <p className="mt-2 text-sm text-ink-muted">
        {hasPin
          ? 'Tukar PIN 6 digit yang digunakan untuk daftar masuk dan keluar.'
          : 'Tetapkan PIN 6 digit untuk daftar masuk dan keluar.'}
      </p>
      <form onSubmit={(event) => void save(event)} className="mt-4 space-y-4" noValidate>
        {hasPin ? (
          <PinInput
            id="current-pin"
            label="PIN semasa"
            value={currentPin}
            onChange={setCurrentPin}
          />
        ) : null}
        <PinInput id="change-new-pin" label="PIN baharu" value={newPin} onChange={setNewPin} />
        <PinInput
          id="change-confirm-pin"
          label="Ulang PIN baharu"
          value={confirmPin}
          onChange={setConfirmPin}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-control bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink disabled:opacity-50"
          >
            {busy ? 'Menyimpan…' : 'Simpan PIN'}
          </button>
          {notice ? (
            <p role="status" className="text-sm font-medium text-success">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-accent">
              {error}
            </p>
          ) : null}
        </div>
      </form>
    </section>
  );
}
