import { businessParts, isDateOnlyInstant } from '@/lib/business-time';

export type FollowUpAction = 'KEEP' | 'SET' | 'CLEAR';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Normalizes a stored or captured follow-up date to YYYY-MM-DD in Mexico time. */
export function normalizeFollowUpDay(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = typeof value === 'string' ? value.trim() : value;
  if (typeof trimmed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const d = trimmed instanceof Date ? trimmed : new Date(trimmed);
  if (Number.isNaN(d.getTime())) return null;
  if (isDateOnlyInstant(d)) {
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }
  const p = businessParts(d);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/**
 * Checks whether the client's current nextFollowUpAt differs from the expected
 * value captured when the user opened the CRM bridge dialog.
 */
export function hasFollowUpConflict(
  current: Date | string | null | undefined,
  expected: string | null | undefined
): boolean {
  if (expected === undefined) return false;
  return normalizeFollowUpDay(current) !== normalizeFollowUpDay(expected);
}
