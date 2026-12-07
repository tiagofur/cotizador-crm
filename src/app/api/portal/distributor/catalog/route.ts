import { NextRequest, NextResponse } from 'next/server';
import { distributorGuard, getDistributorCatalog } from '@/lib/server/distributors';

/** Catálogo para el portal: muebles con precio de lista por acabado, acabados y cubiertas.
 *  Nunca incluye despieces ni costos. */
export async function GET(req: NextRequest) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const catalog = await getDistributorCatalog(g.distributorId);
  if (!catalog) return NextResponse.json({ error: 'Tu cuenta ya no pertenece a un distribuidor' }, { status: 403 });
  return NextResponse.json(catalog);
}
