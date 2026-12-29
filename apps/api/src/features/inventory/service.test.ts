import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseScanToken } from './service.js';

describe('stock scan token', () => {
  it('accepts a plain token', () => {
    assert.equal(normaliseScanToken(' MRST-ABC123 '), 'MRST-ABC123');
  });
  it('extracts t from a scan URL', () => {
    assert.equal(normaliseScanToken('https://mrabsorbermelaka.biz.id/scan?t=MRST-XYZ'), 'MRST-XYZ');
  });
  it('keeps the URL when no token parameter exists', () => {
    assert.equal(normaliseScanToken('https://example.com/qr'), 'https://example.com/qr');
  });
  it('accepts a legacy token parameter', () => {
    assert.equal(normaliseScanToken('http://localhost/scan?token=AB-1'), 'AB-1');
  });
  it('returns empty for blank input', () => {
    assert.equal(normaliseScanToken('   '), '');
  });
});
