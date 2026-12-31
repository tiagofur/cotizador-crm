/* Shared domain types, labels, and pure variance helpers for
   Supplier Purchases & Workshop Consumption (#65). Safe for client & server. */
import { round2 } from '@/lib/num';

export const PURCHASE_STATUSES = ['ORDENADA', 'RECIBIDA', 'CANCELADA'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

export const PURCHASE_STATUS_LABELS: Record<PurchaseStatus, string> = {
  ORDENADA: 'Ordenada',
  RECIBIDA: 'Recibida',
  CANCELADA: 'Cancelada',
};

export const PURCHASE_ITEM_KINDS = ['TABLERO', 'CUBIERTA', 'CINTILLA', 'HERRAJE', 'OTRO'] as const;
export type PurchaseItemKind = (typeof PURCHASE_ITEM_KINDS)[number];

export const PURCHASE_ITEM_KIND_LABELS: Record<PurchaseItemKind, string> = {
  TABLERO: 'Tablero',
  CUBIERTA: 'Cubierta',
  CINTILLA: 'Cintilla',
  HERRAJE: 'Herraje',
  OTRO: 'Otro',
};

export interface SupplierDTO {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  active: boolean;
  purchasesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseItemDTO {
  id: string;
  purchaseId: string;
  kind: PurchaseItemKind;
  materialId: string | null;
  hardwareId: string | null;
  description: string;
  unit: string;
  estimatedQty: number;
  estimatedUnitCost: number;
  receivedQty: number | null;
  actualUnitCost: number | null;
  notes: string | null;
  order: number;
}

export interface PurchaseDTO {
  id: string;
  folio: string;
  supplierId: string;
  supplierName: string;
  quotationId: string | null;
  quotationFolio: string | null;
  quotationOrderCode: string | null;
  status: PurchaseStatus;
  orderedDate: string;
  expectedDate: string | null;
  receivedDate: string | null;
  estimatedTotal: number;
  actualTotal: number | null;
  variance: number | null;
  variancePercent: number | null;
  invoiceNumber: string | null;
  notes: string | null;
  createdByName: string | null;
  items: PurchaseItemDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface TheoreticalConsumptionItemDTO {
  kind: PurchaseItemKind;
  materialId: string | null;
  hardwareId: string | null;
  description: string;
  unit: string;
  theoreticalQty: number;
  unitCost: number;
}

export interface ConsumptionLineDTO {
  id: string;
  quotationId: string;
  kind: PurchaseItemKind;
  materialId: string | null;
  hardwareId: string | null;
  description: string;
  unit: string;
  theoreticalQty: number;
  actualQty: number;
  unitCost: number;
  notes: string | null;
  recordedByName: string | null;
  updatedAt: string;
}

export interface OrderConsumptionSummaryDTO {
  linesCount: number;
  overrunCount: number;
  totalTheoreticalCost: number | null;
  totalActualCost: number | null;
  varianceCost: number | null;
  variancePercent: number | null;
  showCosts: boolean;
}

export interface OrderConsumptionDTO {
  quotationId: string;
  orderCode: string | null;
  folio: string;
  kind: string;
  status: string;
  theoretical: TheoreticalConsumptionItemDTO[];
  lines: ConsumptionLineDTO[];
  summary: OrderConsumptionSummaryDTO;
}

export function computePurchaseVariance(
  estimatedTotal: number,
  actualTotal: number | null
): { variance: number | null; variancePercent: number | null } {
  if (actualTotal === null || actualTotal === undefined) {
    return { variance: null, variancePercent: null };
  }
  const variance = round2(actualTotal - estimatedTotal);
  const variancePercent = estimatedTotal > 0 ? round2((variance / estimatedTotal) * 100) : null;
  return { variance, variancePercent };
}

export function computeConsumptionSummary(
  lines: { theoreticalQty: number; actualQty: number; unitCost: number }[],
  showCosts: boolean
): OrderConsumptionSummaryDTO {
  const linesCount = lines.length;
  const overrunCount = lines.filter((l) => l.actualQty - l.theoreticalQty > 0.0005).length;

  if (!showCosts) {
    return {
      linesCount,
      overrunCount,
      totalTheoreticalCost: null,
      totalActualCost: null,
      varianceCost: null,
      variancePercent: null,
      showCosts: false,
    };
  }

  const totalTheoreticalCost = round2(
    lines.reduce((s, l) => s + l.theoreticalQty * l.unitCost, 0)
  );
  const totalActualCost = round2(lines.reduce((s, l) => s + l.actualQty * l.unitCost, 0));
  const varianceCost = round2(totalActualCost - totalTheoreticalCost);
  const variancePercent =
    totalTheoreticalCost > 0 ? round2((varianceCost / totalTheoreticalCost) * 100) : null;

  return {
    linesCount,
    overrunCount,
    totalTheoreticalCost,
    totalActualCost,
    varianceCost,
    variancePercent,
    showCosts: true,
  };
}
