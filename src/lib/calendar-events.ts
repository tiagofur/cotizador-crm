/* Shared types, presets, metadata, date helpers, and localStorage prefs
   for the unified derived Calendar (#61). Pure module safe for client & server. */

export const CALENDAR_EVENT_KINDS = [
  'TAREA',
  'SEGUIMIENTO',
  'COTIZACION_VENCE',
  'PEDIDO_ENTRADA',
  'ENTREGA_COMPROMISO',
  'VENCIMIENTO_PAGO',
  'PAGO',
  'ENTREGA_REALIZADA',
  'INSTALACION',
  'LEVANTAMIENTO',
  'COMPRA',
  'POSVENTA',
] as const;

export type CalendarEventKind = (typeof CALENDAR_EVENT_KINDS)[number];

export const CALENDAR_EVENT_LABELS: Record<CalendarEventKind, string> = {
  TAREA: 'Tarea',
  SEGUIMIENTO: 'Seguimiento',
  COTIZACION_VENCE: 'Cotización vence',
  PEDIDO_ENTRADA: 'Entrada pedido',
  ENTREGA_COMPROMISO: 'Entrega compromiso',
  VENCIMIENTO_PAGO: 'Vencimiento pago',
  PAGO: 'Cobro recibido',
  ENTREGA_REALIZADA: 'Entrega realizada',
  INSTALACION: 'Instalación',
  LEVANTAMIENTO: 'Levantamiento',
  COMPRA: 'Compra a proveedor',
  POSVENTA: 'Posventa',
};

export interface CalendarEventMeta {
  label: string;
  chipLabel: string;
  badgeCls: string;
  pillCls: string;
  dotCls: string;
}

export const CALENDAR_EVENT_META: Record<CalendarEventKind, CalendarEventMeta> = {
  TAREA: {
    label: 'Tarea',
    chipLabel: 'Tareas',
    badgeCls: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    pillCls: 'bg-indigo-100 text-indigo-900 border-indigo-200',
    dotCls: 'bg-indigo-500',
  },
  SEGUIMIENTO: {
    label: 'Seguimiento',
    chipLabel: 'Seguimientos',
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
    pillCls: 'bg-amber-100 text-amber-900 border-amber-200',
    dotCls: 'bg-amber-500',
  },
  COTIZACION_VENCE: {
    label: 'Cotización vence',
    chipLabel: 'Cotiz. vencen',
    badgeCls: 'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200',
    pillCls: 'bg-fuchsia-100 text-fuchsia-900 border-fuchsia-200',
    dotCls: 'bg-fuchsia-500',
  },
  PEDIDO_ENTRADA: {
    label: 'Entrada pedido',
    chipLabel: 'Entradas',
    badgeCls: 'bg-orange-50 text-orange-800 border-orange-200',
    pillCls: 'bg-orange-100 text-orange-900 border-orange-200',
    dotCls: 'bg-orange-500',
  },
  ENTREGA_COMPROMISO: {
    label: 'Entrega compromiso',
    chipLabel: 'Compromisos',
    badgeCls: 'bg-sky-50 text-sky-800 border-sky-200',
    pillCls: 'bg-sky-100 text-sky-900 border-sky-200',
    dotCls: 'bg-sky-500',
  },
  VENCIMIENTO_PAGO: {
    label: 'Vencimiento pago',
    chipLabel: 'Vencimientos',
    badgeCls: 'bg-red-50 text-red-800 border-red-200',
    pillCls: 'bg-red-100 text-red-900 border-red-200',
    dotCls: 'bg-red-500',
  },
  PAGO: {
    label: 'Cobro recibido',
    chipLabel: 'Cobros',
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    pillCls: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    dotCls: 'bg-emerald-500',
  },
  ENTREGA_REALIZADA: {
    label: 'Entrega realizada',
    chipLabel: 'Entregadas',
    badgeCls: 'bg-teal-50 text-teal-800 border-teal-200',
    pillCls: 'bg-teal-100 text-teal-900 border-teal-200',
    dotCls: 'bg-teal-500',
  },
  INSTALACION: {
    label: 'Instalación',
    chipLabel: 'Instalaciones',
    badgeCls: 'bg-violet-50 text-violet-800 border-violet-200',
    pillCls: 'bg-violet-100 text-violet-900 border-violet-200',
    dotCls: 'bg-violet-600',
  },
  LEVANTAMIENTO: {
    label: 'Levantamiento',
    chipLabel: 'Levantamientos',
    badgeCls: 'bg-cyan-50 text-cyan-800 border-cyan-200',
    pillCls: 'bg-cyan-100 text-cyan-900 border-cyan-200',
    dotCls: 'bg-cyan-600',
  },
  COMPRA: {
    label: 'Compra a proveedor',
    chipLabel: 'Compras',
    badgeCls: 'bg-emerald-50 text-emerald-900 border-emerald-300',
    pillCls: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    dotCls: 'bg-teal-600',
  },
  POSVENTA: {
    label: 'Posventa',
    chipLabel: 'Posventa',
    badgeCls: 'bg-rose-50 text-rose-800 border-rose-200',
    pillCls: 'bg-rose-100 text-rose-900 border-rose-200',
    dotCls: 'bg-rose-500',
  },
};

