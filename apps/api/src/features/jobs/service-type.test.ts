import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseServiceTypePatch } from './service.js';

describe('service type edit rules', () => {
  it('clamps minutes into 5..600', () => {
    assert.equal(normaliseServiceTypePatch({ defaultMinutes: 1 }).defaultMinutes, 5);
    assert.equal(normaliseServiceTypePatch({ defaultMinutes: 9999 }).defaultMinutes, 600);
    assert.equal(normaliseServiceTypePatch({ defaultMinutes: 74.6 }).defaultMinutes, 75);
  });
  it('never allows a negative commission', () => {
    assert.equal(normaliseServiceTypePatch({ defaultCommissionSen: -50 }).defaultCommissionSen, 0);
  });
  it('trims a service name', () => {
    assert.equal(normaliseServiceTypePatch({ name: '  Brakes  ' }).name, 'Brakes');
  });
  it('leaves omitted fields undefined so partial patches work', () => {
    const out = normaliseServiceTypePatch({ defaultMinutes: 45 });
    assert.equal(out.name, undefined);
    assert.equal(out.defaultCommissionSen, undefined);
  });
});
