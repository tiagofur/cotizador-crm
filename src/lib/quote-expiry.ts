import { businessInstant, businessParts, formatBusinessDate } from '@/lib/business-time';

/** Quotes expiring within fewer than this many calendar days are highlighted. */
export const EXPIRING_SOON_DAYS = 3;

export type QuoteExpiryState = 'NONE' | 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED';

export interface QuoteExpiryInfo {
  state: QuoteExpiryState;
  daysLeft: number | null;
  validUntil: Date | null;
  label: string | null;
}

export interface QuoteExpiryCandidate {
  orderCode?: string | null;
  status: string;
  validUntil?: string | Date | null;
}

const NON_EXPIRING_STATUSES = new Set([
  'CANCELADA',
  'RECHAZADA',
  'PRODUCCION',
  'TERMINADO',
  'ENTREGADA',
]);

function businessDayNumber(d: Date): number {
  const p = businessParts(d);
  return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000);
}

/** Computes `sentAt` and end-of-day `validUntil` in America/Mexico_City. */
export function sentStamp(validDays: number, now = new Date()): { sentAt: Date; validUntil: Date } {
  const days = Math.max(1, Math.min(365, Math.round(Number(validDays) || 15)));
  const p = businessParts(now);
  const validUntil = businessInstant(p.year, p.month, p.day + days, 23, 59, 59);
  return { sentAt: now, validUntil };
}

export function getQuoteExpiry(q: QuoteExpiryCandidate, now = new Date()): QuoteExpiryInfo {
  if (q.orderCode || NON_EXPIRING_STATUSES.has(q.status) || !q.validUntil) {
    return { state: 'NONE', daysLeft: null, validUntil: null, label: null };
  }
  const validUntil = q.validUntil instanceof Date ? q.validUntil : new Date(q.validUntil);
  if (Number.isNaN(validUntil.getTime())) {
    return { state: 'NONE', daysLeft: null, validUntil: null, label: null };
  }

  const daysLeft = businessDayNumber(validUntil) - businessDayNumber(now);
  if (daysLeft < 0) {
    const overdueDays = Math.abs(daysLeft);
    return {
      state: 'EXPIRED',
      daysLeft,
      validUntil,
      label: `Vencida hace ${overdueDays} día${overdueDays === 1 ? '' : 's'}`,
    };
  }
  if (daysLeft < EXPIRING_SOON_DAYS) {
    return {
      state: 'EXPIRING_SOON',
      daysLeft,
      validUntil,
      label: daysLeft === 0 ? 'Vence hoy' : daysLeft === 1 ? 'Vence mañana' : `Vence en ${daysLeft} días`,
    };
  }
  return {
    state: 'ACTIVE',
    daysLeft,
    validUntil,
    label: `Vigente hasta ${formatBusinessDate(validUntil)}`,
  };
}

export function isQuoteExpired(q: QuoteExpiryCandidate, now = new Date()): boolean {
  return getQuoteExpiry(q, now).state === 'EXPIRED';
}

export function expiryLabel(q: QuoteExpiryCandidate, now = new Date()): string | null {
  return getQuoteExpiry(q, now).label;
}

export function listExpiringQuotes<T extends QuoteExpiryCandidate>(
  quotes: T[],
  now = new Date()
): {
  expired: Array<{ quote: T; expiry: QuoteExpiryInfo }>;
  expiringSoon: Array<{ quote: T; expiry: QuoteExpiryInfo }>;
} {
  const expired: Array<{ quote: T; expiry: QuoteExpiryInfo }> = [];
  const expiringSoon: Array<{ quote: T; expiry: QuoteExpiryInfo }> = [];

  for (const quote of quotes) {
    const expiry = getQuoteExpiry(quote, now);
    if (expiry.state === 'EXPIRED') expired.push({ quote, expiry });
    else if (expiry.state === 'EXPIRING_SOON') expiringSoon.push({ quote, expiry });
  }

  const byDaysLeft = (a: { expiry: QuoteExpiryInfo }, b: { expiry: QuoteExpiryInfo }) =>
    (a.expiry.daysLeft ?? 0) - (b.expiry.daysLeft ?? 0);
  expired.sort(byDaysLeft);
  expiringSoon.sort(byDaysLeft);

  return { expired, expiringSoon };
}
