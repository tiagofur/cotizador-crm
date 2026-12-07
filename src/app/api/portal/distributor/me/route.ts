import { NextRequest, NextResponse } from 'next/server';
import { distributorDiscount, distributorGuard, getDistributor } from '@/lib/server/distributors';
import { getSettings } from '@/lib/server/queries';

/** Perfil del distribuidor que inició sesión: sus datos y el descuento con el que cotiza. */
export async function GET(req: NextRequest) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const [distributor, settings] = await Promise.all([getDistributor(g.distributorId), getSettings()]);
  if (!distributor) {
    return NextResponse.json({ error: 'Tu cuenta ya no pertenece a un distribuidor' }, { status: 403 });
  }
  return NextResponse.json({
    user: g.user,
    distributor: {
      id: distributor.id,
      name: distributor.name,
      company: distributor.company,
      phone: distributor.phone,
      email: distributor.email,
      address: distributor.address,
      discount: distributorDiscount(distributor, settings.distributorDiscount),
    },
  });
}
