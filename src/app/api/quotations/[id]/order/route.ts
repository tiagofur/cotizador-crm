/* Convierte una cotización en pedido: asigna código PED-YYYY-NNNN (solo una vez) y la pasa a
   En Producción. Para la venta de un distribuidor (Por aprobar) este paso es la aprobación
   de la fábrica. */
import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { furnitureInclude, getFinishProfile, nextOrderCode } from '@/lib/server/queries';
import { buildItemSnapshot } from '@/lib/server/quotation-snapshot';
import { conversionProblem } from '@/lib/quotation-status';
import { statusLogCreate } from '@/lib/server/status-log';
import { logSaleToCrm } from '@/lib/server/crm';
import { logDistributorOrderApproved } from '@/lib/server/distributors';

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  try {
    const { id } = await params;
    const q = await db.quotation.findUnique({ where: { id } });
    if (!q) return NextResponse.json({ error: 'Cotización no encontrada' }, { status: 404 });

    if (q.orderCode) {
      return NextResponse.json({ ...q, alreadyHadCode: true, message: 'Esta cotización ya tiene código de pedido' });
    }

    // Misma regla que usa la pantalla: borrador, enviada, aceptada o por aprobar; nunca una
    // solicitud, rechazada o cancelada sin cambiar su estado antes
    const problem = conversionProblem({ status: q.status, cutsEstimated: !!q.cutsEstimated });
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    let orderCode = await nextOrderCode();
    // garantiza unicidad ante carreras/conteo distinto
    while (await db.quotation.findUnique({ where: { orderCode } })) {
      const year = new Date().getFullYear();
      const n = Number(orderCode.split('-')[2]) + 1;
      orderCode = `PED-${year}-${String(n).padStart(4, '0')}`;
    }

    // Partidas de cocina sin copia del despiece (documentos anteriores a la copia): se copia ahora,
    // al volverse pedido, para que producción ya no dependa del catálogo
    const pendingSnapshot = await missingSnapshotUpdates(q);

    // Al convertirse el cliente ya aceptó: cocina y maquila comparten ciclo y el pedido nace En Producción
    const user = await getAuthUser(req);
    const [updated] = await db.$transaction([
      db.quotation.update({
        where: { id },
        data: { orderCode, status: 'PRODUCCION' },
        include: { items: { omit: { snapshotJson: true } }, maquilaLines: { include: { material: true } } },
      }),
      ...pendingSnapshot,
      statusLogCreate(id, q.status, 'PRODUCCION', user),
    ]);

    if (q.source === 'DISTRIBUIDOR') {
      // La venta de un distribuidor queda registrada en su historial del CRM
      const author = (await getAuthUser(req))?.name ?? 'La fábrica';
      await logDistributorOrderApproved(
        {
          folio: q.folio,
          clientId: q.clientId,
          clientName: q.clientName,
          title: q.title,
          orderCode,
          distributorTotal: q.distributorTotal,
          estimatedDeliveryAt: q.estimatedDeliveryAt,
        },
        author
      );
    } else if (q.clientId) {
      // Venta de la tienda: el cliente del CRM pasa a Ganado y el pedido queda en su historial
      const entrega = q.estimatedDeliveryAt
        ? q.estimatedDeliveryAt.toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })
        : 'sin fecha';
      const total = q.totalWithIva.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      await logSaleToCrm(q.clientId, {
        subject: `Pedido ${orderCode}`,
        content: `Se generó el pedido ${orderCode} (cotización ${q.folio}) por ${total} MXN con IVA. Entrega estimada: ${entrega}.`,
      });
    }
    return NextResponse.json(updated);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'No se pudo generar el pedido' }, { status: 500 });
  }
}

async function missingSnapshotUpdates(q: { id: string; kind: string; finish: string }) {
  if (q.kind !== 'MUEBLE') return [];
  const items = await db.quotationItem.findMany({ where: { quotationId: q.id, snapshotJson: null, furnitureId: { not: null } } });
  if (!items.length) return [];
  const profile = await getFinishProfile(q.finish);
  const furniture = await db.furniture.findMany({
    where: { id: { in: [...new Set(items.map((it) => it.furnitureId as string))] } },
    include: furnitureInclude,
  });
  const byId = new Map(furniture.map((f) => [f.id, f]));
  return items
    .filter((it) => byId.has(it.furnitureId as string))
    .map((it) =>
      db.quotationItem.update({
        where: { id: it.id },
        data: { snapshotJson: JSON.stringify(buildItemSnapshot(byId.get(it.furnitureId as string)!, q.finish, profile)) },
      })
    );
}
