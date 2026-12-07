import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { getCutPlanStatus } from '@/lib/server/cut-plans';

type Params = { params: Promise<{ id: string }> };

/** GET: último plan del documento + vigencia respecto al despiece actual + herrajes (lista de compras) */
export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  try {
    const status = await getCutPlanStatus(id);
    return NextResponse.json(status);
  } catch (e) {
    console.error('GET /api/quotations/[id]/cut-plan error:', e);
    return NextResponse.json({ error: 'Error al consultar el plan de corte' }, { status: 500 });
  }
}
