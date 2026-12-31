/* ============================================================
 * Fechas en la hora del negocio (America/Mexico_City), puro.
 *
 * El servidor de producción corre en UTC: `getFullYear()`, `getMonth()` o
 * `toLocaleDateString()` sin zona dan el día siguiente a partir de las 6 p. m.
 * de México. Todo cálculo de día, mes o año del negocio pasa por aquí.
 *
 * Convención para fechas sin hora (<input type="date">): se guardan a
 * mediodía UTC, que es el mismo día calendario en todo México. Los registros
 * viejos a medianoche UTC exacta también se leen como «solo fecha».
 * ============================================================ */
/** Zona horaria del negocio (Nahú Cocinas, México). */
export const BUSINESS_TIME_ZONE = 'America/Mexico_City';

export interface BusinessParts {
  year: number;
  /** 1 a 12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const PARTS_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Año, mes, día y hora de un instante vistos en México. */
export function businessParts(d: Date): BusinessParts {
  const parts = PARTS_FMT.formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Instante de una fecha y hora de México. `month` va de 1 a 12 y admite desbordes (0 = diciembre anterior). */
export function businessInstant(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetAt = (ms: number) => {
    const p = businessParts(new Date(ms));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  // Segunda pasada: el desfase se mide en el instante real (cambios de horario históricos)
  const guess = wall - offsetAt(wall);
  return new Date(wall - offsetAt(guess));
}

/** true si el valor guardado es una fecha sin hora (medianoche UTC exacta, registros viejos). */
export function isDateOnlyInstant(d: Date): boolean {
  return d.getTime() % 86_400_000 === 0;
}

/** Fecha legible en es-MX según el día de México, sin importar la zona del servidor o del navegador. */
export function formatBusinessDate(
  d: Date,
  options: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric' }
): string {
  return d.toLocaleDateString('es-MX', { ...options, timeZone: isDateOnlyInstant(d) ? 'UTC' : BUSINESS_TIME_ZONE });
}

/**
 * Interpreta una fecha capturada:
 * - `AAAA-MM-DD` → mediodía UTC (mismo día en México)
 * - `AAAA-MM-DDTHH:MM[:SS]` sin zona → esa hora en México
 * - con zona (`Z` o `±HH:MM`) → el instante indicado
 * Devuelve null si no es válida.
 */
export function parseBusinessDate(value: string): Date | null {
  const v = value.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(v);
  if (!m) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const noon = new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00Z`);
  // 2026-02-30 no existe: Date lo recorre a marzo en lugar de rechazarlo
  if (Number.isNaN(noon.getTime()) || noon.getUTCDate() !== day) return null;
  if (m[4] === undefined) return noon;
  const [hour, minute, second] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  return businessInstant(year, month, day, hour, minute, second);
}
