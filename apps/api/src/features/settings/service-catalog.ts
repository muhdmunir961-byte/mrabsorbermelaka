import { prisma } from '../../db.js';

/** Splits a textarea value (one item per line, or comma separated) into names. */
export function parseCatalogList(raw: string): string[] {
  return [
    ...new Set(
      String(raw ?? '')
        .split(/[\n,]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Keeps the ServiceType table in step with the list admin edits in Settings.
 * Existing rows are left alone (jobs reference them), missing names are added
 * with sensible defaults so the job form can offer them straight away.
 */
export async function syncServiceCatalog(raw: string) {
  const names = parseCatalogList(raw);
  if (!names.length) return { added: 0, total: 0 };
  const existing = await prisma.serviceType.findMany({ select: { name: true } });
  const have = new Set(existing.map((r) => r.name));
  let added = 0;
  for (const name of names) {
    if (have.has(name)) continue;
    await prisma.serviceType.create({
      data: { name, defaultMinutes: 60, defaultCommissionSen: 1500 },
    });
    added += 1;
  }
  return { added, total: names.length };
}
