import type { SessionUser } from '../../auth/session.js';
import { forbidden, validationFailed } from '../../errors.js';
import { prisma } from '../../db.js';
import { recordAudit } from '../audit/service.js';
import { setSetting } from '../settings/service.js';
import { leaveEntitlementFor } from '../settings/leave-quota.js';
import { decideRequest } from '../leave/service.js';
import { createAnnouncement } from '../notifications/service.js';

export type ActionName =
  | 'set_leave_quota'
  | 'set_employee_leave_quota'
  | 'decide_leave'
  | 'announce'
  | 'set_setting'
  | 'reset_attendance'
  | 'reset_operational_data';

export interface AiActionSpec {
  name: ActionName;
  description: string;
  roles: readonly string[];
  /** Destructive actions must be confirmed by a human (see confirmPhrase). */
  destructive?: boolean;
  confirmPhrase?: string;
  args: Record<string, string>;
}

var ADMIN: readonly string[] = ['ADMIN_HR', 'OWNER', 'PRODUCER'];
var OWNER: readonly string[] = ['OWNER', 'PRODUCER'];

export const AI_ACTIONS: AiActionSpec[] = [
  {
    name: 'set_leave_quota',
    description: 'Set the annual leave quota (days) for every active employee and their balances.',
    roles: ADMIN,
    args: { days: 'number 0-120' },
  },
  {
    name: 'set_employee_leave_quota',
    description: 'Set the annual leave quota (days) for one employee, by email or full name.',
    roles: ADMIN,
    args: { employee: 'email or full name', days: 'number 0-120' },
  },
  {
    name: 'decide_leave',
    description: 'Approve or reject a pending leave/MC request by id.',
    roles: ADMIN,
    args: { requestId: 'uuid', decision: 'APPROVE|REJECT', note: 'optional text' },
  },
  {
    name: 'announce',
    description: 'Post a company announcement to staff.',
    roles: ADMIN,
    args: { title: 'text', body: 'text' },
  },
  {
    name: 'set_setting',
    description: 'Change an app setting (e.g. company.annualLeave, stock.services, company.shiftStart).',
    roles: ADMIN,
    args: { key: 'setting key', value: 'new value' },
  },
  {
    name: 'reset_attendance',
    description: 'Delete attendance records (destructive, needs confirm=CONFIRM).',
    roles: OWNER,
    destructive: true,
    confirmPhrase: 'CONFIRM',
    args: { scope: 'all|today' },
  },
  {
    name: 'reset_operational_data',
    description:
      'Wipe operational records (attendance, leave requests, ratings, notifications, invites, audit) keeping employees and settings (destructive, needs confirm=RESET).',
    roles: OWNER,
    destructive: true,
    confirmPhrase: 'RESET',
    args: { confirm: 'type RESET' },
  },
];

/** Actions the given role may call. Server-side check only — never trust the client. */
export function actionsForRole(role: string): AiActionSpec[] {
  return AI_ACTIONS.filter((a) => a.roles.includes(role));
}

function asNumber(v: unknown, name: string, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw validationFailed([{ path: name, message: `${name} must be a number` }]);
  const r = Math.round(n);
  if (r < min || r > max) throw validationFailed([{ path: name, message: `${name} must be between ${min} and ${max}` }]);
  return r;
}

export interface AiActionResult {
  action: ActionName;
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
}

