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

/** Total cobrable del pedido: precio distribuidor cuando aplica descuento o viene del portal. */
export function billableTotal(q: {
  applyDistributor?: boolean;
  source?: string;
  totalWithIva: number;
  distributorTotal: number;
}): number {
  return q.applyDistributor || q.source === 'DISTRIBUIDOR' ? q.distributorTotal : q.totalWithIva;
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

/* ---------- Reporte de cobros por periodo y cliente ---------- */

export interface PaymentReportRow {
  id: string;
  kind: string;
  amount: number;
  method: string;
  paidAt: string | Date;
  reference: string | null;
  reason: string | null;
  quotationId: string;
  folio: string;
  orderCode: string | null;
  clientId: string | null;
  clientName: string;
}

export interface PaymentBreakdown {
  collected: number;
  reversed: number;
  /** Cobrado − revertido */
  net: number;
  count: number;
}

export interface PaymentReport {
  totals: PaymentBreakdown;
  byMethod: (PaymentBreakdown & { method: PaymentMethod })[];
  byClient: (PaymentBreakdown & { key: string; clientId: string | null; clientName: string })[];
}

const emptyBreakdown = (): PaymentBreakdown => ({ collected: 0, reversed: 0, net: 0, count: 0 });

function addTo(b: PaymentBreakdown, row: { kind: string; amount: number }) {
  if (row.kind === 'REVERSA') b.reversed += row.amount;
  else b.collected += row.amount;
  b.count += 1;
}

function finish<T extends PaymentBreakdown>(b: T): T {
  b.collected = round2(b.collected);
  b.reversed = round2(b.reversed);
  b.net = round2(b.collected - b.reversed);
  return b;
}

/** Totales de los movimientos recibidos, por medio de pago y por cliente. Las reversas restan
 *  en el periodo en que ocurrieron (su propia fecha), no en el del cobro original. */
export function buildPaymentReport(rows: PaymentReportRow[]): PaymentReport {
  const totals = emptyBreakdown();
  const methods = new Map<PaymentMethod, PaymentBreakdown>(PAYMENT_METHODS.map((m) => [m, emptyBreakdown()]));
  const clients = new Map<string, PaymentBreakdown & { key: string; clientId: string | null; clientName: string }>();
  for (const r of rows) {
    addTo(totals, r);
    const m = methods.get(r.method as PaymentMethod);
    if (m) addTo(m, r);
    const key = r.clientId ?? `nombre:${r.clientName}`;
    let c = clients.get(key);
    if (!c) {
      c = { ...emptyBreakdown(), key, clientId: r.clientId, clientName: r.clientName };
      clients.set(key, c);
    }
    addTo(c, r);
  }
  return {
    totals: finish(totals),
    byMethod: PAYMENT_METHODS.map((method) => ({ method, ...finish(methods.get(method)!) })),
    byClient: [...clients.values()].map(finish).sort((a, b) => b.net - a.net || a.clientName.localeCompare(b.clientName)),
  };
}

/* ---------- Vencimientos de pago acordados ---------- */

export const MAX_DUES_PER_ORDER = 24;

export interface DueLike {
  id: string;
  dueDate: string | Date;
  amount: number;
  createdAt?: string | Date;
}

export type DueStatus = 'CUBIERTO' | 'PARCIAL' | 'PENDIENTE' | 'VENCIDO';
export const DUE_STATUS_LABELS: Record<DueStatus, string> = {
  CUBIERTO: 'Cubierto',
  PARCIAL: 'Parcial',
  PENDIENTE: 'Pendiente',
  VENCIDO: 'Vencido',
};

export interface DueScheduleEntry {
  id: string;
  dueDate: string;
  amount: number;
  /** Parte de este vencimiento que ya cubre lo cobrado */
  covered: number;
  /** Lo que aún falta de este vencimiento */
  outstanding: number;
  status: DueStatus;
  /** Días de atraso (0 si no está vencido) */
  daysLate: number;
}

const dayOf = (d: string | Date) => (typeof d === 'string' ? d : d.toISOString()).slice(0, 10);
const dayNumber = (day: string) => Math.floor(Date.parse(`${day}T12:00:00Z`) / 86_400_000);

/** Reparte lo cobrado (neto de reversas) sobre los vencimientos, del más antiguo al más nuevo.
 *  Un vencimiento está VENCIDO si su día ya pasó (hoy no cuenta) y no está cubierto. `today` es
 *  un día 'aaaa-mm-dd'. Un sobrepago no cubre de más: el excedente queda como saldo a favor. */
export function dueSchedule(dues: DueLike[], collected: number, today: string): DueScheduleEntry[] {
  const sorted = [...dues].sort(
    (a, b) =>
      dayOf(a.dueDate).localeCompare(dayOf(b.dueDate)) ||
      String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) ||
      a.id.localeCompare(b.id)
  );
  let left = Math.max(0, round2(collected));
  return sorted.map((d) => {
    const amount = round2(d.amount);
    const covered = round2(Math.min(left, amount));
    left = round2(left - covered);
    const outstanding = round2(amount - covered);
    const day = dayOf(d.dueDate);
    const late = outstanding > 0 && day < today;
    const status: DueStatus = outstanding === 0 ? 'CUBIERTO' : late ? 'VENCIDO' : covered > 0 ? 'PARCIAL' : 'PENDIENTE';
    return { id: d.id, dueDate: day, amount, covered, outstanding, status, daysLate: late ? dayNumber(today) - dayNumber(day) : 0 };
  });
}

/** Por qué no se puede guardar este vencimiento; null si es válido */
export function dueInputProblem(input: { amount: unknown; note?: unknown }): string | null {
  const amount = typeof input.amount === 'number' ? input.amount : Number.NaN;
  if (!Number.isFinite(amount) || amount <= 0) return 'El importe debe ser mayor a cero';
  if (amount > MAX_PAYMENT_AMOUNT) return 'El importe es demasiado grande';
  if (round2(amount) !== amount) return 'El importe solo admite centavos (dos decimales)';
  if (input.note != null && (typeof input.note !== 'string' || input.note.length > 300)) return 'La nota no puede pasar de 300 caracteres';
  return null;
}

/** Día de hoy ('aaaa-mm-dd') en la zona horaria del negocio (la del servidor) */
export function todayDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
