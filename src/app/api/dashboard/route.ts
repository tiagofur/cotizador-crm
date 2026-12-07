import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { getAuditAlerts, getSettings } from '@/lib/server/queries';
import { internalDocumentsWhere } from '@/lib/server/distributors';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const [furnitureCount, piecesCount, materialsCount, hardwareCount, quotationsCount, alerts, settings] =
    await Promise.all([
      db.furniture.count(),
      db.piece.count(),
      db.material.count({ where: { active: true } }),
      db.hardware.count({ where: { active: true } }),
      // Los borradores del portal de distribuidores no cuentan como cotizaciones de la fábrica
      db.quotation.count({ where: internalDocumentsWhere }),
      getAuditAlerts(),
      getSettings(),
    ]);
  return NextResponse.json({
    furnitureCount,
    piecesCount,
    materialsCount,
    hardwareCount,
    quotationsCount,
    alerts,
    settings,
  });
}
