import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { applyCutPlan, CutPlanError } from '@/lib/server/cut-plans';

type Params = { params: Promise<{ id: string; planId: string }> };

/** POST: aplica el plan — tableros/pasadas reales a la maquila o modo BOARDS a la cocina */
export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, planId } = await params;
  try {
    const outcome = await applyCutPlan(id, planId);
    return NextResponse.json(outcome);
  } catch (e) {
    if (e instanceof CutPlanError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error('POST .../cut-plan/[planId]/apply error:', e);
    return NextResponse.json({ error: 'Error al aplicar el plan de corte' }, { status: 500 });
  }
}
