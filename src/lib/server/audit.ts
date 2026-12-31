import type { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser } from '@/lib/server/auth';

const MAX_SUMMARY_LENGTH = 500;

export interface AuditEntryInput {
  user?: { name?: string | null; role?: string | null } | null;
  userRole?: string;
  userName?: string;
  action: string;
  entity: string;
  entityId: string;
  summary: string;
}

/**
 * Records an append-only audit log entry without breaking already-succeeded
 * business operations if persistence fails.
 */
export async function recordAudit(input: AuditEntryInput): Promise<void> {
  const userRole = (input.user?.role ?? input.userRole ?? 'SISTEMA').trim() || 'SISTEMA';
  const userName = (input.user?.name ?? input.userName ?? 'Sistema').trim() || 'Sistema';
  const summary = input.summary.trim().slice(0, MAX_SUMMARY_LENGTH);

  try {
    await db.auditLog.create({
      data: {
        userRole,
        userName,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId,
        summary,
      },
    });
  } catch (err) {
    console.error('[audit] failed to record entry:', err);
  }
}

/** Convenience wrapper that resolves the authenticated user from the request. */
export async function recordAuditFromReq(
  req: NextRequest,
  input: Omit<AuditEntryInput, 'user'>
): Promise<void> {
  const user = await getAuthUser(req).catch(() => null);
  await recordAudit({ ...input, user });
}
