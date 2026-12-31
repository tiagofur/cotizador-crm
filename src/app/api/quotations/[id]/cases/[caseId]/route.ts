/* Un caso de posventa: GET lo lee; PATCH aplica una acción (diagnóstico y responsabilidad, programar,
   evidencia, resolver o reabrir). Cada cambio deja un evento en el historial; nada se borra.
   La responsabilidad y la resolución las decide una persona. Ver docs/GARANTIAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { retryTransient, serialized } from '@/lib/server/serialize';
import { loadCase } from '@/lib/server/warranty';
import { parseDeliveryDate } from '@/lib/server/queries';
import {
  CORRECTIVE_RESOLUTIONS,
  RESOLUTION_LABELS,
  RESPONSIBILITY_LABELS,
  caseActionProblem,
  coverageFor,
  type Resolution,
  type Responsibility,
} from '@/lib/warranty';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string; caseId: string }> };

const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const short = (s: string | null) => (s ? (s.length > 80 ? `${s.slice(0, 80)}…` : s) : '—');

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, caseId } = await params;
  const found = await loadCase(caseId);
  if (!found || found.quotationId !== id) return NextResponse.json({ error: 'Caso no encontrado' }, { status: 404 });
  return NextResponse.json({ case: found });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, caseId } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const problem = caseActionProblem(body);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const user = await getAuthUser(req);
  const by = { byName: user?.name ?? null, userId: user?.id ?? null };

  try {
    // Revisar el estado y escribir va en fila por caso: dos resoluciones simultáneas no se pisan
    const result = await serialized(`case:${caseId}`, () =>
      retryTransient(() =>
        db.$transaction(async (tx) => {
          const c = await tx.warrantyCase.findFirst({
            where: { id: caseId, quotationId: id },
            include: { works: true, delivery: { select: { deliveredAt: true } }, policy: { select: { version: true, startEvent: true, termDays: true } } },
          });
          if (!c) return { error: 'Caso no encontrado', status: 404 } as const;

          switch (body.action) {
            case 'update': {
              if (c.status === 'RESUELTO') return { error: 'El caso está resuelto: reábrelo para corregirlo', status: 409 } as const;
              const data: Record<string, string | null> = {};
              const notes: string[] = [];
              if (body.diagnosis !== undefined) {
                const v = clean(body.diagnosis);
                if (v !== c.diagnosis) {
                  data.diagnosis = v;
                  notes.push(`Diagnóstico: ${short(c.diagnosis)} → ${short(v)}`);
                }
              }
              if (body.reportedMeasure !== undefined) {
                const v = clean(body.reportedMeasure);
                if (v !== c.reportedMeasure) {
                  data.reportedMeasure = v;
                  notes.push(`Medida reportada: ${short(c.reportedMeasure)} → ${short(v)}`);
                }
              }
              if (body.responsibility !== undefined) {
                const v = body.responsibility as Responsibility;
                const note = body.responsibilityNote !== undefined ? clean(body.responsibilityNote) : c.responsibilityNote;
                if (v !== c.responsibility || note !== c.responsibilityNote) {
                  data.responsibility = v;
                  data.responsibilityNote = note;
                  notes.push(`Responsabilidad: ${RESPONSIBILITY_LABELS[c.responsibility as Responsibility] ?? c.responsibility} → ${RESPONSIBILITY_LABELS[v]}${note ? ` («${short(note)}»)` : ''}`);
                }
              }
              if (notes.length === 0) return { id: c.id } as const;
              await tx.warrantyCase.update({ where: { id: c.id }, data });
              await tx.caseEvent.create({ data: { caseId: c.id, type: 'DIAGNOSTICO', note: notes.join(' · '), ...by } });
              return { id: c.id } as const;
            }
            case 'schedule': {
              if (c.status === 'RESUELTO') return { error: 'El caso está resuelto: reábrelo para programarlo', status: 409 } as const;
              const when = parseDeliveryDate(String(body.scheduledFor));
              if (!when) return { error: 'La fecha programada no es válida', status: 400 } as const;
              if (when.getTime() < c.occurredAt.getTime() - 12 * 60 * 60 * 1000) {
                return { error: 'La fecha programada no puede ser anterior al problema', status: 400 } as const;
              }
              const note = clean(body.note);
              await tx.warrantyCase.update({ where: { id: c.id }, data: { status: 'PROGRAMADO', scheduledFor: when, scheduleNote: note } });
              await tx.caseEvent.create({
                data: {
                  caseId: c.id,
                  type: 'PROGRAMACION',
                  fromStatus: c.status,
                  toStatus: 'PROGRAMADO',
                  note: `Programado para el ${when.toISOString().slice(0, 10)}${note ? ` · ${note}` : ''}`,
                  ...by,
                },
              });
              return { id: c.id } as const;
            }
            case 'evidence': {
              // La evidencia se agrega en cualquier estado; no se edita ni se borra
              const ref = clean(body.reference);
              const description = clean(body.description);
              await tx.caseEvidence.create({ data: { caseId: c.id, kind: body.kind as string, reference: ref, description, byName: by.byName } });
              await tx.caseEvent.create({ data: { caseId: c.id, type: 'EVIDENCIA', note: `${body.kind}: ${short(ref ?? description)}`, ...by } });
              return { id: c.id } as const;
            }
            case 'resolve': {
              if (c.status === 'RESUELTO') return { error: 'El caso ya está resuelto', status: 409 } as const;
              const resolution = body.resolution as Resolution;
              const qty = typeof body.qty === 'number' ? body.qty : c.qty;
              if (qty > c.qty) return { error: `El trabajo no puede pasar de las ${c.qty} piezas del caso`, status: 400 } as const;
              const note = (body.note as string).trim();
              const parts = [`${RESOLUTION_LABELS[resolution]}: ${short(note)}`];
              if (CORRECTIVE_RESOLUTIONS.includes(resolution)) {
                const cost = typeof body.internalCost === 'number' ? Math.round(body.internalCost * 100) / 100 : null;
                await tx.correctiveWork.create({
                  data: { caseId: c.id, kind: resolution, qty, internalCost: cost, note, createdByName: by.byName },
                });
                parts.push(`trabajo correctivo de ${qty} pieza(s) con costo interno${cost === null ? ' sin definir' : ` de $${cost.toFixed(2)}`}; no es una venta`);
                const cov = coverageFor(c.policy, c.delivery.deliveredAt);
                if (cov.status === 'PENDIENTE' || cov.status === 'SIN_PLAZO') parts.push('cobertura sin definir: decisión manual');
              } else if (resolution === 'COBRABLE') {
                parts.push('no se creó venta ni cobro: un trabajo cobrable requiere una oferta explícita aparte');
              }
              await tx.warrantyCase.update({
                where: { id: c.id },
                data: { status: 'RESUELTO', resolution, resolutionNote: note, resolvedAt: new Date() },
              });
              await tx.caseEvent.create({
                data: { caseId: c.id, type: 'RESOLUCION', fromStatus: c.status, toStatus: 'RESUELTO', note: parts.join(' · '), ...by },
              });
              return { id: c.id } as const;
            }
            case 'reopen': {
              if (c.status !== 'RESUELTO') return { error: 'El caso no está resuelto', status: 409 } as const;
              const reason = (body.reason as string).trim();
              // El trabajo correctivo anterior se anula (queda el registro) para no contarlo dos veces
              const voided = await tx.correctiveWork.updateMany({
                where: { caseId: c.id, voidedAt: null },
                data: { voidedAt: new Date(), voidReason: reason },
              });
              await tx.warrantyCase.update({
                where: { id: c.id },
                data: { status: 'ABIERTO', resolution: null, resolutionNote: null, resolvedAt: null, scheduledFor: null, scheduleNote: null },
              });
              await tx.caseEvent.create({
                data: {
                  caseId: c.id,
                  type: 'REAPERTURA',
                  fromStatus: 'RESUELTO',
                  toStatus: 'ABIERTO',
                  note: `${reason} · antes: ${c.resolution ? RESOLUTION_LABELS[c.resolution as Resolution] : '—'}${voided.count > 0 ? ` · ${voided.count} trabajo(s) correctivo(s) anulado(s)` : ''}`,
                  ...by,
                },
              });
              return { id: c.id } as const;
            }
          }
          return { error: 'Acción no reconocida', status: 400 } as const;
        })
      )
    );
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    const loaded = await loadCase(result.id);
    const q = await db.quotation.findUnique({ where: { id }, select: { folio: true, orderCode: true } });
    const rawAction = String(body.action ?? '');
    await recordAudit({
      user,
      action: rawAction === 'resolve' ? 'WARRANTY_CASE_RESOLVED' : 'WARRANTY_CASE_UPDATED',
      entity: 'WarrantyCase',
      entityId: caseId,
      summary: `Caso de garantía ${rawAction === 'resolve' ? 'resuelto' : 'actualizado'} en ${q?.orderCode ?? q?.folio ?? id} (${rawAction || 'cambio'})`,
    });
    return NextResponse.json({ case: loaded });
  } catch (e) {
    console.error('PATCH /api/quotations/[id]/cases/[caseId] error:', e);
    return NextResponse.json({ error: 'No se pudo actualizar el caso' }, { status: 500 });
  }
}
