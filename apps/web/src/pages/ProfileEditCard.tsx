import { useState } from 'react';
import { z } from 'zod';
import { EmployeeProfileUpdate } from '@mr/shared';
import type { EmployeeProfileView } from '@mr/shared';
import { ApiError, api } from '../lib/api';

const ResultSchema = z.object({ id: z.uuid() });

export function ProfileEditCard({
  profile,
  onSaved,
}: {
  profile: z.infer<typeof EmployeeProfileView>;
  onSaved: () => Promise<void>;
}) {
  const [fullName, setFullName] = useState(profile.fullName);
  const [phone, setPhone] = useState(profile.phone);
  const [email, setEmail] = useState(profile.email ?? '');
  const [address, setAddress] = useState(profile.address);
  const [emergencyName, setEmergencyName] = useState(profile.emergencyContactName);
  const [emergencyPhone, setEmergencyPhone] = useState(profile.emergencyContactPhone);
  const [maritalStatus, setMaritalStatus] = useState(profile.maritalStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const input = EmployeeProfileUpdate.parse({
        fullName,
        phone,
        email: email.trim() === '' ? null : email.trim(),
        address,
        emergencyContactName: emergencyName,
        emergencyContactPhone: emergencyPhone,
        maritalStatus,
      });
      await api(`/employees/${profile.id}`, ResultSchema, {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
      setNotice('Profil dikemas kini.');
      await onSaved();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Profil gagal dikemas kini.');
    } finally {
      setBusy(false);
    }
  }

  const inputClass =
    'mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2.5 text-sm';

  return (
    <section
      aria-labelledby="edit-profile-heading"
      className="rounded-panel border border-border bg-surface p-5"
    >
      <h2
        id="edit-profile-heading"
        className="text-sm font-semibold uppercase tracking-wide text-ink-muted"
      >
        Kemas kini profil
      </h2>
      <form
        onSubmit={(event) => void save(event)}
        className="mt-4 grid gap-3 sm:grid-cols-2"
        noValidate
      >
        <div>
          <label htmlFor="edit-name" className="block text-sm font-medium">
            Nama penuh
          </label>
          <input
            id="edit-name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="edit-phone" className="block text-sm font-medium">
            No. telefon
          </label>
          <input
            id="edit-phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="edit-email" className="block text-sm font-medium">
            E-mel Google
          </label>
          <input
            id="edit-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="edit-marital" className="block text-sm font-medium">
            Status perkahwinan
          </label>
          <input
            id="edit-marital"
            value={maritalStatus}
            onChange={(e) => setMaritalStatus(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="edit-address" className="block text-sm font-medium">
            Alamat
          </label>
          <input
            id="edit-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="edit-em-name" className="block text-sm font-medium">
            Hubungan kecemasan
          </label>
          <input
            id="edit-em-name"
            value={emergencyName}
            onChange={(e) => setEmergencyName(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="edit-em-phone" className="block text-sm font-medium">
            Telefon kecemasan
          </label>
          <input
            id="edit-em-phone"
            value={emergencyPhone}
            onChange={(e) => setEmergencyPhone(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-control bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink disabled:opacity-50"
          >
            {busy ? 'Menyimpan…' : 'Simpan profil'}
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
