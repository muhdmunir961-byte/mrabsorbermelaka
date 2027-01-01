/**
 * Single-use liveness challenges.
 *
 * The old flow accepted any still photo that matched the enrolled face, so a
 * printed selfie or a saved screen image could pass. A challenge forces a fresh
 * frame that proves a real, moving head: blink, turn or open the mouth.
 *
 * The challenge is bound to one employee, expires after 90 seconds and is
 * consumed on first use, so a captured image + answer cannot be replayed.
 */
export type LivenessAction = 'TURN_LEFT' | 'TURN_RIGHT' | 'BLINK' | 'OPEN_MOUTH';

export const LIVENESS_ACTIONS: LivenessAction[] = ['TURN_LEFT', 'TURN_RIGHT', 'BLINK', 'OPEN_MOUTH'];

export interface LivenessChallenge {
  id: string;
  employeeId: string;
  action: LivenessAction;
  expiresAt: number;
}

const TTL_MS = 90_000;
/** Keep the map bounded: drop anything past its expiry before inserting. */
const store = new Map<string, LivenessChallenge>();

function sweep(now: number): void {
  for (const [id, entry] of store) {
    if (entry.expiresAt <= now) store.delete(id);
  }
}

export function issueChallenge(employeeId: string): LivenessChallenge {
  const now = Date.now();
  sweep(now);
  const action = LIVENESS_ACTIONS[Math.floor(Math.random() * LIVENESS_ACTIONS.length)]!;
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const challenge: LivenessChallenge = { id, employeeId, action, expiresAt: now + TTL_MS };
  store.set(id, challenge);
  return challenge;
}

export type ConsumeResult =
  | { ok: true; action: LivenessAction }
  | { ok: false; reason: 'missing' | 'expired' | 'wrong_user' };

/** Looks up and removes a challenge in one step so it can only be used once. */
export function consumeChallenge(id: string | undefined, employeeId: string): ConsumeResult {
  if (!id) return { ok: false, reason: 'missing' };
  const challenge = store.get(id);
  if (!challenge) return { ok: false, reason: 'expired' };
  store.delete(id);
  if (challenge.employeeId !== employeeId) return { ok: false, reason: 'wrong_user' };
  if (challenge.expiresAt <= Date.now()) return { ok: false, reason: 'expired' };
  return { ok: true, action: challenge.action };
}

export interface LandmarkCheck {
  found: boolean;
  yaw: number | null;
  eyeOpen: number | null;
  mouthOpen: number | null;
  eyeDist: number | null;
}

/**
 * Does the landmark geometry satisfy the requested action?
 *
 * Thresholds are deliberately generous: a phone camera at arm's length gives
 * noise, and a false reject at the workshop gate is worse than a marginal pass
 * (identity is still enforced by the descriptor + AI comparison).
 */
export function satisfiesAction(action: LivenessAction, lm: LandmarkCheck): boolean {
  if (!lm.found || lm.yaw === null) return false;
  switch (action) {
    case 'TURN_LEFT':
      return lm.yaw < -0.12;
    case 'TURN_RIGHT':
      return lm.yaw > 0.12;
    case 'BLINK':
      return lm.eyeOpen !== null && lm.eyeOpen < 0.18;
    case 'OPEN_MOUTH':
      return lm.mouthOpen !== null && lm.mouthOpen > 0.3;
    default:
      return false;
  }
}

export const LIVENESS_COPY: Record<LivenessAction, string> = {
  TURN_LEFT: 'Turn your head slightly to the left',
  TURN_RIGHT: 'Turn your head slightly to the right',
  BLINK: 'Blink your eyes once',
  OPEN_MOUTH: 'Open your mouth slightly',
};
