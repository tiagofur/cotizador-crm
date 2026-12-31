import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server/auth';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function parseLimit(raw: string | null): number {
  if (!raw) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, parsed));
}

/** Strictly read-only audit log endpoint for ADMIN users. */
export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;

  const limit = parseLimit(req.nextUrl.searchParams.get('limit'));
  const entityParam = req.nextUrl.searchParams.get('entity')?.trim() || '';

  const entries = await db.auditLog.findMany({
    where: entityParam ? { entity: entityParam } : undefined,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });

  return NextResponse.json({ entries });
}
