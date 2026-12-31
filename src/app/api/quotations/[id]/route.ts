import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import type { QuotationStatus } from '@/lib/types';
import { reasonProblem, statusChangeProblem } from '@/lib/quotation-status';
import { updateQuotationFromInput, quotationInclude, parseDeliveryDate, logQuotationInteraction, type QuotationCreateInput } from '@/lib/server/queries';
import { existingRefs, quotationInputProblem } from '@/lib/server/quotation-input';
import { persistAppliedCutPlan } from '@/lib/server/cut-plans';
import { syncLastContact } from '@/lib/server/crm';
import { statusLogCreate } from '@/lib/server/status-log';
import { getAuthUser } from '@/lib/server/auth';
import { recordAudit } from '@/lib/server/audit';
import { isQuoteExpired, sentStamp } from '@/lib/quote-expiry';
import { discountBlockMessage, isDiscountApprovalBlocked } from '@/lib/discount-rules';
import { formatBusinessDate } from '@/lib/business-time';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const quotation = await db.quotation.findUnique({
    where: { id },
    include: {
      ...quotationInclude,
      revisions: { orderBy: { rev: 'desc' as const } },
      statusLogs: { orderBy: { createdAt: 'desc' as const } },
    },
  });
  if (!quotation) return NextResponse.json({ error: 'Cotización no encontrada' }, { status: 404 });
  return NextResponse.json(quotation);
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  try {
    const body = await req.json();
    const data: Record<string, unknown> = {};
    if (body.clientId !== undefined) data.clientId = body.clientId || null;
    if (body.clientName !== undefined) data.clientName = String(body.clientName).trim();
    if (body.clientPhone !== undefined) data.clientPhone = body.clientPhone;
    if (body.clientEmail !== undefined) data.clientEmail = body.clientEmail;
    if (body.notes !== undefined) data.notes = body.notes;
    // Fecha estimada de entrega manual ('yyyy-MM-dd' o ISO; null para limpiar)
    if (body.estimatedDeliveryAt !== undefined) {
      const v = body.estimatedDeliveryAt;
      if (v === null || v === '') {
        data.estimatedDeliveryAt = null;
      } else {
        const parsed = typeof v === 'string' ? parseDeliveryDate(v) : null;
        if (!parsed) return NextResponse.json({ error: 'La fecha de entrega no es válida' }, { status: 400 });
        data.estimatedDeliveryAt = parsed;
      }
    }

    const hasProductionOrInstallField =
      body.productionStartedAt !== undefined ||
      body.productionFinishedAt !== undefined ||
      body.includesInstallation !== undefined ||
      body.installationScheduledAt !== undefined ||
      body.installationCompletedAt !== undefined ||
      body.installerName !== undefined ||
      body.installationNotes !== undefined;

    const isRenewing = body.renew === true;
    const current =
      body.status !== undefined || hasProductionOrInstallField || isRenewing
        ? await db.quotation.findUnique({
            where: { id },
            select: {
              folio: true,
              kind: true,
              orderCode: true,
              cutsEstimated: true,
              source: true,
              status: true,
              sentAt: true,
              validUntil: true,
              discountApproval: true,
              productionStartedAt: true,
              productionFinishedAt: true,
              includesInstallation: true,
            },
          })
        : null;

    if ((body.status !== undefined || hasProductionOrInstallField || isRenewing) && !current) {
      return NextResponse.json({ error: 'Cotización no encontrada' }, { status: 404 });
    }

    // Fechas manuales de producción
    for (const [key, label] of [
      ['productionStartedAt', 'de entrada a producción'],
      ['productionFinishedAt', 'de término en taller'],
    ] as const) {
      if (body[key] !== undefined) {
        const v = body[key];
        if (v === null || v === '') {
          data[key] = null;
        } else {
          const parsed = typeof v === 'string' ? parseDeliveryDate(v) : null;
          if (!parsed) return NextResponse.json({ error: `La fecha ${label} no es válida` }, { status: 400 });
          data[key] = parsed;
        }
      }
    }

    // Instalación de fábrica: nunca aplica a DISTRIBUIDOR ni a MAQUILA
    const wantsInstallWrite =
      body.includesInstallation === true ||
      (body.installationScheduledAt !== undefined && body.installationScheduledAt !== null && body.installationScheduledAt !== '') ||
      (body.installationCompletedAt !== undefined && body.installationCompletedAt !== null && body.installationCompletedAt !== '') ||
      (body.installerName !== undefined && body.installerName !== null && String(body.installerName).trim() !== '') ||
      (body.installationNotes !== undefined && body.installationNotes !== null && String(body.installationNotes).trim() !== '');

    if (wantsInstallWrite && current && (current.source === 'DISTRIBUIDOR' || current.kind === 'MAQUILA')) {
      return NextResponse.json(
        { error: 'La instalación de fábrica no aplica a ventas de distribuidor ni a maquila' },
        { status: 400 }
      );
    }

    if (body.includesInstallation !== undefined) {
      const enabled = Boolean(body.includesInstallation);
      data.includesInstallation = enabled;
      if (!enabled) {
        data.installationScheduledAt = null;
        data.installationCompletedAt = null;
        data.installerName = null;
        data.installationNotes = null;
      }
    }
    for (const [key, label] of [
      ['installationScheduledAt', 'de instalación agendada'],
      ['installationCompletedAt', 'de instalación realizada'],
    ] as const) {
      if (body[key] !== undefined) {
        const v = body[key];
        if (v === null || v === '') {
          data[key] = null;
        } else {
          const parsed = typeof v === 'string' ? parseDeliveryDate(v) : null;
          if (!parsed) return NextResponse.json({ error: `La fecha ${label} no es válida` }, { status: 400 });
          data[key] = parsed;
          data.includesInstallation = true;
        }
      }
    }
    if (body.installerName !== undefined) {
      const v = typeof body.installerName === 'string' ? body.installerName.trim().slice(0, 120) : '';
      data.installerName = v || null;
    }
    if (body.installationNotes !== undefined) {
      const v = typeof body.installationNotes === 'string' ? body.installationNotes.trim().slice(0, 500) : '';
      data.installationNotes = v || null;
    }

    // Los estados válidos dependen del documento (pedido o cotización, y su origen): misma regla
    // que usa la pantalla para armar su lista
    let fromStatus: string | null = null;
    let statusReason: string | null = null;
    let renewedValidUntil: Date | null = null;
    if (isRenewing && current) {
      if (current.orderCode) {
        return NextResponse.json(
          { error: 'Un pedido ya no requiere renovación de vigencia' },
          { status: 400 }
        );
      }
      if (current.status === 'CANCELADA' || current.status === 'RECHAZADA') {
        return NextResponse.json(
          { error: 'No se puede renovar una cotización cancelada o rechazada' },
          { status: 400 }
        );
      }
      const settings = await db.settings.findUnique({
        where: { id: 'default' },
        select: { quoteValidDays: true },
      });
      const stamp = sentStamp(settings?.quoteValidDays ?? 15);
      data.sentAt = stamp.sentAt;
      data.validUntil = stamp.validUntil;
      renewedValidUntil = stamp.validUntil;
      if (current.status === 'BORRADOR' && !current.cutsEstimated && body.status === undefined) {
        data.status = 'ENVIADA';
        fromStatus = current.status;
        statusReason = 'Renovación de vigencia';
      }
    }

    if (body.status !== undefined && current) {
      const problem = statusChangeProblem(
        {
          orderCode: current.orderCode,
          source: current.source,
          status: current.status,
          cutsEstimated: !!current.cutsEstimated,
        },
        body.status as QuotationStatus
      );
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
      if (
        (body.status === 'ENVIADA' || body.status === 'ACEPTADA') &&
        !current.orderCode &&
        isDiscountApprovalBlocked(current)
      ) {
        return NextResponse.json(
          { error: discountBlockMessage(current), code: 'DISCOUNT_APPROVAL_REQUIRED' },
          { status: 409 }
        );
      }
      if (
        body.status === 'ACEPTADA' &&
        !current.orderCode &&
        !isRenewing &&
        isQuoteExpired({
          orderCode: current.orderCode,
          status: current.status,
          validUntil: current.validUntil,
        })
      ) {
        return NextResponse.json(
          {
            error: 'Esta cotización está vencida: renuévala o reemítela antes de aceptarla',
            code: 'QUOTE_EXPIRED',
          },
          { status: 409 }
        );
      }
      const reasonText = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
      const missing = reasonProblem(current.status, body.status, reasonText);
      if (missing) return NextResponse.json({ error: missing }, { status: 400 });
      data.status = body.status;
      fromStatus = current.status;
      statusReason = reasonText || null;

      if (body.status === 'ENVIADA' && !current.orderCode && !isRenewing) {
        const settings = await db.settings.findUnique({
          where: { id: 'default' },
          select: { quoteValidDays: true },
        });
        const stamp = sentStamp(settings?.quoteValidDays ?? 15);
        data.sentAt = stamp.sentAt;
        data.validUntil = stamp.validUntil;
      }

      // Fechas automáticas de producción según transición de estado
      if (body.status === 'PRODUCCION') {
        if (!current.productionStartedAt && body.productionStartedAt === undefined) {
          data.productionStartedAt = new Date();
        }
        if ((current.status === 'TERMINADO' || current.status === 'ENTREGADA') && body.productionFinishedAt === undefined) {
          data.productionFinishedAt = null;
        }
      } else if (body.status === 'TERMINADO' && body.productionFinishedAt === undefined) {
        data.productionFinishedAt = new Date();
      }
    }
    // Un cambio de estado queda en la bitácora, en la misma transacción que el cambio
    const statusChanged = fromStatus !== null && fromStatus !== data.status;
    const user = statusChanged || isRenewing ? await getAuthUser(req) : null;
    const [quotation] = await db.$transaction([
      db.quotation.update({ where: { id }, data, include: quotationInclude }),
      ...(statusChanged ? [statusLogCreate(id, fromStatus, String(data.status), user, statusReason)] : []),
    ]);
    // Enviar la cotización al cliente queda en el historial del CRM y lo mueve a COTIZADO
    if (statusChanged && data.status === 'ENVIADA') {
      await logQuotationInteraction(quotation, quotation.items.length);
    }
    if (statusChanged) {
      await recordAudit({
        user,
        action: 'QUOTATION_STATUS_CHANGED',
        entity: 'Quotation',
        entityId: id,
        summary: `Estado de ${quotation.orderCode ?? quotation.folio} cambiado de ${fromStatus} a ${String(data.status)}`,
      });
    }
    if (renewedValidUntil) {
      await recordAudit({
        user,
        action: 'QUOTATION_RENEWED',
        entity: 'Quotation',
        entityId: id,
        summary: `Vigencia de ${quotation.folio} renovada hasta ${formatBusinessDate(renewedValidUntil)}`,
      });
    }
    return NextResponse.json(quotation);
  } catch {
    return NextResponse.json({ error: 'Error al actualizar cotización' }, { status: 400 });
  }
}

