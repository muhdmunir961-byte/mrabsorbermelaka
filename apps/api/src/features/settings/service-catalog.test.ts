import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalogList } from './service-catalog.js';

describe('service catalogue list parsing', () => {
  it('splits on new lines and trims', () => {
    assert.deepEqual(parseCatalogList('Brakes\nAlignment & Balancing\n'), [
      'Brakes',
      'Alignment & Balancing',
    ]);
  });
  it('splits on commas too', () => {
    assert.deepEqual(parseCatalogList('Brakes, Balancing'), ['Brakes', 'Balancing']);
  });
  it('dedupes while keeping order', () => {
    assert.deepEqual(parseCatalogList('Brakes\nBrakes\nOther'), ['Brakes', 'Other']);
  });
  it('drops blank lines', () => {
    assert.deepEqual(parseCatalogList('\n\nBrakes\n \n'), ['Brakes']);
  });
  it('returns an empty list for empty input', () => {
    assert.deepEqual(parseCatalogList(''), []);
    assert.deepEqual(parseCatalogList(undefined as unknown as string), []);
  });
});
