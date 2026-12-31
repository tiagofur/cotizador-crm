import { businessInstant, businessParts, isDateOnlyInstant } from '@/lib/business-time';
import { billableTotal, summarizePayments } from '@/lib/payments';

/** Orders due in fewer than this many Mexico calendar days are marked POR_VENCER. */
export const ORDER_DUE_SOON_DAYS = 3;

export type OrderDelayState = 'ATRASADO' | 'POR_VENCER' | 'EN_TIEMPO';

export interface OrderDelayPayment {
  id?: string;
  kind: string;
  amount: number;
  paidAt: string | Date;
  reversesId?: string | null;
  reversed?: boolean;
}

export interface OrderDelayCandidate {
  id: string;
  folio: string;
  orderCode: string | null;
  kind: string;
  status: string;
  clientName: string;
  applyDistributor?: boolean;
  source?: string;
  totalWithIva: number;
  distributorTotal: number;
  estimatedDeliveryAt?: string | Date | null;
  productionStartedAt?: string | Date | null;
  createdAt: string | Date;
  payments?: OrderDelayPayment[];
}

export interface OrderDelaySettings {
  deliveryDaysCocina?: number | null;
  deliveryDaysMaquila?: number | null;
}

export interface OrderDelayItem {
  quotationId: string;
  folio: string;
  orderCode: string;
  kind: string;
  status: string;
  clientName: string;
  startDate: string;
  commitmentDate: string;
  commitmentIsEstimated: boolean;
  state: OrderDelayState;
  daysLate: number;
  daysRemaining: number;
  daysOpen: number;
  balance: number;
  queuePosition: number;
  label: string;
}

const OPEN_ORDER_STATUSES = new Set(['PRODUCCION', 'TERMINADO']);

function toValidDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** DST-safe Mexico calendar day index; midnight-UTC legacy dates stay on their UTC day. */
function businessDayNumber(d: Date): number {
  if (isDateOnlyInstant(d)) {
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000);
  }
  const p = businessParts(d);
  return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000);
}

export function isOpenOrder(q: { orderCode: string | null; status: string }): boolean {
  return !!q.orderCode && OPEN_ORDER_STATUSES.has(q.status);
}

/** Returns the earliest non-reversed COBRO date, or null if none exists. */
export function firstActivePaymentDate(payments: OrderDelayPayment[] = []): Date | null {
  const reversedIds = new Set<string>();
  for (const p of payments) {
    if (p.kind === 'REVERSA' && p.reversesId) {
      reversedIds.add(p.reversesId);
    }
  }

  let earliest: Date | null = null;
  for (const p of payments) {
    if (p.kind !== 'COBRO') continue;
    if (p.reversed) continue;
    if (p.id && reversedIds.has(p.id)) continue;
    const paidAt = toValidDate(p.paidAt);
    if (!paidAt) continue;
    if (!earliest || paidAt.getTime() < earliest.getTime()) {
      earliest = paidAt;
    }
  }
  return earliest;
}

export function orderStartDate(
  q: Pick<OrderDelayCandidate, 'payments' | 'productionStartedAt' | 'createdAt'>
): Date {
  return (
    firstActivePaymentDate(q.payments) ??
    toValidDate(q.productionStartedAt) ??
    toValidDate(q.createdAt) ??
    new Date()
  );
}

export function commitmentDateFor(
  q: Pick<OrderDelayCandidate, 'kind' | 'estimatedDeliveryAt' | 'payments' | 'productionStartedAt' | 'createdAt'>,
  settings: OrderDelaySettings = {}
): { date: Date; isEstimated: boolean } {
  const explicit = toValidDate(q.estimatedDeliveryAt);
  if (explicit) {
    return { date: explicit, isEstimated: false };
  }

  const start = orderStartDate(q);
  const rawLead = q.kind === 'MAQUILA' ? (settings.deliveryDaysMaquila ?? 7) : (settings.deliveryDaysCocina ?? 30);
  const leadDays = Math.max(0, Math.min(365, Math.round(Number(rawLead) || 0)));
  const p = isDateOnlyInstant(start)
    ? { year: start.getUTCFullYear(), month: start.getUTCMonth() + 1, day: start.getUTCDate() }
    : businessParts(start);
  const due = businessInstant(p.year, p.month, p.day + leadDays, 23, 59, 59);
  return { date: due, isEstimated: true };
}