/** PUT: actualiza una cotización (pedidos generan revisión automática) */
export async function PUT(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  try {
    const { id } = await params;
    const input = (await req.json()) as QuotationCreateInput;
    const refs = await existingRefs(id);
    if (!refs) return NextResponse.json({ error: 'Cotización no encontrada' }, { status: 404 });
    const problem = await quotationInputProblem(input, refs);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    // Editar nunca cambia en silencio lo ya cotizado: se conservan los precios guardados salvo que
    // la pantalla pida expresamente recotizar con el catálogo de hoy
    const pricing = input.pricing === 'current' ? 'current' : 'keep';
    const actor = await getAuthUser(req);
    const quotation = await updateQuotationFromInput(id, { ...input, pricing }, actor);
    if (refs.kind === 'MAQUILA' && input.maquilaPieces?.length && input.cutPlanConfig) {
      await persistAppliedCutPlan(id, input.cutPlanConfig);
    }
    return NextResponse.json(quotation);
  } catch (e) {
    console.error('PUT /api/quotations/[id] error:', e);
    const message = e instanceof Error ? e.message : 'Error al actualizar la cotización';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    const user = await getAuthUser(req);
    const existing = await db.quotation.findUnique({
      where: { id },
      select: { folio: true, orderCode: true, clientId: true },
    });
    if (!existing) return NextResponse.json({ error: 'Cotización no encontrada' }, { status: 404 });
    // Un pedido con cobros no se borra: se cancela (los cobros se corrigen con reversas)
    if (await db.payment.count({ where: { quotationId: id } })) {
      return NextResponse.json({ error: 'Este pedido tiene cobros registrados: cancélalo en lugar de borrarlo' }, { status: 409 });
    }
    // Igual con las entregas: lo que ya se entregó no se borra con el pedido
    if (await db.delivery.count({ where: { quotationId: id } })) {
      return NextResponse.json({ error: 'Este pedido tiene entregas registradas: cancélalo en lugar de borrarlo' }, { status: 409 });
    }
    await db.$transaction(async (tx) => {
      await tx.quotation.delete({ where: { id } });
      // La nota que el documento dejó en el historial de su cliente del CRM se va con él:
      // si se quedara, diría que se envió una cotización que ya no existe
      if (existing.clientId) {
        await tx.interaction.deleteMany({
          where: {
            clientId: existing.clientId,
            type: 'COTIZACION',
            subject: {
              in: [
                `Cotización ${existing.folio}`,
                `Borrador ${existing.folio}`,
                `Solicitud ${existing.folio} (portal)`,
                ...(existing.orderCode
                  ? [`Pedido ${existing.orderCode}`, `Pedido aprobado: ${existing.orderCode}`]
                  : []),
              ],
            },
          },
        });
      }
    });
    // Sin esa nota, el "último contacto" del cliente puede corresponder a otra interacción
    if (existing.clientId) await syncLastContact(existing.clientId);
    await recordAudit({
      user,
      action: 'QUOTATION_DELETED',
      entity: 'Quotation',
      entityId: id,
      summary: `Documento ${existing.orderCode ?? existing.folio} eliminado`,
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Error al eliminar cotización' }, { status: 400 });
  }
}