export type CalendarPresetKey = 'COMERCIAL' | 'COBROS_ENTREGAS' | 'TODO';

export const CALENDAR_PRESETS: Record<
  CalendarPresetKey,
  { label: string; kinds: CalendarEventKind[] }
> = {
  COMERCIAL: {
    label: 'Comercial',
    kinds: ['TAREA', 'SEGUIMIENTO', 'COTIZACION_VENCE', 'LEVANTAMIENTO'],
  },
  COBROS_ENTREGAS: {
    label: 'Cobros y entregas',
    kinds: [
      'PEDIDO_ENTRADA',
      'ENTREGA_COMPROMISO',
      'VENCIMIENTO_PAGO',
      'PAGO',
      'ENTREGA_REALIZADA',
      'INSTALACION',
      'COMPRA',
      'POSVENTA',
    ],
  },
  TODO: {
    label: 'Todo',
    kinds: [...CALENDAR_EVENT_KINDS],
  },
};

export interface CalendarEventDTO {
  id: string;
  kind: CalendarEventKind;
  /** Business day YYYY-MM-DD (America/Mexico_City) */
  date: string;
  time: string | null;
  title: string;
  subtitle: string;
  meta: string | null;
  overdue: boolean;
  completed: boolean;
  assigneeId: string | null;
  assigneeName: string | null;
  taskId: string | null;
  clientId: string | null;
  quotationId: string | null;
  quotationCode: string | null;
  caseId: string | null;
}

export interface CalendarResponseDTO {
  today: string;
  from: string;
  to: string;
  events: CalendarEventDTO[];
  overdue: CalendarEventDTO[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function utcDayToIso(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function daysBetweenIso(fromDay: string, toDay: string): number {
  const a = Date.parse(`${fromDay}T12:00:00Z`);
  const b = Date.parse(`${toDay}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/** Shifts a 1-indexed (year, month) tuple by delta months. */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const dt = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

/** Returns full Monday-to-Sunday grid covering the 1-indexed month. */
export function monthGridRange(year: number, month: number): { from: string; to: string; days: string[] } {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const last = new Date(Date.UTC(year, month, 0));

  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const startDow = (first.getUTCDay() + 6) % 7;
  const endDow = (last.getUTCDay() + 6) % 7;

  const gridStart = new Date(first);
  gridStart.setUTCDate(first.getUTCDate() - startDow);

  const gridEnd = new Date(last);
  gridEnd.setUTCDate(last.getUTCDate() + (6 - endDow));

  const days: string[] = [];
  const cursor = new Date(gridStart);
  while (cursor <= gridEnd) {
    days.push(utcDayToIso(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return {
    from: days[0],
    to: days[days.length - 1],
    days,
  };
}

const MONTH_FMT = new Intl.DateTimeFormat('es-MX', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatMonthTitle(year: number, month: number): string {
  const raw = MONTH_FMT.format(new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)));
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : `${year}-${pad2(month)}`;
}

const DAY_HEADING_FMT = new Intl.DateTimeFormat('es-MX', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

export function formatDayHeading(isoDay: string): string {
  const dt = new Date(`${isoDay}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDay;
  const raw = DAY_HEADING_FMT.format(dt);
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : isoDay;
}

export const CALENDAR_FILTERS_STORAGE_KEY = 'nahu.calendar.filters.v1';

export interface CalendarFilterPrefs {
  kinds: CalendarEventKind[];
  assigneeId: string;
  view: 'mes' | 'agenda';
}

const DEFAULT_PREFS: CalendarFilterPrefs = {
  kinds: [...CALENDAR_EVENT_KINDS],
  assigneeId: 'ALL',
  view: 'mes',
};

export function loadCalendarFilterPrefs(): CalendarFilterPrefs {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(CALENDAR_FILTERS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<CalendarFilterPrefs>;
    const validSet = new Set<string>(CALENDAR_EVENT_KINDS);
    const kinds = Array.isArray(parsed.kinds)
      ? parsed.kinds.filter((k): k is CalendarEventKind => typeof k === 'string' && validSet.has(k))
      : [...CALENDAR_EVENT_KINDS];
    const assigneeId = typeof parsed.assigneeId === 'string' && parsed.assigneeId.trim() ? parsed.assigneeId : 'ALL';
    const view = parsed.view === 'agenda' ? 'agenda' : 'mes';
    return { kinds, assigneeId, view };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveCalendarFilterPrefs(prefs: CalendarFilterPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CALENDAR_FILTERS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}
