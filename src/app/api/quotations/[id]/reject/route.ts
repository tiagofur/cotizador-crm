import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { rejectDistributorOrder, toServiceResponse } from '@/lib/server/distributors';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string }> };

/** Rechaza la venta de un distribuidor que está Por aprobar. El motivo es obligatorio y
 *  el proyecto le vuelve a su portal para corregirlo y reenviarlo. */
export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { reason?: unknown };
  const user = await getAuthUser(req);
  const author = user?.name ?? 'La fábrica';
  const result = await rejectDistributorOrder(id, String(body.reason ?? ''), author);
  if (result.ok) {
    await recordAudit({
      user,
      action: 'QUOTATION_REJECTED',
      entity: 'Quotation',
      entityId: id,
      summary: `Solicitud ${id} rechazada`,
    });
  }
  return toServiceResponse(result, () => ({ ok: true }));
}
