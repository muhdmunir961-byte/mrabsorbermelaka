import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVENESS_ACTIONS,
  consumeChallenge,
  issueChallenge,
  satisfiesAction,
  type LandmarkCheck,
} from './liveness.js';

const neutral: LandmarkCheck = { found: true, yaw: 0, eyeOpen: 0.32, mouthOpen: 0.1, eyeDist: 80 };

describe('liveness challenges', () => {
  it('issues a challenge bound to the employee', () => {
    const c = issueChallenge('emp-1');
    assert.ok(c.id.length > 5);
    assert.ok(LIVENESS_ACTIONS.includes(c.action));
    assert.equal(c.employeeId, 'emp-1');
    assert.ok(c.expiresAt > Date.now());
  });

  it('a challenge is single use', () => {
    const c = issueChallenge('emp-2');
    const first = consumeChallenge(c.id, 'emp-2');
    assert.equal(first.ok, true);
    const second = consumeChallenge(c.id, 'emp-2');
    assert.equal(second.ok, false);
  });

  it('refuses a challenge issued to another employee', () => {
    const c = issueChallenge('emp-3');
    const res = consumeChallenge(c.id, 'emp-other');
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'wrong_user');
  });

  it('refuses an unknown challenge id', () => {
    const res = consumeChallenge('nope', 'emp-1');
    assert.equal(res.ok, false);
  });

  it('accepts a turned head for the turn actions', () => {
    assert.equal(satisfiesAction('TURN_LEFT', { ...neutral, yaw: -0.3 }), true);
    assert.equal(satisfiesAction('TURN_RIGHT', { ...neutral, yaw: 0.3 }), true);
    assert.equal(satisfiesAction('TURN_LEFT', neutral), false);
    assert.equal(satisfiesAction('TURN_RIGHT', { ...neutral, yaw: -0.3 }), false);
  });

  it('accepts closed eyes only for the blink action', () => {
    assert.equal(satisfiesAction('BLINK', { ...neutral, eyeOpen: 0.1 }), true);
    assert.equal(satisfiesAction('BLINK', neutral), false);
    assert.equal(satisfiesAction('TURN_LEFT', { ...neutral, eyeOpen: 0.1 }), false);
  });

  it('accepts an open mouth only for the mouth action', () => {
    assert.equal(satisfiesAction('OPEN_MOUTH', { ...neutral, mouthOpen: 0.45 }), true);
    assert.equal(satisfiesAction('OPEN_MOUTH', neutral), false);
  });

  it('fails when no face was found', () => {
    const none: LandmarkCheck = { found: false, yaw: null, eyeOpen: null, mouthOpen: null, eyeDist: null };
    for (const action of LIVENESS_ACTIONS) assert.equal(satisfiesAction(action, none), false);
  });
});
