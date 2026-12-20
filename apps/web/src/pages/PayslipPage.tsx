import { useCallback, useEffect, useState } from 'react';
import type { z } from 'zod';
import { formatRinggit } from '@mr/shared';
import { PayslipList } from '@mr/shared';
import { ApiError, api } from '../lib/api';

const MONTHS = [
  'Januari',
  'Februari',
  'Mac',
  'April',
  'Mei',
  'Jun',
  'Julai',
  'Ogos',
  'September',
  'Oktober',
  'November',
  'Disember',
];

export function PayslipPage() {
  const [slips, setSlips] = useState<z.infer<typeof PayslipList>['items']>([]);
  const [selected, setSelected] = useState<z.infer<typeof PayslipList>['items'][number] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const data = await api('/payroll/payslips', PayslipList);
    setSlips(data.items);
    setSelected((current) => current ?? data.items[0] ?? null);
  }, []);

  useEffect(() => {
    void load()
      .catch((caught: unknown) =>
        setError(caught instanceof ApiError ? caught.message : 'Slip gaji tidak dapat dimuatkan.'),
      )
      .finally(() => setLoaded(true));
  }, [load]);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-2xl font-bold">Slip Gaji</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Hanya payroll yang diluluskan atau sudah dibayar dipaparkan.
          </p>
        </div>
        {selected ? (
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-10 rounded-control border border-border-strong bg-surface px-4 py-2 text-sm font-semibold"
          >
            Cetak / Simpan PDF
          </button>
        ) : null}
      </header>

      {error ? (
        <p role="alert" className="text-sm text-accent">
          {error}
        </p>
      ) : null}

      {!loaded ? (
        <p role="status" className="text-sm text-ink-muted">
          Memuatkan slip gaji…
        </p>
      ) : slips.length === 0 ? (
        <p className="rounded-panel border border-border bg-surface p-4 text-sm text-ink-muted">
          Belum ada slip gaji yang diluluskan.
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
          <ul className="space-y-2 print:hidden">
            {slips.map((slip) => (
              <li key={slip.runId}>
                <button
                  type="button"
                  onClick={() => setSelected(slip)}
                  className={`w-full rounded-panel border px-4 py-3 text-left text-sm ${
                    selected?.runId === slip.runId
                      ? 'border-accent bg-accent-soft text-accent-strong'
                      : 'border-border bg-surface'
                  }`}
                >
                  <span className="block font-semibold">
                    {MONTHS[slip.periodMonth - 1]} {slip.periodYear}
                  </span>
                  <span className="tabular mt-0.5 block text-xs text-ink-muted">
                    {formatRinggit(slip.netPaySen)} ·{' '}
                    {slip.status === 'PAID' ? 'Dibayar' : 'Diluluskan'}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {selected ? (
            <article className="rounded-panel border border-border bg-surface p-6">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-4">
                <div>
                  <p className="text-lg font-black tracking-tight">
                    <span className="text-accent">MR.</span> ABSORBER
                  </p>
                  <p className="mt-1 text-xs text-ink-muted">Slip Gaji Pekerja</p>
                </div>
                <div className="text-right text-sm">
                  <p className="font-semibold">
                    {MONTHS[selected.periodMonth - 1]} {selected.periodYear}
                  </p>
                  <p className="text-xs text-ink-muted">Status: {selected.status}</p>
                </div>
              </div>

              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs uppercase text-ink-muted">Pekerja</dt>
                  <dd className="font-semibold">{selected.fullName}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-ink-muted">Peranan</dt>
                  <dd>{selected.roleLabel}</dd>
                </div>
              </dl>

              <table className="mt-5 w-full text-sm">
                <tbody className="divide-y divide-border">
                  <tr>
                    <th scope="row" className="py-2 text-left font-medium">
                      Gaji asas
                    </th>
                    <td className="tabular py-2 text-right">
                      {formatRinggit(selected.baseSalarySen)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-2 text-left font-medium">
                      Komisen
                    </th>
                    <td className="tabular py-2 text-right">
                      {formatRinggit(selected.commissionSen)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-2 text-left font-medium">
                      OT ({selected.overtimeHours} jam)
                    </th>
                    <td className="tabular py-2 text-right text-ink-muted">
                      termasuk dalam pengiraan
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-2 text-left font-medium">
                      Potongan
                    </th>
                    <td className="tabular py-2 text-right text-accent">
                      -{formatRinggit(selected.deductionsSen)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-3 text-left text-base font-bold">
                      Gaji bersih
                    </th>
                    <td className="tabular py-3 text-right text-base font-bold">
                      {formatRinggit(selected.netPaySen)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </article>
          ) : null}
        </div>
      )}
    </div>
  );
}
