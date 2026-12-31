/* Entregas de un pedido: GET lista y pendientes; POST registra una entrega (total o parcial).
   Ver docs/ENTREGAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { deliveryInputProblem } from '@/lib/deliveries';
import { isUniqueViolation } from '@/lib/server/payments';
import { retryTransient, serialized } from '@/lib/server/serialize';
import { listDeliveries, orderedLines, progressFor } from '@/lib/server/deliveries';
import { parseDeliveryDate } from '@/lib/server/queries';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const q = await db.quotation.findUnique({ where: { id }, select: { id: true } });
  if (!q) return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
  return NextResponse.json({ deliveries: await listDeliveries(id), progress: await progressFor(id) });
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
  const problem = deliveryInputProblem({
    lines: body.lines,
    receiverName: body.receiverName,
    mode: body.mode,
    address: body.address,
    installation: body.installation,
    notes: body.notes,
  });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  // Fecha: un día calendario ('aaaa-mm-dd', a mediodía UTC); sin fecha, hoy. No puede ser futura.
  const deliveredAt = typeof body.deliveredAt === 'string' ? parseDeliveryDate(body.deliveredAt) : new Date();
  if (!deliveredAt) return NextResponse.json({ error: 'La fecha de entrega no es válida' }, { status: 400 });
  if (deliveredAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: 'La fecha de entrega no puede ser futura' }, { status: 400 });
  }
  const key = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim() ? body.idempotencyKey.trim().slice(0, 80) : null;
  const wanted = body.lines as { key: string; qty: number }[];

  // Un reintento con la misma clave devuelve la entrega ya registrada, sin duplicarla
  const replayOf = async () => {
    if (!key) return null;
    const prior = await db.delivery.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
    if (!prior) return null;
    if (prior.quotationId !== id) {
      return NextResponse.json({ error: 'Esa clave de reintento ya se usó en otro pedido' }, { status: 409 });
    }
    return NextResponse.json({ delivery: prior, progress: await progressFor(id), replay: true }, { status: 200 });
  };
  const replay = await replayOf();
  if (replay) return replay;

  const user = await getAuthUser(req);
  try {
    // Revisar lo pendiente y escribir va en fila por pedido: dos entregas simultáneas no se pisan
    const result = await serialized(`delivery:${id}`, () => retryTransient(() => db.$transaction(async (tx) => {
      const q = await tx.quotation.findUnique({ where: { id }, select: { folio: true, orderCode: true, status: true, kind: true, rev: true } });
      if (!q) return { error: 'Pedido no encontrado', status: 404 } as const;
      if (!q.orderCode) return { error: 'Solo un pedido recibe entregas', status: 400 } as const;
      if (q.status === 'CANCELADA') return { error: 'Un pedido cancelado ya no recibe entregas', status: 400 } as const;
      if (body.installation === true && q.kind === 'MAQUILA') {
        return { error: 'Un pedido de maquila no lleva instalación', status: 400 } as const;
      }
      // Pendientes con las cantidades reales de este momento, dentro de la misma transacción
      const progress = await progressFor(id, tx);
      const byKey = new Map(progress.lines.map((l) => [l.key, l]));
      for (const w of wanted) {
        const line = byKey.get(w.key);
        if (!line) return { error: 'Una de las líneas ya no forma parte del pedido: vuelve a abrir el pedido', status: 400 } as const;
        if (w.qty > line.pending) {
          return {
            error: `«${line.label}»: solo faltan ${line.pending} por entregar (se intentó entregar ${w.qty})`,
            status: 400,
          } as const;
        }
      }
      const labels = new Map((await orderedLines(id, tx)).map((l) => [l.key, l.label]));
      const delivery = await tx.delivery.create({
        data: {
          quotationId: id,
          kind: 'ENTREGA',
          deliveredAt,
          orderRev: q.rev,
          receiverName: (body.receiverName as string).trim(),
          mode: body.mode as string,
          address: typeof body.address === 'string' && body.address.trim() ? body.address.trim() : null,
          installation: body.installation === true,
          notes: typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null,
          idempotencyKey: key,
          createdById: user?.id ?? null,
          createdByName: user?.name ?? null,
          lines: { create: wanted.map((w) => ({ lineKey: w.key, label: labels.get(w.key) ?? w.key, qty: w.qty })) },
        },
        include: { lines: true },
      });
      return { delivery, label: q.orderCode ?? q.folio } as const;
    })));
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    await recordAudit({
      user,
      action: 'DELIVERY_CREATED',
      entity: 'Delivery',
      entityId: result.delivery.id,
      summary: `Entrega registrada en ${result.label} (recibe: ${result.delivery.receiverName})`,
    });
    return NextResponse.json({ delivery: result.delivery, progress: await progressFor(id) }, { status: 201 });
  } catch (e) {
    // Dos altas con la misma clave a la vez: la clave única deja pasar solo una y la otra devuelve la ya registrada
    if (isUniqueViolation(e)) return (await replayOf()) ?? NextResponse.json({ error: 'No se pudo registrar la entrega' }, { status: 409 });
    console.error('POST /api/quotations/[id]/deliveries error:', e);
    return NextResponse.json({ error: 'No se pudo registrar la entrega' }, { status: 500 });
  }
}
