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
 * Makes the ServiceType table match the list admin edits in Settings: missing
 * names are created with sensible defaults, names removed from the list are
 * deleted when no job references them (jobs use Restrict), and referenced ones
 * are kept so history stays intact.
 */
export async function syncServiceCatalog(raw: string) {
  const names = parseCatalogList(raw);
  if (!names.length) return { added: 0, removed: 0, kept: 0, total: 0 };
  const existing = await prisma.serviceType.findMany({
    select: { id: true, name: true, _count: { select: { jobs: true } } },
  });
  const have = new Set(existing.map((r) => r.name));
  let added = 0;
  for (const name of names) {
    if (have.has(name)) continue;
    await prisma.serviceType.create({
      data: { name, defaultMinutes: 60, defaultCommissionSen: 1500 },
    });
    added += 1;
  }
  let removed = 0;
  let kept = 0;
  const wanted = new Set(names);
  for (const row of existing) {
    if (wanted.has(row.name)) continue;
    if (row._count.jobs > 0) {
      kept += 1;
      continue;
    }
    await prisma.serviceType.delete({ where: { id: row.id } });
    removed += 1;
  }
  return { added, removed, kept, total: names.length };
}
