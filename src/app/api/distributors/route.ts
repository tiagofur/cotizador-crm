import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { listDistributorSummaries } from '@/lib/server/distributors';

/** Distribuidores del CRM con su acceso al portal y el embudo de sus proyectos. */
export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  return NextResponse.json(await listDistributorSummaries());
}
