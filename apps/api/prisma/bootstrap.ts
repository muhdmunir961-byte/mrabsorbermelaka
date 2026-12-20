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

console.log(`bootstrapped ${BRANCHES.length} branches and ${SERVICES.length} services`);
await prisma.$disconnect();
