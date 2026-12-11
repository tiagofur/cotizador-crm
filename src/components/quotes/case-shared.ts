/* Tipos y estilos compartidos por el panel del pedido, el cuadro del caso y la pestaña Posventa.
   Los datos vienen del servidor; ver docs/GARANTIAS.md. */
import type { CaseStatus, CoverageInfo, CoverageStatus } from '@/lib/warranty';

export interface CaseView {
  id: string;
  quotationId: string;
  folio: string;
  number: number;
  status: CaseStatus;
  orderRev: number;
  lineKey: string;
  lineLabel: string;
  qty: number;
  problem: string;
  reportedMeasure: string | null;
  occurredAt: string;
  diagnosis: string | null;
  responsibility: string;
  responsibilityNote: string | null;
  scheduledFor: string | null;
  scheduleNote: string | null;
  resolution: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  coverage: CoverageInfo;
  internalCostTotal: number;
  delivery: { id: string; deliveredAt: string; mode: string; receiverName: string | null; installation: boolean };
  quotation: { id: string; orderCode: string | null; clientName: string; clientId: string | null; kind: string };
  evidence: { id: string; kind: string; reference: string | null; description: string | null; byName: string | null; createdAt: string }[];
  events: { id: string; type: string; fromStatus: string | null; toStatus: string | null; note: string | null; byName: string | null; createdAt: string }[];
  works: { id: string; kind: string; qty: number; internalCost: number | null; note: string | null; voidedAt: string | null; voidReason: string | null; createdAt: string }[];
}

export const CASE_STATUS_STYLE: Record<CaseStatus, string> = {
  ABIERTO: 'bg-amber-100 text-amber-800 border-amber-300',
  PROGRAMADO: 'bg-sky-100 text-sky-800 border-sky-300',
  RESUELTO: 'bg-emerald-100 text-emerald-800 border-emerald-300',
};

export const COVERAGE_STYLE: Record<CoverageStatus, string> = {
  PENDIENTE: 'bg-amber-50 text-amber-900 border-amber-300',
  SIN_PLAZO: 'bg-amber-50 text-amber-900 border-amber-300',
  INICIO_NO_CALCULABLE: 'bg-amber-50 text-amber-900 border-amber-300',
  EN_PLAZO: 'bg-emerald-50 text-emerald-900 border-emerald-300',
  FUERA_DE_PLAZO: 'bg-stone-100 text-stone-800 border-stone-300',
};

export const COVERAGE_SHORT: Record<CoverageStatus, string> = {
  PENDIENTE: 'Cobertura pendiente',
  SIN_PLAZO: 'Sin plazo definido',
  INICIO_NO_CALCULABLE: 'Vigencia no calculada',
  EN_PLAZO: 'Dentro del plazo',
  FUERA_DE_PLAZO: 'Fuera del plazo',
};

export const todayInput = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random());

/** Llamada JSON al servidor: devuelve el resultado o el mensaje de error listo para mostrar */
export async function callApi<T = unknown>(method: string, url: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: data?.error ?? 'No se pudo completar la acción' };
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, error: 'No se pudo conectar con el servidor' };
  }
}
