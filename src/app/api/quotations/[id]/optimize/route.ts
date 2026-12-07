import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { generateCutPlan, CutPlanError } from '@/lib/server/cut-plans';
import type { CutPlanConfigInput } from '@/lib/types';

type Params = { params: Promise<{ id: string }> };

/** POST: genera un plan de corte BORRADOR (versión nueva) para el documento */
export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  try {
    const body = (await req.json().catch(() => ({}))) as CutPlanConfigInput;
    const plan = await generateCutPlan(id, body);
    return NextResponse.json(plan);
  } catch (e) {
    if (e instanceof CutPlanError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error('POST /api/quotations/[id]/optimize error:', e);
    return NextResponse.json({ error: 'Error al generar el plan de corte' }, { status: 500 });
  }
}
