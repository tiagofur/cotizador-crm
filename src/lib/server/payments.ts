import { db } from '@/lib/db';
import { dueSchedule, summarizePayments, todayDay } from '@/lib/payments';

/** Cobros de un pedido, más recientes primero, con la marca de cuáles ya fueron revertidos */
export async function listPayments(quotationId: string) {
  const rows = await db.payment.findMany({
    where: { quotationId },
    orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
  });
  const reversed = new Set(rows.filter((p) => p.kind === 'REVERSA' && p.reversesId).map((p) => p.reversesId as string));
  return rows.map((p) => ({ ...p, reversed: p.kind === 'COBRO' && reversed.has(p.id) }));
}

/** Saldo del pedido con su total vigente */
export async function paymentSummary(quotationId: string, total: number) {
  const rows = await db.payment.findMany({ where: { quotationId }, select: { kind: true, amount: true } });
  return summarizePayments(total, rows);
}

/** Error de clave única de Prisma (reintento o carrera) */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

/** Vencimientos de un pedido con su estado, calculado con lo cobrado hasta hoy */
export async function dueScheduleFor(quotationId: string, today = todayDay()) {
  const [dues, payments] = await Promise.all([
    db.paymentDue.findMany({ where: { quotationId }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] }),
    db.payment.findMany({ where: { quotationId }, select: { kind: true, amount: true } }),
  ]);
  const collected = summarizePayments(0, payments).collected;
  const byId = new Map(dues.map((d) => [d.id, d]));
  return dueSchedule(dues, collected, today).map((e) => ({
    ...e,
    note: byId.get(e.id)?.note ?? null,
    createdByName: byId.get(e.id)?.createdByName ?? null,
  }));
}
