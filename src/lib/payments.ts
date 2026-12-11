/* Cobros de un pedido: tipos y cálculo del saldo. Lo usan el servidor (validar y responder) y la
   pantalla (mostrar), así ambos cuadran al centavo. Ver docs/COBROS.md. */
import { round2 } from './num';

export const PAYMENT_METHODS = ['EFECTIVO', 'TRANSFERENCIA', 'TARJETA'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  EFECTIVO: 'Efectivo',
  TRANSFERENCIA: 'Transferencia',
  TARJETA: 'Tarjeta',
};

export type PaymentKind = 'COBRO' | 'REVERSA';

/** Tope por movimiento: evita capturas con ceros de más */
export const MAX_PAYMENT_AMOUNT = 10_000_000;

export interface PaymentLike {
  kind: string;
  amount: number;
}

export interface PaymentSummary {
  /** Total vendido del pedido (con IVA); no cambia al cobrar */
  total: number;
  /** Cobros menos reversas */
  collected: number;
  /** Lo que falta cobrar (0 si ya se cubrió) */
  pending: number;
  /** Lo cobrado de más; se muestra aparte, nunca se oculta */
  creditBalance: number;
  status: 'SIN_COBROS' | 'PARCIAL' | 'PAGADO' | 'SALDO_A_FAVOR';
}

/** Saldo del pedido. El sobrepago queda como saldo a favor, no se corta en cero. */
export function summarizePayments(total: number, payments: PaymentLike[]): PaymentSummary {
  const t = round2(total);
  let collected = 0;
  for (const p of payments) {
    collected += p.kind === 'REVERSA' ? -p.amount : p.amount;
  }
  collected = round2(collected);
  const diff = round2(t - collected);
  const status: PaymentSummary['status'] =
    collected <= 0 ? 'SIN_COBROS' : diff > 0 ? 'PARCIAL' : diff === 0 ? 'PAGADO' : 'SALDO_A_FAVOR';
  return {
    total: t,
    collected,
    pending: diff > 0 ? diff : 0,
    creditBalance: diff < 0 ? round2(-diff) : 0,
    status,
  };
}

export const PAYMENT_STATUS_LABELS: Record<PaymentSummary['status'], string> = {
  SIN_COBROS: 'Sin cobros',
  PARCIAL: 'Cobro parcial',
  PAGADO: 'Pagado',
  SALDO_A_FAVOR: 'Saldo a favor',
};

/** Por qué no se puede registrar este cobro; null si es válido */
export function paymentInputProblem(input: {
  amount: unknown;
  method: unknown;
  reference?: unknown;
  note?: unknown;
  paidAt?: unknown;
}): string | null {
  const amount = typeof input.amount === 'number' ? input.amount : Number.NaN;
  if (!Number.isFinite(amount) || amount <= 0) return 'El importe debe ser mayor a cero';
  if (amount > MAX_PAYMENT_AMOUNT) return 'El importe es demasiado grande';
  if (round2(amount) !== amount) return 'El importe solo admite centavos (dos decimales)';
  if (!PAYMENT_METHODS.includes(input.method as PaymentMethod)) return 'Medio de pago inválido';
  if (input.reference != null && (typeof input.reference !== 'string' || input.reference.length > 120)) {
    return 'La referencia admite hasta 120 caracteres';
  }
  if (input.note != null && (typeof input.note !== 'string' || input.note.length > 300)) {
    return 'La nota admite hasta 300 caracteres';
  }
  if (input.paidAt != null) {
    const d = typeof input.paidAt === 'string' ? new Date(input.paidAt) : null;
    if (!d || Number.isNaN(d.getTime())) return 'La fecha del cobro no es válida';
    // Un cobro no puede ser del futuro (se tolera un día por zona horaria)
    if (d.getTime() > Date.now() + 24 * 60 * 60 * 1000) return 'La fecha del cobro no puede ser futura';
  }
  return null;
}
