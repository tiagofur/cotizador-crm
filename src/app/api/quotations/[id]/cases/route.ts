/* Casos de posventa de un pedido: GET los lista; POST abre uno a partir de una entrega real.
   Un caso copia lo acordado al abrir: cambiar el catálogo o el pedido después no lo altera.
   Ver docs/GARANTIAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { isUniqueViolation } from '@/lib/server/payments';
import { retryTransient, serialized } from '@/lib/server/serialize';
import { currentPolicy, listCasesFor, loadCase, warrantyKindOf } from '@/lib/server/warranty';
import { parseDeliveryDate } from '@/lib/server/queries';
import { caseOpenProblem } from '@/lib/warranty';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const q = await db.quotation.findUnique({ where: { id }, select: { id: true } });
  if (!q) return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
  return NextResponse.json({ cases: await listCasesFor(id) });
}

export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const problem = caseOpenProblem(body);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const occurredAt = typeof body.occurredAt === 'string' && body.occurredAt ? parseDeliveryDate(body.occurredAt) : new Date();
  if (!occurredAt) return NextResponse.json({ error: 'La fecha del problema no es válida' }, { status: 400 });
  if (occurredAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: 'La fecha del problema no puede ser futura' }, { status: 400 });
  }
  const key = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim() ? body.idempotencyKey.trim().slice(0, 80) : null;

  // Un reintento con la misma clave devuelve el caso ya abierto, sin duplicarlo
  const replayOf = async () => {
    if (!key) return null;
    const prior = await db.warrantyCase.findUnique({ where: { idempotencyKey: key }, select: { id: true, quotationId: true } });
    if (!prior) return null;
    if (prior.quotationId !== id) return NextResponse.json({ error: 'Esa clave de reintento ya se usó en otro pedido' }, { status: 409 });
    return NextResponse.json({ case: await loadCase(prior.id), replay: true }, { status: 200 });
  };
  const replay = await replayOf();
  if (replay) return replay;

  const user = await getAuthUser(req);
  const deliveryId = (body.deliveryId as string).trim();
  const lineKey = (body.lineKey as string).trim();
  const qty = body.qty as number;
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  try {
    const result = await serialized(`cases:${id}`, () =>
      retryTransient(() =>
        db.$transaction(async (tx) => {
          const q = await tx.quotation.findUnique({ where: { id }, select: { orderCode: true, rev: true, kind: true } });
          if (!q) return { error: 'Pedido no encontrado', status: 404 } as const;
          if (!q.orderCode) return { error: 'Solo un pedido tiene posventa', status: 400 } as const;

          const delivery = await tx.delivery.findFirst({
            where: { id: deliveryId, quotationId: id },
            include: { lines: true, adjustment: { select: { id: true } } },
          });
          if (!delivery) return { error: 'Entrega no encontrada en este pedido', status: 404 } as const;
          if (delivery.kind === 'AJUSTE') return { error: 'Un caso parte de una entrega, no de un ajuste: elige la entrega de origen', status: 400 } as const;
          if (delivery.adjustment) {
            return {
              error: 'Esa entrega fue ajustada (anulada): si algo falta o está pendiente, se resuelve en Entregas, no como posventa',
              status: 400,
            } as const;
          }
          const line = delivery.lines.find((l) => l.lineKey === lineKey);
          if (!line) {
            return {
              error: 'Esa pieza no se entregó en esa entrega. Si aún falta por entregar, es un faltante previo a la entrega: se registra en Entregas, no como posventa',
              status: 400,
            } as const;
          }
          if (qty > line.qty) {
            return { error: `«${line.label}»: solo se entregaron ${line.qty} en esa entrega (se intentó reportar ${qty})`, status: 400 } as const;
          }
          if (occurredAt.getTime() < delivery.deliveredAt.getTime() - 12 * 60 * 60 * 1000) {
            return { error: 'El problema no puede ser anterior a la fecha de la entrega', status: 400 } as const;
          }

          const last = await tx.warrantyCase.findFirst({ where: { quotationId: id }, orderBy: { number: 'desc' }, select: { number: true } });
          const policy = await currentPolicy(warrantyKindOf(q.kind), tx);
          const created = await tx.warrantyCase.create({
            data: {
              quotationId: id,
              number: (last?.number ?? 0) + 1,
              deliveryId: delivery.id,
              orderRev: delivery.orderRev,
              lineKey,
              lineLabel: line.label,
              qty,
              problem: (body.problem as string).trim(),
              reportedMeasure: clean(body.reportedMeasure),
              occurredAt,
              policyId: policy?.id ?? null,
              idempotencyKey: key,
              createdById: user?.id ?? null,
              createdByName: user?.name ?? null,
              events: {
                create: {
                  type: 'APERTURA',
                  toStatus: 'ABIERTO',
                  note: `${qty} × ${line.label} · rev. ${delivery.orderRev}`,
                  byName: user?.name ?? null,
                  userId: user?.id ?? null,
                },
              },
            },
            select: { id: true },
          });
          return { id: created.id } as const;
        })
      )
    );
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    const loaded = await loadCase(result.id);
    const q = await db.quotation.findUnique({ where: { id }, select: { folio: true, orderCode: true } });
    await recordAudit({
      user,
      action: 'WARRANTY_CASE_OPENED',
      entity: 'WarrantyCase',
      entityId: result.id,
      summary: `Caso de garantía abierto en ${q?.orderCode ?? q?.folio ?? id}`,
    });
    return NextResponse.json({ case: loaded }, { status: 201 });
  } catch (e) {
    if (isUniqueViolation(e)) {
      const again = await replayOf();
      if (again) return again;
    }
    console.error('POST /api/quotations/[id]/cases error:', e);
    return NextResponse.json({ error: 'No se pudo abrir el caso' }, { status: 500 });
  }
}
