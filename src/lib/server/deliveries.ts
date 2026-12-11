import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { deliveryProgress, type OrderedLine } from '@/lib/deliveries';

type Client = Prisma.TransactionClient | typeof db;

/** Líneas del pedido que se pueden entregar, con una clave estable entre revisiones:
 *  - Muebles: una línea por mueble (suma sus cantidades).
 *  - Maquila con despiece: una por pieza (nombre, medidas y material).
 *  - Maquila solo por tableros: una por material.
 *  La clave no usa el id de la partida porque la revisión del pedido la vuelve a crear. */
export async function orderedLines(quotationId: string, client: Client = db): Promise<OrderedLine[]> {
  const q = await client.quotation.findUnique({
    where: { id: quotationId },
    select: {
      kind: true,
      items: { orderBy: { id: 'asc' }, select: { furnitureId: true, code: true, name: true, qty: true } },
      maquilaPieces: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { name: true, qty: true, length: true, width: true, materialId: true, material: { select: { name: true } } },
      },
      maquilaLines: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { materialId: true, sheetsQty: true, material: { select: { name: true } } },
      },
    },
  });
  if (!q) return [];
  const out = new Map<string, OrderedLine>();
  const add = (key: string, label: string, qty: number) => {
    const cur = out.get(key);
    if (cur) cur.ordered += qty;
    else out.set(key, { key, label, ordered: qty });
  };
  if (q.kind === 'MAQUILA') {
    if (q.maquilaPieces.length > 0) {
      for (const p of q.maquilaPieces) {
        add(
          `P:${p.name}|${p.length}x${p.width}|${p.materialId ?? ''}`,
          `${p.name} · ${p.length}×${p.width} mm${p.material ? ` · ${p.material.name}` : ''}`,
          p.qty
        );
      }
    } else {
      for (const l of q.maquilaLines) if (l.sheetsQty > 0) add(`B:${l.materialId}`, `Tablero ${l.material.name}`, l.sheetsQty);
    }
  } else {
    for (const it of q.items) add(`M:${it.furnitureId ?? it.code}`, `${it.code} · ${it.name}`, it.qty);
  }
  return [...out.values()].filter((l) => l.ordered > 0);
}

/** Entregas del pedido, más recientes primero, con sus líneas y la marca de cuáles ya fueron ajustadas */
export async function listDeliveries(quotationId: string, client: Client = db) {
  const rows = await client.delivery.findMany({
    where: { quotationId },
    include: { lines: { orderBy: { label: 'asc' } } },
    orderBy: [{ deliveredAt: 'desc' }, { createdAt: 'desc' }],
  });
  const adjusted = new Set(rows.filter((d) => d.kind === 'AJUSTE' && d.adjustsId).map((d) => d.adjustsId as string));
  return rows.map((d) => ({ ...d, adjusted: d.kind === 'ENTREGA' && adjusted.has(d.id) }));
}

/** Pendientes por línea y estado de entrega del pedido, con las cantidades reales de hoy */
export async function progressFor(quotationId: string, client: Client = db) {
  const [ordered, movements] = await Promise.all([
    orderedLines(quotationId, client),
    client.delivery.findMany({ where: { quotationId }, select: { kind: true, lines: { select: { lineKey: true, label: true, qty: true } } } }),
  ]);
  return deliveryProgress(ordered, movements);
}
