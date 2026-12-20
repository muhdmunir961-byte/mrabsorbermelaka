import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workDateFor, klMonthStart } from './time.js';

describe('Kuala Lumpur business dates', () => {
  it('treats 16:00 UTC as the next calendar day in Malaysia', () => {
    const date = workDateFor(new Date('2026-12-20T16:30:00.000Z'));
    assert.equal(date.toISOString(), '2026-12-21T00:00:00.000Z');
  });

  it('keeps 15:59 UTC on the same calendar day in Malaysia', () => {
    const date = workDateFor(new Date('2026-12-20T15:59:00.000Z'));
    assert.equal(date.toISOString(), '2026-12-20T00:00:00.000Z');
  });

  it('starts the month at 16:00 UTC on the previous UTC day', () => {
    const start = klMonthStart(new Date('2026-12-20T10:00:00.000Z'));
    assert.equal(start.toISOString(), '2026-11-30T16:00:00.000Z');
  });
});