export async function runAiAction(
  user: SessionUser,
  input: { action: string; args?: Record<string, unknown>; confirm?: string },
): Promise<AiActionResult> {
  const spec = AI_ACTIONS.find((a) => a.name === input.action);
  if (!spec) {
    throw validationFailed([{ path: 'action', message: 'Unknown action' }], 'Unknown action');
  }
  if (!spec.roles.includes(user.role)) {
    throw forbidden('Your role cannot run this action');
  }
  const args = input.args ?? {};
  if (spec.destructive) {
    const phrase = String(input.confirm ?? args.confirm ?? '').trim().toUpperCase();
    if (phrase !== spec.confirmPhrase) {
      throw validationFailed(
        [{ path: 'confirm', message: `Type ${spec.confirmPhrase} to confirm this action.` }],
        `Confirmation required — type ${spec.confirmPhrase}`,
      );
    }
  }
  let result: AiActionResult;
  switch (spec.name) {
    case 'set_leave_quota': {
      const days = asNumber(args.days, 'days', 0, 120);
      const applied = await leaveEntitlementFor(days, new Date().getFullYear());
      await setSetting(user, 'company.annualLeave', String(days));
      result = {
        action: spec.name,
        ok: true,
        message: `Annual leave quota set to ${days} days for ${applied.employees} employees.`,
        data: { ...applied },
      };
      break;
    }
    case 'set_employee_leave_quota': {
      const who = String(args.employee ?? '').trim().toLowerCase();
      const days = asNumber(args.days, 'days', 0, 120);
      if (!who) throw validationFailed([{ path: 'employee', message: 'employee email or name is required' }]);
      const target = await prisma.employee.findFirst({
        where: {
          OR: [{ email: { contains: who } }, { fullName: { contains: who, mode: 'insensitive' } }],
        },
        select: { id: true, fullName: true },
      });
      if (!target) throw validationFailed([{ path: 'employee', message: 'Employee not found' }]);
      await prisma.employee.update({ where: { id: target.id }, data: { leaveEntitlementDays: days } });
      const year = new Date().getFullYear();
      await prisma.leaveBalance.upsert({
        where: { employeeId_year: { employeeId: target.id, year } },
        update: { entitlementDays: days },
        create: { employeeId: target.id, year, entitlementDays: days },
      });
      result = {
        action: spec.name,
        ok: true,
        message: `${target.fullName} annual leave quota set to ${days} days.`,
        data: { employeeId: target.id, fullName: target.fullName, days },
      };
      break;
    }
    case 'decide_leave': {
      const requestId = String(args.requestId ?? '').trim();
      const decision = String(args.decision ?? '').toUpperCase();
      if (!requestId) throw validationFailed([{ path: 'requestId', message: 'requestId is required' }]);
      if (decision !== 'APPROVE' && decision !== 'REJECT') {
        throw validationFailed([{ path: 'decision', message: 'decision must be APPROVE or REJECT' }]);
      }
      const row = await decideRequest(user, requestId, {
        decision,
        ...(args.note ? { note: String(args.note).slice(0, 300) } : {}),
      });
      result = {
        action: spec.name,
        ok: true,
        message: `Request ${requestId} ${decision === 'APPROVE' ? 'approved' : 'rejected'}.`,
        data: { id: row.id, status: row.status },
      };
      break;
    }
    case 'announce': {
      const title = String(args.title ?? '').trim().slice(0, 160);
      const body = String(args.body ?? '').trim().slice(0, 2000);
      if (title.length < 3 || body.length < 3) {
        throw validationFailed([{ path: 'title', message: 'title and body are required' }]);
      }
      const row = await createAnnouncement(user, { title, body });
      result = { action: spec.name, ok: true, message: 'Announcement posted.', data: { id: row.id } };
      break;
    }
    case 'set_setting': {
      const key = String(args.key ?? '').trim();
      if (!key) throw validationFailed([{ path: 'key', message: 'key is required' }]);
      const out = await setSetting(user, key, String(args.value ?? ''));
      result = { action: spec.name, ok: true, message: `Setting ${key} saved.`, data: { ...out } };
      break;
    }
    case 'reset_attendance': {
      const scope = String(args.scope ?? 'all').toLowerCase() === 'today' ? 'today' : 'all';
      const where = scope === 'today' ? { workDate: { gte: new Date(new Date().setUTCHours(0, 0, 0, 0)) } } : {};
      const { count } = await prisma.attendanceRecord.deleteMany({ where });
      await recordAudit({
        actor: user,
        action: 'AI_RESET_ATTENDANCE',
        entityType: 'AttendanceRecord',
        entityId: 'bulk',
        metadata: { scope, deleted: count },
      });
      result = {
        action: spec.name,
        ok: true,
        message: `Deleted ${count} attendance record${count === 1 ? '' : 's'}.`,
        data: { deleted: count, scope },
      };
      break;
    }
    case 'reset_operational_data': {
      const counts: Record<string, number> = {};
      const tables: [string, () => Promise<{ count: number }>][] = [
        ['AttendanceRecord', () => prisma.attendanceRecord.deleteMany()],
        ['LeaveRequest', () => prisma.leaveRequest.deleteMany()],
        ['Notification', () => prisma.notification.deleteMany()],
        ['RatingToken', () => prisma.ratingToken.deleteMany()],
        ['CustomerRating', () => prisma.customerRating.deleteMany()],
        ['BranchReview', () => prisma.branchReview.deleteMany()],
        ['InviteLink', () => prisma.inviteLink.deleteMany()],
        ['AuditEvent', () => prisma.auditEvent.deleteMany()],
      ];
      for (const [name, fn] of tables) {
        try {
          const r = await fn();
          counts[name] = r.count;
        } catch {
          counts[name] = -1;
        }
      }
      await recordAudit({
        actor: user,
        action: 'AI_RESET_OPERATIONAL_DATA',
        entityType: 'System',
        entityId: 'reset',
        metadata: { counts },
      });
      result = {
        action: spec.name,
        ok: true,
        message: 'Operational data reset. Employees, branches and settings were kept.',
        data: { counts },
      };
      break;
    }
    default:
      throw validationFailed([{ path: 'action', message: 'Unknown action' }], 'Unknown action');
  }
  return result;
}
