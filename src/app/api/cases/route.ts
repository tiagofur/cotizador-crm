/* Casos de posventa de todos los pedidos, con filtros por estado, cliente, pedido y texto.
   Ver docs/GARANTIAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { listCases } from '@/lib/server/warranty';
import { CASE_STATUSES } from '@/lib/warranty';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  const status = sp.get('status') ?? undefined;
  if (status && !(CASE_STATUSES as readonly string[]).includes(status)) {
    return NextResponse.json({ error: 'Estado no válido' }, { status: 400 });
  }
  const cases = await listCases({
    status,
    quotationId: sp.get('quotationId') ?? undefined,
    clientId: sp.get('clientId') ?? undefined,
    q: sp.get('q') ?? undefined,
  });
  return NextResponse.json({ cases });
}
