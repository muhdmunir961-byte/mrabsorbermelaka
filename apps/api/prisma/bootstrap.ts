import { prisma } from '../src/db.js';

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_BOOTSTRAP !== 'true') {
  throw new Error('Refusing to run bootstrap in production without ALLOW_BOOTSTRAP=true');
}

const BRANCHES = [
  {
    code: 'MELAKA_UTAMA',
    name: 'Melaka Utama',
    latitude: 2.1896,
    longitude: 102.2501,
    geofenceRadiusM: 150,
  },
  {
    code: 'AYER_KEROH',
    name: 'Melaka Ayer Keroh',
    latitude: 2.2758,
    longitude: 102.2934,
    geofenceRadiusM: 150,
  },
  {
    code: 'SUNGAI_UDANG',
    name: 'Sungai Udang',
    latitude: 2.293,
    longitude: 102.142,
    geofenceRadiusM: 150,
  },
];

const SERVICES = [
  { name: 'Absorber Depan (L/R)', defaultMinutes: 45, defaultCommissionSen: 1500 },
  { name: 'Alignment & Balancing', defaultMinutes: 20, defaultCommissionSen: 800 },
  { name: 'Major Service (Full)', defaultMinutes: 90, defaultCommissionSen: 3500 },
  { name: 'Brakes', defaultMinutes: 40, defaultCommissionSen: 1800 },
  { name: 'Balancing', defaultMinutes: 15, defaultCommissionSen: 600 },
];

for (const branch of BRANCHES) {
  await prisma.branch.upsert({ where: { code: branch.code }, update: {}, create: branch });
}
for (const service of SERVICES) {
  await prisma.serviceType.upsert({ where: { name: service.name }, update: {}, create: service });
}

const ITEMS = [
  {
    sku: 'MR-ABS-MYV-F',
    name: 'Absorber depan Myvi 1.5',
    minLevel: 6,
    opening: { MELAKA_UTAMA: 18, SUNGAI_UDANG: 7 },
  },
  {
    sku: 'MR-ABS-BEZ-R',
    name: 'Absorber belakang Bezza',
    minLevel: 6,
    opening: { MELAKA_UTAMA: 14, SUNGAI_UDANG: 4 },
  },
  {
    sku: 'MR-ABS-VIO-F',
    name: 'Absorber depan Vios',
    minLevel: 5,
    opening: { MELAKA_UTAMA: 9, SUNGAI_UDANG: 5 },
  },
  {
    sku: 'MR-MNT-UNI',
    name: 'Mounting absorber (sepasang)',
    minLevel: 8,
    opening: { MELAKA_UTAMA: 22, SUNGAI_UDANG: 11 },
  },
  {
    sku: 'MR-DST-UNI',
    name: 'Dust cover + bump stop',
    minLevel: 8,
    opening: { MELAKA_UTAMA: 5, SUNGAI_UDANG: 3 },
  },
  {
    sku: 'MR-ABS-X70-R',
    name: 'Absorber belakang X70',
    minLevel: 4,
    opening: { MELAKA_UTAMA: 3, SUNGAI_UDANG: 1 },
  },
];
const allBranches = await prisma.branch.findMany({ select: { id: true, code: true } });
for (const item of ITEMS) {
  const existing = await prisma.inventoryItem.findUnique({ where: { sku: item.sku } });
  if (existing) continue;
  await prisma.inventoryItem.create({
    data: {
      sku: item.sku,
      name: item.name,
      minLevel: item.minLevel,
      levels: {
        create: allBranches.map((b) => ({
          branchId: b.id,
          quantity: (item.opening as Record<string, number>)[b.code] ?? 0,
        })),
      },
    },
  });
}
console.log(
  `bootstrapped ${BRANCHES.length} branches, ${SERVICES.length} services and ${ITEMS.length} inventory items`,
);
await prisma.$disconnect();
