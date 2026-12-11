/* Estados posibles de un documento según su tipo y su origen. Lo usan la API (para validar) y
   las pantallas (para saber qué ofrecer), así una cotización nunca muestra un estado que el
   servidor luego rechaza. */
import { COTIZACION_STATUSES, PEDIDO_STATUSES, type QuotationStatus } from './types';

interface StatusSource {
  /** Con código de pedido el documento ya es un pedido: solo estados de pedido */
  orderCode: string | null;
  source: string;
}

/** Estados a los que se puede mover a mano. Vacío = su ciclo lo controla el distribuidor
 *  desde su portal (aprobar y rechazar van por sus propios botones). */
export function selectableStatuses(q: StatusSource): QuotationStatus[] {
  if (q.orderCode) return PEDIDO_STATUSES;
  // "Por aprobar" nace cuando el distribuidor registra la venta, y "Solicitud" cuando un
  // cliente la pide en su portal: ninguno de los dos se asigna a mano.
  const manual = COTIZACION_STATUSES.filter(
    (s) => s !== 'POR_APROBAR' && (s !== 'SOLICITUD' || q.source === 'PORTAL')
  );
  return q.source === 'DISTRIBUIDOR' ? [] : manual;
}

/** Por qué no se permite mover el documento a `next`; null si el cambio es válido. */
export function statusChangeProblem(
  current: StatusSource & { status: string; cutsEstimated: boolean },
  next: QuotationStatus
): string | null {
  if (!selectableStatuses(current).includes(next)) {
    if (!current.orderCode && current.source === 'DISTRIBUIDOR') {
      if (current.status === 'POR_APROBAR') {
        return 'A este pedido de distribuidor apruébalo (Convertir en pedido) o recházalo con motivo';
      }
      if (current.status === 'RECHAZADA') {
        return 'El distribuidor debe corregir este proyecto y reenviarlo desde su portal';
      }
      return 'El distribuidor gestiona este proyecto desde su portal';
    }
    if (next === 'POR_APROBAR') {
      return '"Por aprobar" nace cuando el distribuidor registra la venta en su portal; no se asigna a mano';
    }
    if (next === 'SOLICITUD') {
      return 'Solo las solicitudes que llegan del portal de clientes nacen como Solicitud';
    }
    return `Un ${current.orderCode ? 'pedido' : 'cotización'} no puede tener ese estado`;
  }
  // Cancelar es definitivo: un documento cancelado no vuelve a moverse (se crea uno nuevo)
  if (current.status === 'CANCELADA' && next !== 'CANCELADA') {
    return 'Un documento cancelado no se reabre: crea uno nuevo para retomar el trabajo';
  }
  // La pre-cotización del portal no se formaliza con cortes estimados
  if (current.cutsEstimated && !['SOLICITUD', 'CANCELADA', 'RECHAZADA'].includes(next)) {
    return 'La solicitud tiene cortes estimados: captura las pasadas de sierra reales antes de enviarla';
  }
  return null;
}

/** Devolver una entrega a producción exige escribir el motivo, que queda en la bitácora.
 *  Devuelve el aviso si falta; null si el cambio no necesita motivo o ya lo trae. */
export function reasonProblem(from: string, to: string, reason: string | null | undefined): string | null {
  if (from === 'ENTREGADA' && to === 'PRODUCCION' && !reason?.trim()) {
    return 'Para devolver una entrega a producción escribe el motivo';
  }
  return null;
}

/** Opciones del selector de estado en la tabla. Vacío = el documento no se mueve a mano y se
 *  muestra su estado como etiqueta fija. */
export function statusOptions(q: StatusSource & { status: string }): QuotationStatus[] {
  const options = selectableStatuses(q);
  // Un documento fuera de ciclo (dato viejo) conserva su estado actual entre las opciones
  return options.includes(q.status as QuotationStatus) ? options : [q.status as QuotationStatus, ...options];
}

/** Estados desde los que una cotización se convierte en pedido */
export const CONVERTIBLE_STATUSES: QuotationStatus[] = ['BORRADOR', 'ENVIADA', 'ACEPTADA', 'POR_APROBAR'];

/** Por qué una cotización aún no se puede convertir en pedido; null si sí se puede. */
export function conversionProblem(q: { status: string; cutsEstimated: boolean }): string | null {
  if (!CONVERTIBLE_STATUSES.includes(q.status as QuotationStatus)) {
    switch (q.status) {
      case 'SOLICITUD':
        return 'Es una solicitud del portal: confírmala cambiando su estado antes de generar el pedido';
      case 'RECHAZADA':
        return 'El cliente rechazó esta cotización: cambia su estado antes de generar el pedido';
      case 'CANCELADA':
        return 'Esta cotización está cancelada: cambia su estado antes de generar el pedido';
      default:
        return 'Este documento ya es un pedido';
    }
  }
  if (q.cutsEstimated) {
    return 'La solicitud tiene cortes estimados: captura las pasadas de sierra reales antes de generar el pedido';
  }
  return null;
}

/** Soltar una tarjeta en una columna: a «En Producción» sin código de pedido se convierte en
 *  pedido; a cualquier otra columna es un cambio de estado. Devuelve por qué no se puede. */
export function dropProblem(
  q: { orderCode: string | null; source: string; status: string; cutsEstimated: boolean },
  target: QuotationStatus
): string | null {
  if (target === q.status) return null;
  if (target === 'PRODUCCION' && !q.orderCode) return conversionProblem(q);
  return statusChangeProblem(q, target);
}

/** Estados en los que un documento se abre en el editor (los pedidos crean una revisión) */
export const EDITABLE_STATUSES: QuotationStatus[] = [
  'SOLICITUD',
  'BORRADOR',
  'ENVIADA',
  'ACEPTADA',
  'PRODUCCION',
  'TERMINADO',
];

/** Se puede editar: cotizaciones en curso y pedidos en taller. Un proyecto de distribuidor que
 *  aún no es pedido se corrige desde su portal. */
export function isEditable(q: { orderCode: string | null; source: string; status: string }): boolean {
  if (q.source === 'DISTRIBUIDOR' && !q.orderCode) return false;
  return EDITABLE_STATUSES.includes(q.status as QuotationStatus);
}

/** Una entrega ya vencida: la fecha estimada pasó (por días completos) y el documento sigue abierto */
export function isDeliveryOverdue(
  estimatedDeliveryAt: string | null | undefined,
  status: string,
  now: Date = new Date()
): boolean {
  if (!estimatedDeliveryAt || status === 'ENTREGADA' || status === 'CANCELADA') return false;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return new Date(estimatedDeliveryAt).getTime() < startOfToday;
}
