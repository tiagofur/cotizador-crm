'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  LayoutList,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import { todayIsoDate, type TaskPersonDTO } from '@/lib/tasks';
import {
  CALENDAR_EVENT_KINDS,
  CALENDAR_EVENT_META,
  CALENDAR_PRESETS,
  daysBetweenIso,
  formatDayHeading,
  formatMonthTitle,
  loadCalendarFilterPrefs,
  monthGridRange,
  saveCalendarFilterPrefs,
  shiftMonth,
  type CalendarEventDTO,
  type CalendarEventKind,
  type CalendarPresetKey,
  type CalendarResponseDTO,
} from '@/lib/calendar-events';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

const WEEKDAYS_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const MAX_PILLS_PER_DAY = 3;

function sameKindSet(a: Set<CalendarEventKind>, b: CalendarEventKind[]): boolean {
  if (a.size !== b.length) return false;
  return b.every((k) => a.has(k));
}

export default function CalendarTab({ onNavigate }: TabProps) {
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';
  const openTaskDetail = useAppStore((s) => s.openTaskDetail);
  const openCreateTask = useAppStore((s) => s.openCreateTask);
  const tasksVersion = useAppStore((s) => s.tasksVersion);

  const initialToday = useMemo(() => todayIsoDate(), []);
  const [initY, initM] = useMemo(() => initialToday.split('-').map(Number), [initialToday]);

  const [year, setYear] = useState(initY);
  const [month, setMonth] = useState(initM);
  const [selectedDay, setSelectedDay] = useState(initialToday);
  const [view, setView] = useState<'mes' | 'agenda'>('mes');
  const [selectedKinds, setSelectedKinds] = useState<Set<CalendarEventKind>>(
    () => new Set(CALENDAR_EVENT_KINDS)
  );
  const [assigneeId, setAssigneeId] = useState('ALL');
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  const [overdueExpanded, setOverdueExpanded] = useState(false);
  const [data, setData] = useState<CalendarResponseDTO | null>(null);
  const [people, setPeople] = useState<TaskPersonDTO[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const prefs = loadCalendarFilterPrefs();
    setSelectedKinds(new Set(prefs.kinds));
    setAssigneeId(prefs.assigneeId);
    setView(prefs.view);
    setPrefsLoaded(true);
  }, []);

  useEffect(() => {
    if (!prefsLoaded) return;
    saveCalendarFilterPrefs({
      kinds: Array.from(selectedKinds),
      assigneeId,
      view,
    });
  }, [prefsLoaded, selectedKinds, assigneeId, view]);

  useEffect(() => {
    if (!isAdmin) return;
    fetch('/api/tasks/people', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.people)) setPeople(d.people);
      })
      .catch(() => {});
  }, [isAdmin]);

  const grid = useMemo(() => monthGridRange(year, month), [year, month]);

  const loadCalendar = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/calendar?from=${encodeURIComponent(grid.from)}&to=${encodeURIComponent(grid.to)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json().catch(() => null)) as CalendarResponseDTO | { error?: string } | null;
      if (!res.ok || !json || !('events' in json)) {
        throw new Error((json && 'error' in json && json.error) || 'No se pudo cargar el calendario');
      }
      setData(json);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al cargar el calendario');
    } finally {
      setLoading(false);
    }
  }, [grid.from, grid.to]);

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar, tasksVersion]);

  const today = data?.today ?? initialToday;
  const currentMonthPrefix = `${year}-${String(month).padStart(2, '0')}`;

  const matchesFilters = useCallback(
    (ev: CalendarEventDTO): boolean => {
      if (!selectedKinds.has(ev.kind)) return false;
      if (isAdmin && ev.kind === 'TAREA' && assigneeId !== 'ALL') {
        return ev.assigneeId === assigneeId;
      }
      return true;
    },
    [selectedKinds, isAdmin, assigneeId]
  );

  const visibleEvents = useMemo(
    () => (data?.events ?? []).filter(matchesFilters),
    [data, matchesFilters]
  );

  const visibleOverdue = useMemo(
    () => (data?.overdue ?? []).filter(matchesFilters),
    [data, matchesFilters]
  );

  const kindCounts = useMemo(() => {
    const counts: Record<CalendarEventKind, number> = {
      TAREA: 0,
      SEGUIMIENTO: 0,
      COTIZACION_VENCE: 0,
      PEDIDO_ENTRADA: 0,
      ENTREGA_COMPROMISO: 0,
      VENCIMIENTO_PAGO: 0,
      PAGO: 0,
      ENTREGA_REALIZADA: 0,
      INSTALACION: 0,
      LEVANTAMIENTO: 0,
      COMPRA: 0,
      POSVENTA: 0,
    };
    for (const ev of data?.events ?? []) {
      if (isAdmin && ev.kind === 'TAREA' && assigneeId !== 'ALL' && ev.assigneeId !== assigneeId) {
        continue;
      }
      counts[ev.kind] += 1;
    }
    return counts;
  }, [data, isAdmin, assigneeId]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEventDTO[]>();
    for (const ev of visibleEvents) {
      const list = map.get(ev.date);
      if (list) list.push(ev);
      else map.set(ev.date, [ev]);
    }
    return map;
  }, [visibleEvents]);

  const agendaGroups = useMemo(() => {
    const groups: { date: string; events: CalendarEventDTO[] }[] = [];
    for (const [date, events] of eventsByDay.entries()) {
      groups.push({ date, events });
    }
    groups.sort((a, b) => a.date.localeCompare(b.date));
    return groups;
  }, [eventsByDay]);

  const selectedDayEvents = useMemo(
    () => eventsByDay.get(selectedDay) ?? [],
    [eventsByDay, selectedDay]
  );

  const toggleKind = (kind: CalendarEventKind) => {
    setSelectedKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  const applyPreset = (preset: CalendarPresetKey) => {
    setSelectedKinds(new Set(CALENDAR_PRESETS[preset].kinds));
  };

  const handleGoToday = () => {
    const [y, m] = today.split('-').map(Number);
    setYear(y);
    setMonth(m);
    setSelectedDay(today);
  };

  const handleShiftMonth = (delta: number) => {
    const next = shiftMonth(year, month, delta);
    setYear(next.year);
    setMonth(next.month);
    setSelectedDay(`${next.year}-${String(next.month).padStart(2, '0')}-01`);
  };

  const handleEventClick = (ev: CalendarEventDTO) => {
    if (ev.taskId) {
      openTaskDetail(ev.taskId);
      return;
    }
    if (ev.quotationCode || ev.quotationId) {
      onNavigate?.('cotizaciones', { cot: ev.quotationCode ?? ev.quotationId });
      return;
    }
    if (ev.clientId) {
      onNavigate?.('clientes', { cli: ev.clientId });
    }
  };

  const renderEventRow = (ev: CalendarEventDTO) => {
    const meta = CALENDAR_EVENT_META[ev.kind];
    const lateDays = ev.overdue ? Math.max(1, daysBetweenIso(ev.date, today)) : 0;
    return (
      <button
        key={ev.id}
        type="button"
        onClick={() => handleEventClick(ev)}
        className={cn(
          'flex w-full items-start justify-between gap-3 rounded-lg border bg-white px-3 py-2 text-left transition-colors hover:bg-stone-50',
          ev.overdue ? 'border-rose-200 bg-rose-50/30 hover:bg-rose-50/60' : 'border-stone-200'
        )}
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-px text-[10px] font-medium',
                meta.badgeCls
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotCls)} aria-hidden />
              {meta.label}
            </span>
            {ev.overdue && (
              <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-100 px-1.5 py-px text-[10px] font-semibold text-rose-800">
                {lateDays} d atraso
              </span>
            )}
            {ev.completed && (
              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700">
                Completado
              </span>
            )}
            {ev.time && (
              <span className="text-[11px] font-medium tabular-nums text-stone-500">{ev.time}</span>
            )}
          </div>
          <p className={cn('text-sm font-semibold text-stone-900 truncate', ev.completed && 'text-stone-600')}>
            {ev.title}
          </p>
          <p className="text-xs text-stone-500 truncate">{ev.subtitle}</p>
        </div>
        <div className="shrink-0 text-right">
          {ev.meta && (
            <span className="text-xs font-medium text-stone-600 tabular-nums">{ev.meta}</span>
          )}
          <p className="text-[10px] text-stone-400 tabular-nums">{ev.date}</p>
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      {/* Encabezado */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Calendario</h2>
          <p className="text-sm text-stone-500">
            Vista unificada derivada de tareas, seguimiento comercial, pedidos, cobros, entregas y posventa.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5">
            <button
              type="button"
              onClick={() => setView('mes')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                view === 'mes' ? 'bg-brand-600 text-white' : 'text-stone-600 hover:bg-stone-50'
              )}
            >
              <CalendarDays className="h-3.5 w-3.5" aria-hidden />
              Mes
            </button>
            <button
              type="button"
              onClick={() => setView('agenda')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                view === 'agenda' ? 'bg-brand-600 text-white' : 'text-stone-600 hover:bg-stone-50'
              )}
            >
              <LayoutList className="h-3.5 w-3.5" aria-hidden />
              Agenda
            </button>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadCalendar()}
            disabled={loading}
            className="h-8 bg-white"
            aria-label="Actualizar calendario"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden />
          </Button>

          <Button
            type="button"
            size="sm"
            onClick={() => openCreateTask({ dueDate: selectedDay })}
            className="h-8 bg-brand-600 text-white hover:bg-brand-700"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Nueva tarea
          </Button>
        </div>
      </div>

      {/* Navegación de mes */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onClick={() => handleShiftMonth(-1)}
            aria-label="Mes anterior"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-8 px-2.5 text-xs" onClick={handleGoToday}>
            Hoy
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onClick={() => handleShiftMonth(1)}
            aria-label="Mes siguiente"
          >
            <ChevronRight className="h-4 w-4" aria-hidden />
          </Button>
          <h3 className="ml-2 text-sm sm:text-base font-bold text-stone-900">
            {formatMonthTitle(year, month)}
          </h3>
        </div>

        {/* Presets */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(['COMERCIAL', 'COBROS_ENTREGAS', 'TODO'] as CalendarPresetKey[]).map((key) => {
            const preset = CALENDAR_PRESETS[key];
            const active = sameKindSet(selectedKinds, preset.kinds);
            return (
              <button
                key={key}
                type="button"
                onClick={() => applyPreset(key)}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'border-stone-900 bg-stone-900 text-white'
                    : 'border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100'
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Chips filtrables + responsable de tarea */}
      <div className="flex flex-wrap items-center gap-1.5">
        {CALENDAR_EVENT_KINDS.map((kind) => {
          const meta = CALENDAR_EVENT_META[kind];
          const active = selectedKinds.has(kind);
          return (
            <button
              key={kind}
              type="button"
              onClick={() => toggleKind(kind)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                active
                  ? meta.badgeCls
                  : 'border-stone-200 bg-white text-stone-400 hover:bg-stone-50'
              )}
            >
              <span
                className={cn('h-2 w-2 rounded-full', active ? meta.dotCls : 'bg-stone-300')}
                aria-hidden
              />
              {meta.chipLabel}
              <span className="tabular-nums opacity-75">{kindCounts[kind]}</span>
            </button>
          );
        })}

        {isAdmin && people.length > 0 && (
          <div className="ml-auto">
            <Select value={assigneeId} onValueChange={setAssigneeId}>
              <SelectTrigger className="h-7 w-[170px] bg-white text-xs" aria-label="Filtrar tareas por responsable">
                <SelectValue placeholder="Responsable de tareas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todas las tareas</SelectItem>
                {people.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* Barra colapsable de atrasados */}
      {visibleOverdue.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70">
          <button
            type="button"
            onClick={() => setOverdueExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
          >
            <span className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-rose-800">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              Atrasados
              <span className="rounded-full bg-rose-600 px-2 py-px text-[11px] font-bold text-white tabular-nums">
                {visibleOverdue.length}
              </span>
            </span>
            {overdueExpanded ? (
              <ChevronUp className="h-4 w-4 text-rose-700" aria-hidden />
            ) : (
              <ChevronDown className="h-4 w-4 text-rose-700" aria-hidden />
            )}
          </button>
          {overdueExpanded && (
            <div className="space-y-1.5 border-t border-rose-200 p-3">
              {visibleOverdue.map(renderEventRow)}
            </div>
          )}
        </div>
      )}

      {/* Cuerpo principal */}
      {loading && !data ? (
        <Skeleton className="h-[460px] w-full rounded-xl" />
      ) : view === 'mes' ? (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
            <div className="min-w-[680px]">
              <div className="grid grid-cols-7 border-b border-stone-200 bg-stone-50">
                {WEEKDAYS_SHORT.map((wd) => (
                  <div
                    key={wd}
                    className="px-2 py-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-stone-500"
                  >
                    {wd}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7">
                {grid.days.map((day) => {
                  const inMonth = day.startsWith(currentMonthPrefix);
                  const isToday = day === today;
                  const isSelected = day === selectedDay;
                  const dayEvents = eventsByDay.get(day) ?? [];
                  const dayNum = Number(day.slice(8, 10));
                  return (
                    <div
                      key={day}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedDay(day)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedDay(day);
                        }
                      }}
                      className={cn(
                        'min-h-[104px] border-b border-r border-stone-100 p-1.5 text-left align-top transition-colors cursor-pointer',
                        inMonth ? 'bg-white' : 'bg-stone-50/70 text-stone-400',
                        isSelected && 'ring-2 ring-inset ring-brand-500 bg-brand-50/20',
                        !isSelected && 'hover:bg-stone-50'
                      )}
                    >
                      <div className="mb-1 flex items-center justify-between">
                        <span
                          className={cn(
                            'inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums',
                            isToday
                              ? 'bg-brand-600 text-white'
                              : inMonth
                                ? 'text-stone-800'
                                : 'text-stone-400'
                          )}
                        >
                          {dayNum}
                        </span>
                        {dayEvents.length > 0 && (
                          <span className="text-[10px] font-medium text-stone-400 tabular-nums">
                            {dayEvents.length}
                          </span>
                        )}
                      </div>
                      <div className="space-y-1">
                        {dayEvents.slice(0, MAX_PILLS_PER_DAY).map((ev) => {
                          const meta = CALENDAR_EVENT_META[ev.kind];
                          return (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDay(day);
                                handleEventClick(ev);
                              }}
                              title={`${meta.label}: ${ev.title}`}
                              className={cn(
                                'flex w-full items-center gap-1 truncate rounded border px-1.5 py-0.5 text-left text-[10px] font-medium transition-opacity hover:opacity-85',
                                ev.overdue
                                  ? 'border-rose-300 bg-rose-100 text-rose-900'
                                  : meta.pillCls
                              )}
                            >
                              <span
                                className={cn(
                                  'h-1.5 w-1.5 shrink-0 rounded-full',
                                  ev.overdue ? 'bg-rose-600' : meta.dotCls
                                )}
                                aria-hidden
                              />
                              <span className="truncate">{ev.title}</span>
                            </button>
                          );
                        })}
                        {dayEvents.length > MAX_PILLS_PER_DAY && (
                          <p className="px-1 text-[10px] font-medium text-stone-500">
                            +{dayEvents.length - MAX_PILLS_PER_DAY} más
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Detalle del día seleccionado */}
          <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-stone-900">
                {formatDayHeading(selectedDay)}
                <span className="ml-2 text-xs font-normal text-stone-500 tabular-nums">
                  {selectedDay}
                </span>
              </h4>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => openCreateTask({ dueDate: selectedDay })}
              >
                <Plus className="h-3 w-3" aria-hidden />
                Tarea para este día
              </Button>
            </div>
            {selectedDayEvents.length === 0 ? (
              <p className="py-4 text-center text-xs text-stone-500">
                Sin eventos con los filtros activos para este día.
              </p>
            ) : (
              <div className="space-y-1.5">{selectedDayEvents.map(renderEventRow)}</div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {agendaGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-stone-200 bg-white py-12 text-center text-sm text-stone-500">
              <CalendarDays className="mx-auto mb-2 h-6 w-6 text-stone-300" aria-hidden />
              No hay eventos en este periodo con los filtros activos.
            </div>
          ) : (
            agendaGroups.map((group) => (
              <section key={group.date} className="space-y-2">
                <div className="flex items-center gap-2">
                  <h4
                    className={cn(
                      'text-sm font-bold',
                      group.date === today ? 'text-brand-700' : 'text-stone-900'
                    )}
                  >
                    {formatDayHeading(group.date)}
                  </h4>
                  {group.date === today && (
                    <span className="rounded-full bg-brand-100 px-2 py-px text-[10px] font-semibold text-brand-800">
                      Hoy
                    </span>
                  )}
                  <span className="text-xs text-stone-400 tabular-nums">{group.date}</span>
                </div>
                <div className="space-y-1.5">{group.events.map(renderEventRow)}</div>
              </section>
            ))
          )}
        </div>
      )}
    </div>
  );
}
