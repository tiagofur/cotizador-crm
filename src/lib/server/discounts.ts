import { db } from '@/lib/db';
import type { DiscountApprovalStatus } from '@/lib/discount-rules';
import { recordAudit } from '@/lib/server/audit';
import { quotationInclude } from '@/lib/server/queries';

export async function getMaxTiendaDiscountPercent(): Promise<number> {
  const settings = await db.settings.findUnique({
    where: { id: 'default' },
    select: { maxTiendaDiscountPercent: true },
  });
  return settings?.maxTiendaDiscountPercent ?? 0.1;
}

export async function applyDiscountApprovalDecision(input: {
  quotationId: string;
  decision: 'APPROVE' | 'REJECT';
  note?: string | null;
  admin: { id: string; name: string; role: string };
}) {
  const q = await db.quotation.findUnique({
    where: { id: input.quotationId },
    select: {
      id: true,
      folio: true,
      source: true,
      discountPercent: true,
      discountApproval: true,
    },
  });
  if (!q) {
    return { error: 'Cotización no encontrada', status: 404 as const };
  }
  if (q.source === 'DISTRIBUIDOR') {
    return {
      error: 'Los proyectos de distribuidor usan el flujo de aprobación de distribuidor',
      status: 400 as const,
    };
  }
  if (!q.discountApproval) {
    return {
      error: 'Esta cotización no tiene una solicitud de descuento pendiente',
      status: 400 as const,
    };
  }

  const nextStatus: DiscountApprovalStatus = input.decision === 'APPROVE' ? 'APROBADO' : 'RECHAZADO';
  const cleanNote = input.note?.trim().slice(0, 300) || null;
  const quotation = await db.quotation.update({
    where: { id: input.quotationId },
    data: {
      discountApproval: nextStatus,
      discountApprovalBy: input.admin.name,
      discountApprovalAt: new Date(),
      discountApprovalNote: cleanNote,
    },
    include: quotationInclude,
  });

  const pct = Math.round(q.discountPercent * 1000) / 10;
  await recordAudit({
    user: input.admin,
    action: input.decision === 'APPROVE' ? 'DISCOUNT_APPROVED' : 'DISCOUNT_REJECTED',
    entity: 'Quotation',
    entityId: input.quotationId,
    summary: `Descuento de ${pct}% en ${q.folio} ${input.decision === 'APPROVE' ? 'aprobado' : 'rechazado'}${cleanNote ? `: ${cleanNote}` : ''}`,
  });

  return { quotation };
}
