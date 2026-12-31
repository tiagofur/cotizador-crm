/* Garantías e incidencias posventa: constantes, validación y lectura de la cobertura. Lo usan el
   servidor (validar y responder) y la pantalla (mostrar), así ambos cuadran. Ver docs/GARANTIAS.md.

   Principio: el sistema no inventa política. Sin una política confirmada por el propietario la cobertura
   queda «pendiente de configurar»; con ella, el sistema solo informa. La responsabilidad y la
   resolución son decisiones humanas. */

import { todayDay } from '@/lib/payments';

export const WARRANTY_KINDS = ['COCINA', 'MAQUILA'] as const;
export type WarrantyKind = (typeof WARRANTY_KINDS)[number];
export const WARRANTY_KIND_LABELS: Record<WarrantyKind, string> = { COCINA: 'Muebles', MAQUILA: 'Maquila' };

export const START_EVENTS = ['ENTREGA', 'OTRO'] as const;
export type StartEvent = (typeof START_EVENTS)[number];
export const START_EVENT_LABELS: Record<StartEvent, string> = {
  ENTREGA: 'La entrega',
  OTRO: 'Otro (se describe en las condiciones)',
};

export const CASE_STATUSES = ['ABIERTO', 'PROGRAMADO', 'RESUELTO'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CASE_STATUS_LABELS: Record<CaseStatus, string> = {
  ABIERTO: 'Abierto',
  PROGRAMADO: 'Programado',
  RESUELTO: 'Resuelto',
};

export const RESPONSIBILITIES = ['PENDIENTE', 'TALLER', 'CLIENTE', 'TERCERO', 'NO_DETERMINADA'] as const;
export type Responsibility = (typeof RESPONSIBILITIES)[number];
export const RESPONSIBILITY_LABELS: Record<Responsibility, string> = {
  PENDIENTE: 'Por determinar',
  TALLER: 'Taller',
  CLIENTE: 'Cliente',
  TERCERO: 'Tercero (transporte, instalación, otro)',
  NO_DETERMINADA: 'No se pudo determinar',
};

export const RESOLUTIONS = ['REPOSICION', 'REPARACION', 'SIN_ACCION', 'COBRABLE'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];
export const RESOLUTION_LABELS: Record<Resolution, string> = {
  REPOSICION: 'Reposición sin costo',
  REPARACION: 'Reparación',
  SIN_ACCION: 'Sin acción',
  COBRABLE: 'Trabajo cobrable (requiere una oferta aparte)',
};
/** Las que generan un trabajo correctivo con costo interno */
export const CORRECTIVE_RESOLUTIONS: readonly Resolution[] = ['REPOSICION', 'REPARACION'];

export const EVIDENCE_KINDS = ['FOTO', 'MEDIDA', 'DOCUMENTO', 'NOTA'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  FOTO: 'Foto',
  MEDIDA: 'Medida',
  DOCUMENTO: 'Documento',
  NOTA: 'Nota',
};

export const CASE_EVENT_LABELS: Record<string, string> = {
  APERTURA: 'Caso abierto',
  DIAGNOSTICO: 'Diagnóstico',
  PROGRAMACION: 'Programación',
  EVIDENCIA: 'Evidencia',
  RESOLUCION: 'Resolución',
  REAPERTURA: 'Reapertura',
};

export const MAX_CASE_QTY = 100_000;
export const MAX_TERM_DAYS = 3650;
export const MAX_INTERNAL_COST = 10_000_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const has = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** Texto opcional con tope; devuelve un mensaje si se pasa */
function optionalText(v: unknown, label: string, max: number): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') return `${label} no es válido`;
  if (v.trim().length > max) return `${label} no puede pasar de ${max} caracteres`;
  return null;
}

/** Nueva versión de la política de cobertura */
export function policyInputProblem(b: unknown): string | null {
  if (!isObj(b)) return 'Cuerpo de la solicitud inválido';
  if (!has(WARRANTY_KINDS, b.kind)) return 'El tipo de trabajo debe ser COCINA o MAQUILA';
  if (!text(b.coveredObject)) return 'Indica qué objeto cubre la política';
  if (text(b.coveredObject).length > 300) return 'El objeto cubierto no puede pasar de 300 caracteres';
  if (!has(START_EVENTS, b.startEvent)) return 'El evento de inicio debe ser ENTREGA u OTRO';
  if (b.termDays !== undefined && b.termDays !== null) {
    if (typeof b.termDays !== 'number' || !Number.isInteger(b.termDays) || b.termDays < 1 || b.termDays > MAX_TERM_DAYS) {
      return `El plazo debe ser un número entero de días entre 1 y ${MAX_TERM_DAYS}, o quedar sin definir`;
    }
  }
  if (!text(b.source)) return 'Indica quién o qué confirmó esta política';
  if (text(b.source).length > 200) return 'La fuente no puede pasar de 200 caracteres';
  if (b.startEvent === 'OTRO' && !text(b.conditions)) return 'Si el evento de inicio es otro, descríbelo en las condiciones';
  return optionalText(b.conditions, 'Las condiciones', 1000) ?? optionalText(b.exclusions, 'Las exclusiones', 1000);
}

