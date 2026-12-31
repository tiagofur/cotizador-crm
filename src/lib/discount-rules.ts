import type { DiscountApprovalStatus } from '@/lib/types';

export const MAX_COMMERCIAL_DISCOUNT = 0.9;

export type { DiscountApprovalStatus };

export function normalizeDiscountPercent(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(Math.min(MAX_COMMERCIAL_DISCOUNT, n) * 10000) / 10000;
}

export function exceedsTiendaDiscountCap(
  discountPercent: number,
  maxTiendaDiscountPercent: number
): boolean {
  return discountPercent > maxTiendaDiscountPercent + 1e-6;
}

export function isDiscountApprovalBlocked(q: { discountApproval?: string | null }): boolean {
  return q.discountApproval === 'PENDIENTE' || q.discountApproval === 'RECHAZADO';
}

export function discountBlockMessage(q: { discountApproval?: string | null }): string | null {
  if (q.discountApproval === 'PENDIENTE') {
    return 'Esta cotización tiene un descuento pendiente de aprobación de un administrador';
  }
  if (q.discountApproval === 'RECHAZADO') {
    return 'El descuento de esta cotización fue rechazado: ajústalo dentro del tope o solicita una nueva aprobación';
  }
  return null;
}

export interface DiscountApprovalFields {
  discountApproval: DiscountApprovalStatus | null;
  discountApprovalRequestedBy: string | null;
  discountApprovalBy: string | null;
  discountApprovalAt: Date | null;
  discountApprovalNote: string | null;
}

const CLEARED_APPROVAL: DiscountApprovalFields = {
  discountApproval: null,
  discountApprovalRequestedBy: null,
  discountApprovalBy: null,
  discountApprovalAt: null,
  discountApprovalNote: null,
};

/**
 * Determines discount approval fields and whether a non-order quote must be
 * forced back to BORRADOR when saved by TIENDA above the configured cap.
 */
export function resolveDiscountApprovalOnSave(params: {
  role?: string | null;
  source?: string | null;
  discountPercent: number;
  maxTiendaDiscountPercent: number;
  actorName?: string | null;
  isOrder?: boolean;
  prev?: {
    discountPercent: number;
    discountApproval: string | null;
    discountApprovalRequestedBy: string | null;
    discountApprovalBy: string | null;
    discountApprovalAt: Date | null;
    discountApprovalNote: string | null;
  } | null;
}): DiscountApprovalFields & { forceDraft: boolean } {
  if (params.source === 'DISTRIBUIDOR') {
    return { ...CLEARED_APPROVAL, forceDraft: false };
  }
  if (!exceedsTiendaDiscountCap(params.discountPercent, params.maxTiendaDiscountPercent)) {
    return { ...CLEARED_APPROVAL, forceDraft: false };
  }
  if (params.role === 'ADMIN') {
    return { ...CLEARED_APPROVAL, forceDraft: false };
  }
  if (
    params.prev?.discountApproval === 'APROBADO' &&
    params.discountPercent <= params.prev.discountPercent + 1e-6
  ) {
    return {
      discountApproval: 'APROBADO',
      discountApprovalRequestedBy: params.prev.discountApprovalRequestedBy,
      discountApprovalBy: params.prev.discountApprovalBy,
      discountApprovalAt: params.prev.discountApprovalAt,
      discountApprovalNote: params.prev.discountApprovalNote,
      forceDraft: false,
    };
  }
  return {
    discountApproval: 'PENDIENTE',
    discountApprovalRequestedBy: params.actorName?.trim() || 'Tienda',
    discountApprovalBy: null,
    discountApprovalAt: null,
    discountApprovalNote: null,
    forceDraft: !params.isOrder,
  };
}
