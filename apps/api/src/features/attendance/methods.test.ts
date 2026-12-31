import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isAcceptedClockMethod } from './service.js';

describe('clock-in methods', () => {
  it('accepts a face scan', () => {
    assert.equal(isAcceptedClockMethod('FACE'), true);
  });
  it('accepts a device passkey (Face ID / fingerprint)', () => {
    assert.equal(isAcceptedClockMethod('BIOMETRIC'), true);
  });
  it('rejects a PIN alone', () => {
    assert.equal(isAcceptedClockMethod('PIN'), false);
  });
  it('rejects manual attendance', () => {
    assert.equal(isAcceptedClockMethod('MANUAL'), false);
  });
  it('rejects unknown methods', () => {
    assert.equal(isAcceptedClockMethod('NONE'), false);
  });
});