/** Apertura de un caso. La entrega y la pieza se validan contra la base en el servidor */
export function caseOpenProblem(b: unknown): string | null {
  if (!isObj(b)) return 'Cuerpo de la solicitud inválido';
  if (!text(b.deliveryId)) return 'Elige la entrega de origen';
  if (!text(b.lineKey)) return 'Elige la pieza o mueble';
  if (typeof b.qty !== 'number' || !Number.isInteger(b.qty) || b.qty < 1 || b.qty > MAX_CASE_QTY) {
    return `La cantidad afectada debe ser un entero entre 1 y ${MAX_CASE_QTY}`;
  }
  if (!text(b.problem)) return 'Describe el problema';
  if (text(b.problem).length > 1000) return 'El problema no puede pasar de 1000 caracteres';
  return optionalText(b.reportedMeasure, 'La medida reportada', 200);
}

export type CaseAction = 'update' | 'schedule' | 'evidence' | 'resolve' | 'reopen';
export const CASE_ACTIONS: readonly CaseAction[] = ['update', 'schedule', 'evidence', 'resolve', 'reopen'];

/** Acción sobre un caso existente */
export function caseActionProblem(b: unknown): string | null {
  if (!isObj(b)) return 'Cuerpo de la solicitud inválido';
  if (!has(CASE_ACTIONS, b.action)) return 'Acción no reconocida';
  switch (b.action) {
    case 'update': {
      if (b.diagnosis === undefined && b.responsibility === undefined && b.reportedMeasure === undefined) {
        return 'No hay nada que actualizar';
      }
      if (b.responsibility !== undefined && !has(RESPONSIBILITIES, b.responsibility)) return 'Responsabilidad no válida';
      return (
        optionalText(b.diagnosis, 'El diagnóstico', 1000) ??
        optionalText(b.responsibilityNote, 'La nota de responsabilidad', 500) ??
        optionalText(b.reportedMeasure, 'La medida reportada', 200)
      );
    }
    case 'schedule':
      if (!text(b.scheduledFor)) return 'Indica la fecha programada';
      return optionalText(b.note, 'La nota', 500);
    case 'evidence': {
      if (!has(EVIDENCE_KINDS, b.kind)) return 'Tipo de evidencia no válido';
      if (!text(b.reference) && !text(b.description)) return 'Indica una referencia o una descripción de la evidencia';
      return optionalText(b.reference, 'La referencia', 300) ?? optionalText(b.description, 'La descripción', 1000);
    }
    case 'resolve': {
      if (!has(RESOLUTIONS, b.resolution)) return 'Resolución no válida';
      if (!text(b.note)) return 'La nota de resolución es obligatoria';
      if (text(b.note).length > 1000) return 'La nota no puede pasar de 1000 caracteres';
      if (b.qty !== undefined && (typeof b.qty !== 'number' || !Number.isInteger(b.qty) || b.qty < 1 || b.qty > MAX_CASE_QTY)) {
        return 'La cantidad del trabajo no es válida';
      }
      if (b.internalCost !== undefined && b.internalCost !== null) {
        if (typeof b.internalCost !== 'number' || !Number.isFinite(b.internalCost) || b.internalCost < 0 || b.internalCost > MAX_INTERNAL_COST) {
          return 'El costo interno debe ser un importe de cero en adelante';
        }
      }
      return null;
    }
    case 'reopen':
      if (!text(b.reason)) return 'El motivo de la reapertura es obligatorio';
      return optionalText(b.reason, 'El motivo', 500);
  }
  return null;
}

/* ---------- Cobertura ---------- */

export interface PolicyLike {
  version: number;
  startEvent: string;
  termDays: number | null;
}

export type CoverageStatus = 'PENDIENTE' | 'SIN_PLAZO' | 'INICIO_NO_CALCULABLE' | 'EN_PLAZO' | 'FUERA_DE_PLAZO';

export interface CoverageInfo {
  status: CoverageStatus;
  message: string;
  termDays: number | null;
  /** Último día del plazo (aaaa-mm-dd); solo si hay plazo configurado y parte de la entrega */
  until: string | null;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Lectura informativa de la cobertura a partir de la política vigente al abrir. Nunca decide: la
 *  resolución del caso es de una persona. Sin política o sin plazo, no promete ni calcula vigencia. */
export function coverageFor(policy: PolicyLike | null, deliveredAt: Date | string, today: string = todayDay()): CoverageInfo {
  if (!policy) {
    return {
      status: 'PENDIENTE',
      message: 'Cobertura pendiente de configurar: el sistema no promete ni calcula vigencia. La decisión es manual.',
      termDays: null,
      until: null,
    };
  }
  if (policy.termDays === null) {
    return {
      status: 'SIN_PLAZO',
      message: `La política v${policy.version} no define plazo: no se calcula vigencia. La decisión es manual.`,
      termDays: null,
      until: null,
    };
  }
  if (policy.startEvent !== 'ENTREGA') {
    return {
      status: 'INICIO_NO_CALCULABLE',
      message: `La política v${policy.version} no parte de la entrega: no se calcula vigencia. La decisión es manual.`,
      termDays: policy.termDays,
      until: null,
    };
  }
  const start = typeof deliveredAt === 'string' ? new Date(deliveredAt) : deliveredAt;
  const until = dayOf(new Date(start.getTime() + policy.termDays * 24 * 60 * 60 * 1000));
  const inTerm = today <= until;
  return {
    status: inTerm ? 'EN_PLAZO' : 'FUERA_DE_PLAZO',
    message: inTerm
      ? `Dentro del plazo de ${policy.termDays} días de la política v${policy.version}, hasta el ${until}. Es informativo: la resolución es manual.`
      : `Pasó el plazo de ${policy.termDays} días de la política v${policy.version} (hasta el ${until}). Es informativo: la resolución es manual.`,
    termDays: policy.termDays,
    until,
  };
}
