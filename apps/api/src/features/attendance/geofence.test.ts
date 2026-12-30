import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { haversineMeters } from './service.js';

const MELAKA = { lat: 2.20186, lon: 102.27546, radius: 150 };
const SUNGAI_UDANG = { lat: 2.2913565, lon: 102.1399621, radius: 150 };

describe('workshop geofence', () => {
  it('is zero metres at the branch point', () => {
    assert.equal(haversineMeters(MELAKA.lat, MELAKA.lon, MELAKA.lat, MELAKA.lon), 0);
  });

  it('accepts a point about 100 m away', () => {
    const d = haversineMeters(MELAKA.lat, MELAKA.lon, MELAKA.lat + 0.0009, MELAKA.lon);
    assert.ok(d <= MELAKA.radius, `expected inside, got ${d} m`);
  });

  it('accepts a point just inside 150 m', () => {
    const d = haversineMeters(MELAKA.lat, MELAKA.lon, MELAKA.lat + 0.00134, MELAKA.lon);
    assert.ok(d <= MELAKA.radius, `expected inside, got ${d} m`);
  });

  it('rejects a point just outside 150 m', () => {
    const d = haversineMeters(MELAKA.lat, MELAKA.lon, MELAKA.lat + 0.00136, MELAKA.lon);
    assert.ok(d > MELAKA.radius, `expected outside, got ${d} m`);
  });

  it('rejects a Kuala Lumpur coordinate (~123 km away)', () => {
    const d = haversineMeters(MELAKA.lat, MELAKA.lon, 3.139, 101.6869);
    assert.ok(d > 100_000, `expected far, got ${d} m`);
  });

  it('separates the two branches (~15 km apart)', () => {
    const d = haversineMeters(MELAKA.lat, MELAKA.lon, SUNGAI_UDANG.lat, SUNGAI_UDANG.lon);
    assert.ok(d > 10_000 && d < 20_000, `expected ~15 km, got ${d} m`);
  });
});