function labelFor(state: OrderDelayState, daysLate: number, daysRemaining: number): string {
  if (state === 'ATRASADO') {
    return `Atrasado ${daysLate} día${daysLate === 1 ? '' : 's'}`;
  }
  if (state === 'POR_VENCER') {
    return daysRemaining === 0 ? 'Vence hoy' : daysRemaining === 1 ? 'Vence mañana' : `Vence en ${daysRemaining} días`;
  }
  return `Faltan ${daysRemaining} días`;
}

/**
 * Builds the FIFO queue of open orders with commitment dates, delay state,
 * Mexico calendar day deltas, and pending balance reusing summarizePayments.
 */
export function buildOrderDelayQueue(
  orders: OrderDelayCandidate[],
  settings: OrderDelaySettings = {},
  now = new Date()
): OrderDelayItem[] {
  const open = orders
    .filter(isOpenOrder)
    .map((q) => {
      const start = orderStartDate(q);
      const created = toValidDate(q.createdAt) ?? start;
      return { q, start, created };
    })
    .sort((a, b) => {
      const startDiff = a.start.getTime() - b.start.getTime();
      if (startDiff !== 0) return startDiff;
      const createdDiff = a.created.getTime() - b.created.getTime();
      if (createdDiff !== 0) return createdDiff;
      return a.q.id.localeCompare(b.q.id);
    });

  const nowDay = businessDayNumber(now);
  return open.map(({ q, start }, index) => {
    const commitment = commitmentDateFor(q, settings);
    const daysRemaining = businessDayNumber(commitment.date) - nowDay;
    const daysLate = daysRemaining < 0 ? -daysRemaining : 0;
    const daysOpen = Math.max(0, nowDay - businessDayNumber(start));
    const state: OrderDelayState =
      daysRemaining < 0 ? 'ATRASADO' : daysRemaining < ORDER_DUE_SOON_DAYS ? 'POR_VENCER' : 'EN_TIEMPO';
    const balance = summarizePayments(billableTotal(q), q.payments ?? []).pending;

    return {
      quotationId: q.id,
      folio: q.folio,
      orderCode: q.orderCode!,
      kind: q.kind,
      status: q.status,
      clientName: q.clientName,
      startDate: start.toISOString(),
      commitmentDate: commitment.date.toISOString(),
      commitmentIsEstimated: commitment.isEstimated,
      state,
      daysLate,
      daysRemaining,
      daysOpen,
      balance,
      queuePosition: index + 1,
      label: labelFor(state, daysLate, daysRemaining),
    };
  });
}

const STATE_RANK: Record<OrderDelayState, number> = {
  ATRASADO: 0,
  POR_VENCER: 1,
  EN_TIEMPO: 2,
};

export function sortDelaysByUrgency(items: OrderDelayItem[]): OrderDelayItem[] {
  return [...items].sort((a, b) => {
    const rankDiff = STATE_RANK[a.state] - STATE_RANK[b.state];
    if (rankDiff !== 0) return rankDiff;
    if (a.state === 'ATRASADO') {
      const lateDiff = b.daysLate - a.daysLate;
      if (lateDiff !== 0) return lateDiff;
    } else {
      const remDiff = a.daysRemaining - b.daysRemaining;
      if (remDiff !== 0) return remDiff;
    }
    return a.queuePosition - b.queuePosition;
  });
}

export function summarizeOrderDelays(items: OrderDelayItem[]): {
  totalOpen: number;
  overdueCount: number;
  dueSoonCount: number;
  onTimeCount: number;
  urgent: OrderDelayItem[];
} {
  let overdueCount = 0;
  let dueSoonCount = 0;
  let onTimeCount = 0;
  for (const item of items) {
    if (item.state === 'ATRASADO') overdueCount++;
    else if (item.state === 'POR_VENCER') dueSoonCount++;
    else onTimeCount++;
  }
  return {
    totalOpen: items.length,
    overdueCount,
    dueSoonCount,
    onTimeCount,
    urgent: sortDelaysByUrgency(items),
  };
}
