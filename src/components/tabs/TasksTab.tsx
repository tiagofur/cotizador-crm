'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Calendar,
  Check,
  CheckSquare,
  FileText,
  MessageSquareText,
  Plus,
  Search,
  Send,
  User,
} from 'lucide-react';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
  TASK_VIEWS,
  TASK_VIEW_LABELS,
  matchesTaskView,
  type TaskDTO,
  type TaskPersonDTO,
  type TaskSummaryDTO,
  type TaskView,
} from '@/lib/tasks';
import {
  TaskPriorityBadge,
  TaskTypeBadge,
  formatTaskDue,
  isTaskOverdue,
  quickRescheduleOptions,
} from '@/components/tasks/task-ui';
import { SendToCrmDialog } from '@/components/tasks/send-to-crm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

export default function TasksTab({ onNavigate }: TabProps) {
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';
  const openCreateTask = useAppStore((s) => s.openCreateTask);
  const openTaskDetail = useAppStore((s) => s.openTaskDetail);
  const tasksVersion = useAppStore((s) => s.tasksVersion);
  const bumpTasksVersion = useAppStore((s) => s.bumpTasksVersion);
  const fetchClients = useAppStore((s) => s.fetchClients);

  const [view, setView] = useState<TaskView>('hoy');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [priorityFilter, setPriorityFilter] = useState('ALL');
  const [assigneeFilter, setAssigneeFilter] = useState('ALL');

  const [allTasks, setAllTasks] = useState<TaskDTO[]>([]);
  const [people, setPeople] = useState<TaskPersonDTO[]>([]);
  const [summary, setSummary] = useState<TaskSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [crmTask, setCrmTask] = useState<TaskDTO | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const scope = isAdmin && assigneeFilter === 'ALL' ? 'all' : 'mine';
      const [tasksRes, sumRes] = await Promise.all([
        fetch('/api/tasks', { cache: 'no-store' }),
        fetch(`/api/tasks/summary?scope=${scope}`, { cache: 'no-store' }),
      ]);
      const tasksData = await tasksRes.json().catch(() => null);
      if (tasksRes.ok && Array.isArray(tasksData?.tasks)) {
        setAllTasks(tasksData.tasks);
      }
      const sumData = await sumRes.json().catch(() => null);
      if (sumRes.ok && sumData) setSummary(sumData);
    } catch {
      toast.error('No se pudieron cargar las tareas');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, assigneeFilter]);

  useEffect(() => {
    void load();
  }, [load, tasksVersion]);

  useEffect(() => {
    if (!isAdmin) return;
    fetch('/api/tasks/people', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.people)) setPeople(d.people);
      })
      .catch(() => {});
  }, [isAdmin]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTasks.filter((t) => {
      if (!matchesTaskView(t, view)) return false;
      if (typeFilter !== 'ALL' && t.type !== typeFilter) return false;
      if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) return false;
      if (isAdmin && assigneeFilter !== 'ALL' && t.assigneeId !== assigneeFilter) return false;
      if (q) {
        const hay = [
          t.title,
          t.description,
          t.client?.name,
          t.client?.company,
          t.quotation?.folio,
          t.quotation?.orderCode,
          t.assigneeName,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allTasks, view, typeFilter, priorityFilter, isAdmin, assigneeFilter, search]);

  const countFor = (v: TaskView): number => {
    if (!summary) return 0;
    switch (v) {
      case 'vencidas':
        return summary.overdue;
      case 'hoy':
        return summary.today;
      case 'manana':
        return summary.tomorrow;
      case 'semana':
        return summary.week;
      case 'sin_fecha':
        return summary.unscheduled;
      case 'hechas':
        return summary.done;
      case 'todas':
        return summary.open + summary.done;
    }
  };

  const toggleDone = async (task: TaskDTO) => {
    const nextStatus = task.status === 'HECHA' ? 'PENDIENTE' : 'HECHA';
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar la tarea');
      bumpTasksVersion();

      if (nextStatus === 'HECHA') {
        toast.success(`Tarea completada: ${task.title}`, {
          action: {
            label: 'Deshacer',
            onClick: () => {
              void fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'PENDIENTE' }),
              }).then(() => bumpTasksVersion());
            },
          },
          description: task.clientId ? 'Puedes registrar el resultado en el CRM con el botón «CRM».' : undefined,
        });
        if (task.clientId && task.crmEntries.length === 0) {
          setCrmTask(data.task as TaskDTO);
        }
      } else {
        toast.info('Tarea reabierta');
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al actualizar tarea');
    }
  };

  const reschedule = async (task: TaskDTO, dueDate: string) => {
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dueDate }),
      });
      if (!res.ok) throw new Error();
      bumpTasksVersion();
      toast.success(`Reprogramada: ${formatTaskDue(dueDate, task.dueTime)}`);
    } catch {
      toast.error('No se pudo reprogramar la tarea');
    }
  };

  const toggleSubtask = async (task: TaskDTO, itemId: string, done: boolean) => {
    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(task.id)}/items/${encodeURIComponent(itemId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ done }),
        }
      );
      if (!res.ok) throw new Error();
      bumpTasksVersion();
    } catch {
      toast.error('No se pudo actualizar la subtarea');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Tareas</h2>
          <p className="text-sm text-stone-500">
            Seguimiento diario con subtareas, notas internas y puente opcional al CRM.
          </p>
        </div>
        <Button
          onClick={() => openCreateTask()}
          className="bg-brand-600 text-white hover:bg-brand-700 sm:w-auto"
        >
          <Plus className="h-4 w-4" aria-hidden />
          Nueva tarea
        </Button>
      </div>

      {/* Vistas */}
      <div className="flex flex-wrap gap-1.5">
        {TASK_VIEWS.map((v) => {
          const count = countFor(v);
          const active = view === v;
          return (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                active
                  ? 'border-brand-600 bg-brand-600 text-white'
                  : v === 'vencidas' && count > 0
                    ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                    : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
              )}
            >
              {TASK_VIEW_LABELS[v]}
              <span
                className={cn(
                  'rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums',
                  active ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-stone-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar tarea, cliente, folio…"
            className="pl-8 h-8 bg-white text-xs"
          />
        </div>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-[140px] h-8 bg-white text-xs">
            <SelectValue placeholder="Tipo" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">Todos los tipos</SelectItem>
            {TASK_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {TASK_TYPE_LABELS[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={priorityFilter} onValueChange={setPriorityFilter}>
          <SelectTrigger className="w-[140px] h-8 bg-white text-xs">
            <SelectValue placeholder="Prioridad" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">Todas</SelectItem>
            {TASK_PRIORITIES.map((p) => (
              <SelectItem key={p} value={p}>
                {TASK_PRIORITY_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isAdmin && people.length > 0 && (
          <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
            <SelectTrigger className="w-[160px] h-8 bg-white text-xs">
              <SelectValue placeholder="Responsable" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Todo el equipo</SelectItem>
              {people.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {/* Lista */}
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-stone-200 bg-white py-12 text-center text-sm text-stone-500">
          <CheckSquare className="mx-auto mb-2 h-6 w-6 text-stone-300" aria-hidden />
          No hay tareas en «{TASK_VIEW_LABELS[view]}».
        </div>
      ) : (
        <ul className="space-y-2">
          {filtered.map((task) => {
            const overdue = isTaskOverdue(task.status, task.dueDate);
            const doneCount = task.items.filter((i) => i.done).length;
            return (
              <li
                key={task.id}
                className={cn(
                  'rounded-xl border bg-white p-3 shadow-xs transition-colors',
                  overdue ? 'border-rose-200 bg-rose-50/20' : 'border-stone-200'
                )}
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => void toggleDone(task)}
                    aria-label={task.status === 'HECHA' ? 'Reabrir tarea' : 'Completar tarea'}
                    className={cn(
                      'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors',
                      task.status === 'HECHA'
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-stone-300 bg-white hover:border-brand-600'
                    )}
                  >
                    {task.status === 'HECHA' && <Check className="h-3.5 w-3.5" />}
                  </button>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openTaskDetail(task.id)}
                        className={cn(
                          'text-left text-sm font-semibold hover:underline',
                          task.status === 'HECHA' ? 'line-through text-stone-400' : 'text-stone-900'
                        )}
                      >
                        {task.title}
                      </button>
                      <TaskPriorityBadge priority={task.priority} />
                      <TaskTypeBadge type={task.type} />
                      {task.autoKey && (
                        <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-1.5 py-px text-[10px] font-medium text-indigo-700">
                          Auto
                        </span>
                      )}
                      {task.notesCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-700">
                          <MessageSquareText className="h-3 w-3" /> {task.notesCount}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-500">
                      <span className={cn('inline-flex items-center gap-1 font-medium', overdue && 'text-rose-600')}>
                        <Calendar className="h-3 w-3" />
                        {formatTaskDue(task.dueDate, task.dueTime)}
                        {overdue && ' · vencida'}
                      </span>
                      {task.assigneeName && (
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3 w-3" />
                          {task.assigneeName}
                        </span>
                      )}
                      {task.client && (
                        <button
                          type="button"
                          onClick={() => onNavigate?.('clientes', { cli: task.client!.id })}
                          className="text-amber-700 hover:underline font-medium"
                        >
                          {task.client.company || task.client.name}
                        </button>
                      )}
                      {task.quotation && (
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate?.('cotizaciones', {
                              cot: task.quotation!.orderCode ?? task.quotation!.folio,
                            })
                          }
                          className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                        >
                          <FileText className="h-3 w-3" />
                          {task.quotation.orderCode ?? task.quotation.folio}
                        </button>
                      )}
                      {task.items.length > 0 && (
                        <span className="text-stone-400">
                          Subtareas: {doneCount}/{task.items.length}
                        </span>
                      )}
                    </div>

                    {task.items.length > 0 && (
                      <ul className="flex flex-wrap gap-1.5 pt-1">
                        {task.items.map((it) => (
                          <li key={it.id}>
                            <button
                              type="button"
                              onClick={() => void toggleSubtask(task, it.id, !it.done)}
                              className={cn(
                                'inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]',
                                it.done
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 line-through'
                                  : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                              )}
                            >
                              {it.done && <Check className="h-2.5 w-2.5" />}
                              {it.text}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1 shrink-0">
                    {task.status !== 'HECHA' &&
                      quickRescheduleOptions().map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => void reschedule(task, opt.date)}
                          className="hidden sm:inline-flex rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-600 hover:bg-stone-100"
                        >
                          {opt.label}
                        </button>
                      ))}
                    {task.clientId && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px] border-amber-200 text-amber-800 hover:bg-amber-50"
                        onClick={() => setCrmTask(task)}
                      >
                        <Send className="h-3 w-3" />
                        CRM
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <SendToCrmDialog
        task={crmTask}
        onClose={() => setCrmTask(null)}
        onSaved={() => {
          bumpTasksVersion();
          void fetchClients();
        }}
      />
    </div>
  );
}
