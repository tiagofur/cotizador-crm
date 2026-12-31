'use client';

import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
  addDaysIso,
  nextMondayIso,
  todayIsoDate,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from '@/lib/tasks';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const PRIORITY_CLASSES: Record<TaskPriority, string> = {
  BAJA: 'border-stone-200 bg-stone-50 text-stone-600',
  MEDIA: 'border-sky-200 bg-sky-50 text-sky-700',
  ALTA: 'border-amber-300 bg-amber-50 text-amber-800',
  URGENTE: 'border-rose-300 bg-rose-100 text-rose-800',
};

const STATUS_CLASSES: Record<TaskStatus, string> = {
  PENDIENTE: 'border-stone-200 bg-white text-stone-700',
  EN_PROGRESO: 'border-amber-200 bg-amber-50 text-amber-800',
  HECHA: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  CANCELADA: 'border-stone-200 bg-stone-100 text-stone-500',
};

export function TaskPriorityBadge({ priority, className }: { priority: TaskPriority; className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn('text-[10px] font-semibold', PRIORITY_CLASSES[priority], className)}
    >
      {TASK_PRIORITY_LABELS[priority] ?? priority}
    </Badge>
  );
}

export function TaskTypeBadge({ type, className }: { type: TaskType; className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn('border-stone-200 bg-stone-50 text-[10px] text-stone-600', className)}
    >
      {TASK_TYPE_LABELS[type] ?? type}
    </Badge>
  );
}

export function TaskStatusBadge({ status, className }: { status: TaskStatus; className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn('text-[10px] font-medium', STATUS_CLASSES[status], className)}
    >
      {TASK_STATUS_LABELS[status] ?? status}
    </Badge>
  );
}

export function formatTaskDue(dueDate: string | null, dueTime: string | null): string {
  if (!dueDate) return 'Sin fecha';
  const today = todayIsoDate();
  const tomorrow = addDaysIso(today, 1);
  const base =
    dueDate === today
      ? 'Hoy'
      : dueDate === tomorrow
        ? 'Mañana'
        : dueDate.split('-').reverse().join('/');
  return dueTime ? `${base} · ${dueTime}` : base;
}

export function isTaskOverdue(status: string, dueDate: string | null): boolean {
  if (!dueDate) return false;
  if (status === 'HECHA' || status === 'CANCELADA') return false;
  return dueDate < todayIsoDate();
}

export function quickRescheduleOptions(): Array<{ label: string; date: string }> {
  const today = todayIsoDate();
  return [
    { label: 'Hoy', date: today },
    { label: 'Mañana', date: addDaysIso(today, 1) },
    { label: 'Próx. lunes', date: nextMondayIso() },
  ];
}
