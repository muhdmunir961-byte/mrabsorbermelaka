import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { actionsForRole } from './actions.js';

describe('ABSO action permissions', () => {
  const names = (role: string) => actionsForRole(role).map((a) => a.name);

  it('gives STAFF no actions', () => {
    assert.deepEqual(names('STAFF'), []);
  });
  it('lets ADMIN_HR change quota and settings, not reset data', () => {
    const list = names('ADMIN_HR');
    assert.ok(list.includes('set_leave_quota'));
    assert.ok(list.includes('set_setting'));
    assert.ok(!list.includes('reset_attendance'));
    assert.ok(!list.includes('reset_operational_data'));
  });
  it('lets OWNER reset attendance and operational data', () => {
    const list = names('OWNER');
    assert.ok(list.includes('reset_attendance'));
    assert.ok(list.includes('reset_operational_data'));
  });
  it('marks destructive actions as needing a confirm phrase', () => {
    const owner = actionsForRole('OWNER');
    for (const name of ['reset_attendance', 'reset_operational_data']) {
      const spec = owner.find((a) => a.name === name);
      assert.ok(spec?.confirmPhrase, `${name} must require a confirm phrase`);
    }
  });
  it('never offers an action twice', () => {
    const list = names('OWNER');
    assert.equal(new Set(list).size, list.length);
  });
});
