import { prisma } from '../../db.js';

export interface AuditActor {
  employeeId?: string | null;
  fullName?: string | null;
}

export interface AuditInput {
  actor?: AuditActor | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Audit writes must never break the business action they describe. Failures are
 * logged (without PII values) and swallowed so a transient log error cannot make
 * an approval or clock-in appear to fail.
 */
export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: {
        actorId: input.actor?.employeeId ?? null,
        actorName: input.actor?.fullName ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        metadata: input.metadata ? JSON.stringify(input.metadata) : null,
      },
    });
  } catch (error) {
    console.warn(
      '[audit] failed to record event',
      input.action,
      error instanceof Error ? error.message : error,
    );
  }
}

export async function listAuditEvents(limit = 100) {
  const rows = await prisma.auditEvent.findMany({
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 200),
  });
  return rows.map((row) => ({
    id: row.id,
    actorId: row.actorId,
    actorName: row.actorName,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    metadata: row.metadata,
    createdAt: row.createdAt.toISOString(),
  }));
}
