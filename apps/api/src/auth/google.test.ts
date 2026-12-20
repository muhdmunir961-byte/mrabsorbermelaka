import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isEmailAllowed } from './google.js';

describe('Google login email policy', () => {
  it('accepts a normal email address when no domain allow-list is configured', () => {
    assert.equal(isEmailAllowed('pekerja@example.com'), true);
  });

  it('rejects a malformed address without a domain', () => {
    assert.equal(isEmailAllowed('pekerja'), false);
    assert.equal(isEmailAllowed('@example.com'), false);
  });
});
