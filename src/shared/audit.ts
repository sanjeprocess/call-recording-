import type { Request } from 'express';
import type { AuditAction } from '../generated/prisma/enums.js';
import type { Db } from './db.js';

export interface AuditContext {
  ip: string | null;
  userAgent: string | null;
}

export interface AuditEntry extends Partial<AuditContext> {
  actorId?: string | null;
  action: AuditAction;
  resourceId?: string | null;
  /** Small, non-sensitive facts only. Never tokens, passwords, keys or phone numbers. */
  metadata?: Record<string, string | number | boolean | null>;
}

export function auditContext(req: Request): AuditContext {
  return { ip: req.ip ?? null, userAgent: req.get('user-agent')?.slice(0, 256) ?? null };
}

/** Append-only write (the DB role cannot UPDATE/DELETE audit_logs). */
export async function writeAudit(db: Pick<Db, 'auditLog'>, e: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      actorId: e.actorId ?? null,
      action: e.action,
      resourceId: e.resourceId ?? null,
      ip: e.ip ?? null,
      userAgent: e.userAgent ?? null,
      ...(e.metadata ? { metadata: e.metadata } : {}),
    },
  });
}
