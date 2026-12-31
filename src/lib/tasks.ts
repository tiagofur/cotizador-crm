import { businessParts, isDateOnlyInstant } from '@/lib/business-time';

export const TASK_TYPES = [
  'GENERAL',
  'SEGUIMIENTO',
  'LLAMADA',
  'VISITA',
  'PRODUCCION',
  'ENTREGA',
  'COBRANZA',
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  GENERAL: 'General',
  SEGUIMIENTO: 'Seguimiento',
  LLAMADA: 'Llamada',
  VISITA: 'Visita',
  PRODUCCION: 'Producción',
  ENTREGA: 'Entrega',
  COBRANZA: 'Cobranza',
};

export const TASK_PRIORITIES = ['BAJA', 'MEDIA', 'ALTA', 'URGENTE'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  BAJA: 'Baja',
  MEDIA: 'Media',
  ALTA: 'Alta',
  URGENTE: 'Urgente',
};

export const TASK_STATUSES = ['PENDIENTE', 'EN_PROGRESO', 'HECHA', 'CANCELADA'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  PENDIENTE: 'Pendiente',
  EN_PROGRESO: 'En progreso',
  HECHA: 'Hecha',
  CANCELADA: 'Cancelada',
};

export const TASK_VIEWS = [
  'vencidas',
  'hoy',
  'manana',
  'semana',
  'sin_fecha',
  'hechas',
  'todas',
] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

export const TASK_VIEW_LABELS: Record<TaskView, string> = {
  vencidas: 'Vencidas',
  hoy: 'Hoy',
  manana: 'Mañana',
  semana: 'Esta semana',
  sin_fecha: 'Sin fecha',
  hechas: 'Hechas',
  todas: 'Todas',
};

export interface TaskItemDTO {
  id: string;
  taskId: string;
  text: string;
  done: boolean;
  order: number;
}

export interface TaskCrmEntryDTO {
  id: string;
  taskId: string;
  kind: string;
  interactionId: string | null;
  createdById: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface TaskDTO {
  id: string;
  title: string;
  description: string | null;
  type: TaskType;
  priority: TaskPriority;
  status: TaskStatus;
  dueDate: string | null;
  dueTime: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  createdById: string | null;
  createdByName: string | null;
  clientId: string | null;
  client?: {
    id: string;
    name: string;
    company: string | null;
    nextFollowUpAt: string | null;
  } | null;
  quotationId: string | null;
  quotation?: {
    id: string;
    folio: string;
    orderCode: string | null;
    clientName: string;
  } | null;
  autoKey: string | null;
  closedBy: 'USER' | 'AUTO' | null;
  completedAt: string | null;
  items: TaskItemDTO[];
  crmEntries: TaskCrmEntryDTO[];
  notesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskPersonDTO {
  id: string;
  name: string;
  role: 'ADMIN' | 'TIENDA';
}

export interface TaskSummaryDTO {
  overdue: number;
  today: number;
  tomorrow: number;
  week: number;
  unscheduled: number;
  open: number;
  done: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function todayIsoDate(now = new Date()): string {
  const p = businessParts(now);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Converts a Date instant into a YYYY-MM-DD business day (respecting date-only UTC instants). */
export function dateToIsoDay(d: Date): string {
  if (isDateOnlyInstant(d)) {
    return d.toISOString().slice(0, 10);
  }
  const p = businessParts(d);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function nextMondayIso(now = new Date()): string {
  const today = todayIsoDate(now);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today)!;
  const dow = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay(); // 0=Sun
  const delta = dow === 0 ? 1 : 8 - dow;
  return addDaysIso(today, delta);
}

export function isValidDueDate(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const v = raw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const check = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return !Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === v;
}

export function isValidDueTime(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

export function isTaskOpen(status: string): boolean {
  return status === 'PENDIENTE' || status === 'EN_PROGRESO';
}

export function matchesTaskView(
  task: { status: string; dueDate: string | null },
  view: TaskView,
  today = todayIsoDate()
): boolean {
  const open = isTaskOpen(task.status);
  switch (view) {
    case 'vencidas':
      return open && task.dueDate !== null && task.dueDate < today;
    case 'hoy':
      return open && task.dueDate === today;
    case 'manana':
      return open && task.dueDate === addDaysIso(today, 1);
    case 'semana':
      return open && task.dueDate !== null && task.dueDate >= today && task.dueDate <= addDaysIso(today, 7);
    case 'sin_fecha':
      return open && !task.dueDate;
    case 'hechas':
      return task.status === 'HECHA';
    case 'todas':
      return task.status !== 'CANCELADA';
  }
}

export function canAccessTask(
  task: { assigneeId: string | null; createdById: string | null },
  user: { id: string; role: string } | null
): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'TIENDA') {
    return task.assigneeId === user.id || task.createdById === user.id;
  }
  return false;
}

export const TASK_PRIORITY_RANK: Record<TaskPriority, number> = {
  URGENTE: 0,
  ALTA: 1,
  MEDIA: 2,
  BAJA: 3,
};
