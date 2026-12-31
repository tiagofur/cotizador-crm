import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { applyDiscountApprovalDecision } from '@/lib/server/discounts';

type Params = { params: Promise<{ id: string }> };

function parseDecision(raw: unknown): 'APPROVE' | 'REJECT' | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toUpperCase();
  if (v === 'APPROVE' || v === 'APROBADO') return 'APPROVE';
  if (v === 'REJECT' || v === 'RECHAZADO') return 'REJECT';
  return null;
}

/** Approves or rejects a quotation discount that exceeds the TIENDA cap. ADMIN only. */
export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;

  const admin = await getAuthUser(req);
  if (!admin) return NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }

  const decision = parseDecision(body.decision);
  if (!decision) {
    return NextResponse.json({ error: 'Decisión inválida: usa APPROVE o REJECT' }, { status: 400 });
  }

  const { id } = await params;
  const result = await applyDiscountApprovalDecision({
    quotationId: id,
    decision,
    note: typeof body.note === 'string' ? body.note : null,
    admin,
  });

  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ quotation: result.quotation });
}
