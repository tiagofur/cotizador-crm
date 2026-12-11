/* Entregas de un pedido: tipos, validación y cálculo de pendientes. Lo usan el servidor (validar y
   responder) y la pantalla (mostrar), así ambos cuadran. Ver docs/ENTREGAS.md. */

export const DELIVERY_MODES = ['TALLER', 'DOMICILIO'] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];
export const DELIVERY_MODE_LABELS: Record<DeliveryMode, string> = {
  TALLER: 'Recogida en taller',
  DOMICILIO: 'Entrega a domicilio',
};

export type DeliveryKind = 'ENTREGA' | 'AJUSTE';

/** Tope de piezas por línea en una entrega: evita capturas con ceros de más */
export const MAX_DELIVERY_QTY = 100_000;
export const MAX_DELIVERY_LINES = 300;

/** Línea del pedido que se puede entregar. `key` es estable entre revisiones del pedido */
export interface OrderedLine {
  key: string;
  label: string;
  ordered: number;
}

export interface DeliveryLineLike {
  lineKey: string;
  label: string;
  qty: number;
}

export interface DeliveryMovement {
  kind: string;
  lines: DeliveryLineLike[];
}

export interface DeliveryProgressLine extends OrderedLine {
  /** Entregado neto (entregas − ajustes) */
  delivered: number;
  /** Lo que falta entregar (0 si ya se cubrió) */
  pending: number;
  /** Entregado de más respecto a lo pedido hoy (p. ej. si se bajó la cantidad al revisar el pedido) */
  excess: number;
}

export type DeliveryStatus = 'SIN_ENTREGAS' | 'PARCIAL' | 'COMPLETA';
export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  SIN_ENTREGAS: 'Sin entregas',
  PARCIAL: 'Entrega parcial',
  COMPLETA: 'Entregado completo',
};

export interface DeliveryProgress {
  lines: DeliveryProgressLine[];
  /** Lo entregado de líneas que ya no están en el pedido (se cambió o quitó al revisarlo) */
  removed: { key: string; label: string; delivered: number }[];
  status: DeliveryStatus;
  totalOrdered: number;
  totalDelivered: number;
  totalPending: number;
}

/** Entregado neto por clave: las entregas suman; los ajustes restan la entrega que corrigen. */
export function deliveredByKey(movements: DeliveryMovement[]): Map<string, { delivered: number; label: string }> {
  const out = new Map<string, { delivered: number; label: string }>();
  for (const m of movements) {
    const sign = m.kind === 'AJUSTE' ? -1 : 1;
    for (const l of m.lines) {
      const cur = out.get(l.lineKey) ?? { delivered: 0, label: l.label };
      cur.delivered += sign * l.qty;
      if (m.kind !== 'AJUSTE') cur.label = l.label;
      out.set(l.lineKey, cur);
    }
  }
  return out;
}

/** Pendientes por línea y estado de entrega, derivados de las cantidades reales. */
export function deliveryProgress(ordered: OrderedLine[], movements: DeliveryMovement[]): DeliveryProgress {
  const delivered = deliveredByKey(movements);
  const lines = ordered.map((o) => {
    const d = Math.max(0, delivered.get(o.key)?.delivered ?? 0);
    return { ...o, delivered: d, pending: Math.max(0, o.ordered - d), excess: Math.max(0, d - o.ordered) };
  });
  const known = new Set(ordered.map((o) => o.key));
  const removed = [...delivered.entries()]
    .filter(([key, v]) => !known.has(key) && v.delivered > 0)
    .map(([key, v]) => ({ key, label: v.label, delivered: v.delivered }));
  const totalOrdered = lines.reduce((s, l) => s + l.ordered, 0);
  // Lo entregado de más no compensa lo que falta en otra línea: cada línea cuenta hasta lo pedido
  const totalDelivered = lines.reduce((s, l) => s + Math.min(l.delivered, l.ordered), 0);
  const totalPending = lines.reduce((s, l) => s + l.pending, 0);
  const anyDelivered = lines.some((l) => l.delivered > 0) || removed.length > 0;
  const status: DeliveryStatus = !anyDelivered ? 'SIN_ENTREGAS' : lines.length > 0 && totalPending === 0 ? 'COMPLETA' : 'PARCIAL';
  return { lines, removed, status, totalOrdered, totalDelivered, totalPending };
}

/** Por qué no se puede registrar esta entrega (formato, no cantidades); null si es válida */
export function deliveryInputProblem(input: {
  lines: unknown;
  receiverName: unknown;
  mode: unknown;
  address?: unknown;
  installation?: unknown;
  notes?: unknown;
}): string | null {
  if (!Array.isArray(input.lines) || input.lines.length === 0) return 'Indica al menos una línea con cantidad a entregar';
  if (input.lines.length > MAX_DELIVERY_LINES) return `Una entrega admite hasta ${MAX_DELIVERY_LINES} líneas`;
  const seen = new Set<string>();
  for (const l of input.lines as { key?: unknown; qty?: unknown }[]) {
    if (!l || typeof l.key !== 'string' || !l.key) return 'Cada línea necesita su clave';
    if (seen.has(l.key)) return 'Una línea no puede repetirse en la misma entrega';
    seen.add(l.key);
    if (typeof l.qty !== 'number' || !Number.isInteger(l.qty) || l.qty <= 0) return 'Las cantidades deben ser números enteros mayores a cero';
    if (l.qty > MAX_DELIVERY_QTY) return 'La cantidad es demasiado grande';
  }
  if (typeof input.receiverName !== 'string' || !input.receiverName.trim()) return 'Escribe quién recibe';
  if (input.receiverName.trim().length > 120) return 'El nombre de quien recibe no puede pasar de 120 caracteres';
  if (!DELIVERY_MODES.includes(input.mode as DeliveryMode)) return 'Modalidad de entrega inválida';
  if (input.mode === 'DOMICILIO') {
    if (typeof input.address !== 'string' || !input.address.trim()) return 'Una entrega a domicilio necesita la dirección';
  }
  if (input.address != null && (typeof input.address !== 'string' || input.address.length > 300)) return 'La dirección no puede pasar de 300 caracteres';
  if (input.installation != null && typeof input.installation !== 'boolean') return 'La instalación debe ser sí o no';
  if (input.notes != null && (typeof input.notes !== 'string' || input.notes.length > 300)) return 'Las observaciones no pueden pasar de 300 caracteres';
  return null;
}
