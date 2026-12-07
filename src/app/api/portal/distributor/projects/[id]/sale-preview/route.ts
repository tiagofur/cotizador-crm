import { NextRequest, NextResponse } from 'next/server';
import { distributorGuard, previewDistributorSale, toServiceResponse } from '@/lib/server/distributors';

type Params = { params: Promise<{ id: string }> };

/** Importe del proyecto a precios de hoy, para confirmar la venta si cambiaron desde la cotización. */
export async function GET(req: NextRequest, { params }: Params) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const { id } = await params;
  return toServiceResponse(await previewDistributorSale(g.distributorId, id));
}
