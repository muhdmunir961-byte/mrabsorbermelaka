const KL_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Calendar date in Asia/Kuala_Lumpur represented as UTC midnight. */
export function workDateFor(instant: Date = new Date()): Date {
  const kl = new Date(instant.getTime() + KL_OFFSET_MS);
  return new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth(), kl.getUTCDate()));
}

/** First instant of a calendar month in Asia/Kuala_Lumpur, as UTC. */
export function klMonthStart(instant: Date = new Date()): Date {
  const kl = new Date(instant.getTime() + KL_OFFSET_MS);
  return new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth(), 1) - KL_OFFSET_MS);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}
