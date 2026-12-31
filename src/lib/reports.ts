/* Shared types, period helpers, and business-line classification
   for Executive Reports (#62). Pure module safe for client & server. */
import { businessInstant, businessParts } from '@/lib/business-time';
import type { OrderDelayItem } from '@/lib/order-delays';
import type { PaymentBreakdown, PaymentMethod } from '@/lib/payments';

export const REPORT_PERIODS = ['month', 'quarter', 'year', 'all'] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export const REPORT_PERIOD_LABELS: Record<ReportPeriod, string> = {
  month: 'Este mes',
  quarter: 'Últimos 3 meses',
  year: 'Este año',
  all: 'Todo el histórico',
};

export function isReportPeriod(raw: unknown): raw is ReportPeriod {
  return typeof raw === 'string' && (REPORT_PERIODS as readonly string[]).includes(raw);
}

export const BUSINESS_LINES = ['COCINAS', 'MAQUILA', 'DISTRIBUIDORES'] as const;
export type BusinessLineKey = (typeof BUSINESS_LINES)[number];

export const BUSINESS_LINE_LABELS: Record<BusinessLineKey, string> = {
  COCINAS: 'Cocinas (directas y portal)',
  MAQUILA: 'Maquila',
  DISTRIBUIDORES: 'Distribuidores',
};

export function classifyBusinessLine(doc: { kind: string; source: string }): BusinessLineKey {
  if (doc.source === 'DISTRIBUIDOR') return 'DISTRIBUIDORES';
  if (doc.kind === 'MAQUILA') return 'MAQUILA';
  return 'COCINAS';
}

export interface ReportPeriodRange {
  period: ReportPeriod;
  label: string;
  from: Date | null;
  to: Date;
  fromDay: string | null;
  toDay: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtPartsDay(year: number, month: number, day: number): string {
  const dt = new Date(Date.UTC(year, month - 1, day));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** Computes [from, to] in Mexico business time (America/Mexico_City). */
export function periodRange(period: ReportPeriod, now = new Date()): ReportPeriodRange {
  const p = businessParts(now);
  const to = new Date(businessInstant(p.year, p.month, p.day, 23, 59, 59).getTime() + 999);
  const toDay = fmtPartsDay(p.year, p.month, p.day);

  switch (period) {
    case 'month':
      return {
        period,
        label: REPORT_PERIOD_LABELS.month,
        from: businessInstant(p.year, p.month, 1, 0, 0, 0),
        to,
        fromDay: fmtPartsDay(p.year, p.month, 1),
        toDay,
      };
    case 'quarter':
      return {
        period,
        label: REPORT_PERIOD_LABELS.quarter,
        from: businessInstant(p.year, p.month - 2, 1, 0, 0, 0),
        to,
        fromDay: fmtPartsDay(p.year, p.month - 2, 1),
        toDay,
      };
    case 'year':
      return {
        period,
        label: REPORT_PERIOD_LABELS.year,
        from: businessInstant(p.year, 1, 1, 0, 0, 0),
        to,
        fromDay: fmtPartsDay(p.year, 1, 1),
        toDay,
      };
    case 'all':
      return {
        period,
        label: REPORT_PERIOD_LABELS.all,
        from: null,
        to,
        fromDay: null,
        toDay,
      };
  }
}

export interface SalesLineSummary {
  line: BusinessLineKey;
  label: string;
  ordersCount: number;
  salesSubtotal: number;
  salesWithIva: number;
  sharePercent: number;
}

export interface MarginLineSummary {
  line: BusinessLineKey;
  label: string;
  salesSubtotal: number;
  costTotal: number;
  grossMargin: number;
  marginPercent: number;
}

export interface MarginsSummary {
  salesSubtotal: number;
  costTotal: number;
  grossMargin: number;
  marginPercent: number;
  byLine: MarginLineSummary[];
}

export interface ConversionStatusRow {
  status: string;
  count: number;
  amount: number;
}

export interface DebtorRow {
  quotationId: string;
  folio: string;
  orderCode: string | null;
  clientName: string;
  total: number;
  collected: number;
  pending: number;
  overdueAmount: number;
  daysLate: number;
}

export interface CostVarianceSummary {
  purchasesCount: number;
  purchasesEstimatedTotal: number;
  purchasesActualTotal: number;
  purchasesVariance: number;
  purchasesVariancePercent: number;
  consumptionOrdersCount: number;
  consumptionTheoreticalCost: number;
  consumptionActualCost: number;
  consumptionVariance: number;
  consumptionVariancePercent: number;
}

export interface ExecutiveReportDTO {
  period: ReportPeriod;
  periodLabel: string;
  fromDay: string | null;
  toDay: string;
  generatedAt: string;
  showCosts: boolean;
  /** 1. Sales by business line */
  sales: {
    ordersCount: number;
    salesSubtotal: number;
    salesWithIva: number;
    byLine: SalesLineSummary[];
  };
  /** 2. Gross margins (cost vs net sales); null when user lacks cost visibility */
  margins: MarginsSummary | null;
  /** Purchase & workshop consumption variance; null when user lacks cost visibility (#65) */
  costVariance: CostVarianceSummary | null;
  /** 3. Quotation conversion funnel by status */
  conversion: {
    totalQuotations: number;
    convertedOrders: number;
    conversionRate: number;
    byStatus: ConversionStatusRow[];
  };
  /** 4. Cashflow in period + live receivables & dues */
  receivables: {
    periodCashflow: {
      totals: PaymentBreakdown;
      byMethod: (PaymentBreakdown & { method: PaymentMethod })[];
    };
    totalReceivable: number;
    overdueAmount: number;
    overdueOrdersCount: number;
    upcomingDuesCount: number;
    upcomingDuesAmount: number;
    topDebtors: DebtorRow[];
  };
  /** 5. Operations: production delays, partial deliveries, and warranty/corrective work */
  operations: {
    ordersInProduction: number;
    ordersReady: number;
    delayedOrdersCount: number;
    dueSoonOrdersCount: number;
    onTimeOrdersCount: number;
    partialDeliveriesCount: number;
    pendingDeliveryUnits: number;
    warrantyOpenCount: number;
    warrantyScheduledCount: number;
    warrantyResolvedInPeriodCount: number;
    correctiveWorksCount: number;
    correctiveInternalCost: number | null;
    delayedOrders: OrderDelayItem[];
  };
}
