'use client';

/* Calendario operativo unificado (Mes | Semana | Lista):
   producción (entrada y término), entregas, instalaciones (solo venta directa),
   cobros, posventa y seguimientos comerciales del CRM. */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { dateInputToIso, formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import CaseDialog from '@/components/quotes/case-dialog';
import {
  AlertTriangle,
  Banknote,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Hammer,
  LayoutList,
  LifeBuoy,
  PackageCheck,
  RefreshCw,
  Users,
  Wrench,
} from 'lucide-react';
import { useFillHeight } from '@/hooks/use-fill-height';

type AgendaItemKind =
  | 'PRODUCCION'
  | 'ENTREGA'
  | 'INSTALACION'
  | 'COBRO'
  | 'POSVENTA'
  | 'SEGUIMIENTO';

interface AgendaItem {
  id: string;
  kind: AgendaItemKind;
  date: string;
  overdue: boolean;
  completed?: boolean;
  title: string;
  subtitle: string;
  meta?: string;
  reschedule?: 'delivery' | 'installation' | 'followup';
  quotationId?: string;
  clientId?: string;
  caseId?: string;
}

interface UnscheduledInstallation {
  quotationId: string;
  folio: string;
  orderCode: string | null;
  clientName: string;
  status: string;
  estimatedDeliveryAt: string | null;
}

const KIND_META: Record<
  AgendaItemKind,
  {
    label: string;
    plural: string;
    icon: React.ElementType;
    badgeCls: string;
    pillCls: string;
    dotCls: string;
  }
> = {
  PRODUCCION: {
    label: 'Producción',
    plural: 'Producción',
    icon: Hammer,
    badgeCls: 'bg-orange-50 text-orange-800 border-orange-200',
    pillCls: 'bg-orange-100 text-orange-900 border-orange-200',
    dotCls: 'bg-orange-500',
  },
  ENTREGA: {
    label: 'Entrega',
    plural: 'Entregas',
    icon: PackageCheck,
    badgeCls: 'bg-sky-50 text-sky-800 border-sky-200',
    pillCls: 'bg-sky-100 text-sky-900 border-sky-200',
    dotCls: 'bg-sky-500',
  },
  INSTALACION: {
    label: 'Instalación',
    plural: 'Instalaciones',
    icon: Wrench,
    badgeCls: 'bg-violet-50 text-violet-800 border-violet-200',
    pillCls: 'bg-violet-100 text-violet-900 border-violet-200',
    dotCls: 'bg-violet-600',
  },
  COBRO: {
    label: 'Cobro',
    plural: 'Cobros',
    icon: Banknote,
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    pillCls: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    dotCls: 'bg-emerald-500',
  },
  POSVENTA: {
    label: 'Posventa',
    plural: 'Posventa',
    icon: LifeBuoy,
    badgeCls: 'bg-rose-50 text-rose-800 border-rose-200',
    pillCls: 'bg-rose-100 text-rose-900 border-rose-200',
    dotCls: 'bg-rose-500',
  },
  SEGUIMIENTO: {
    label: 'Seguimiento',
    plural: 'Seguimientos',
    icon: Users,
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
    pillCls: 'bg-amber-100 text-amber-900 border-amber-200',
    dotCls: 'bg-amber-500',
  },
};

const WEEKDAYS_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

function addDays(dayStr: string, days: number): string {
  const d = new Date(`${dayStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function startOfWeekMonday(dayStr: string): string {
  const d = new Date(`${dayStr}T12:00:00Z`);
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

function startOfMonthStr(dayStr: string): string {
  return `${dayStr.slice(0, 7)}-01`;
}

function shiftMonth(monthFirstDay: string, delta: number): string {
  const d = new Date(`${monthFirstDay}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function monthLabel(monthFirstDay: string): string {
  const d = new Date(`${monthFirstDay}T12:00:00Z`);
  const raw = d.toLocaleDateString('es-MX', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function dayHeaderLabel(dayStr: string, today: string): { top: string; bottom: string } {
  const d = new Date(`${dayStr}T12:00:00Z`);
  const weekday = d.toLocaleDateString('es-MX', { weekday: 'short', timeZone: 'UTC' });
  const dayNum = d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return {
    top: dayStr === today ? 'Hoy' : weekday.replace('.', ''),
    bottom: dayNum,
  };
}

function buildMonthGrid(monthFirstDay: string): { day: string; inMonth: boolean }[] {
  const start = startOfWeekMonday(monthFirstDay);
  const targetMonth = monthFirstDay.slice(0, 7);
  return Array.from({ length: 42 }, (_, i) => {
    const day = addDays(start, i);
    return { day, inMonth: day.slice(0, 7) === targetMonth };
  });
}

export default function AgendaTab({ onNavigate }: TabProps) {
  const { ref: fillRef, style: fillStyle } = useFillHeight<HTMLDivElement>();
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);
  const setOpenClientId = useAppStore((s) => s.setOpenClientId);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const fetchClients = useAppStore((s) => s.fetchClients);

  const initialToday = new Date().toISOString().slice(0, 10);
  const [today, setToday] = useState<string>(initialToday);
  const [items, setItems] = useState<AgendaItem[]>([]);
  const [unscheduled, setUnscheduled] = useState<UnscheduledInstallation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [kindFilter, setKindFilter] = useState<'ALL' | AgendaItemKind>('ALL');
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [viewMode, setViewMode] = useState<'mes' | 'semana' | 'lista'>('mes');

  const [visibleMonth, setVisibleMonth] = useState<string>(() => startOfMonthStr(initialToday));
  const [weekStart, setWeekStart] = useState<string>(() => startOfWeekMonday(initialToday));
  const [selectedDay, setSelectedDay] = useState<string>(initialToday);
  const [reschedulingId, setReschedulingId] = useState<string | null>(null);
  const [openCase, setOpenCase] = useState<{ quotationId: string; caseId: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = includeCompleted ? '?includeCompleted=1' : '';
      const res = await fetch(`/api/agenda${qs}`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setToday(data.today);
      setItems(data.items ?? []);
      setUnscheduled(data.unscheduledInstallations ?? []);
    } catch {
      setError('No se pudo cargar el calendario operativo.');
    } finally {
      setLoading(false);
    }
  }, [includeCompleted]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {
      ALL: items.length,
      PRODUCCION: 0,
      ENTREGA: 0,
      INSTALACION: 0,
      COBRO: 0,
      POSVENTA: 0,
      SEGUIMIENTO: 0,
    };
    for (const it of items) c[it.kind] = (c[it.kind] ?? 0) + 1;
    return c;
  }, [items]);

  const filtered = useMemo(
    () => (kindFilter === 'ALL' ? items : items.filter((it) => it.kind === kindFilter)),
    [items, kindFilter]
  );

  const itemsByDay = useMemo(() => {
    const map = new Map<string, AgendaItem[]>();
    for (const it of filtered) {
      const list = map.get(it.date) ?? [];
      list.push(it);
      map.set(it.date, list);
    }
    return map;
  }, [filtered]);

  const monthCells = useMemo(() => buildMonthGrid(visibleMonth), [visibleMonth]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const selectedDayItems = itemsByDay.get(selectedDay) ?? [];

  const groups = useMemo(() => {
    const weekEnd = addDays(today, 6);
    const monthEnd = addDays(today, 30);
    const overdue: AgendaItem[] = [];
    const dueToday: AgendaItem[] = [];
    const thisWeek: AgendaItem[] = [];
    const nextMonth: AgendaItem[] = [];
    for (const it of filtered) {
      if (it.completed) continue;
      if (it.date < today) overdue.push(it);
      else if (it.date === today) dueToday.push(it);
      else if (it.date <= weekEnd) thisWeek.push(it);
      else if (it.date <= monthEnd) nextMonth.push(it);
    }
    return [
      { id: 'overdue', label: 'Atrasados', items: overdue, cls: 'border-rose-200 bg-rose-50/40', titleCls: 'text-rose-800' },
      { id: 'today', label: 'Hoy', items: dueToday, cls: 'border-amber-200 bg-amber-50/40', titleCls: 'text-amber-800' },
      { id: 'week', label: 'Próximos 7 días', items: thisWeek, cls: 'border-stone-200 bg-white', titleCls: 'text-stone-800' },
      { id: 'month', label: 'Próximos 30 días', items: nextMonth, cls: 'border-stone-200 bg-white', titleCls: 'text-stone-700' },
    ];
  }, [filtered, today]);

  const handleOpen = (it: AgendaItem) => {
    if (it.kind === 'POSVENTA' && it.quotationId && it.caseId) {
      setOpenCase({ quotationId: it.quotationId, caseId: it.caseId });
    } else if (it.quotationId) {
      setOpenQuotationId(it.quotationId);
      onNavigate?.('cotizaciones');
    } else if (it.clientId) {
      setOpenClientId(it.clientId);
      onNavigate?.('clientes', 'clientes');
    }
  };

  async function rescheduleItem(it: AgendaItem, newDate: string) {
    if (!newDate || newDate === it.date || !it.reschedule) return;
    setReschedulingId(it.id);
    try {
      let res: Response;
      if (it.reschedule === 'delivery' && it.quotationId) {
        res = await fetch(`/api/quotations/${it.quotationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ estimatedDeliveryAt: newDate }),
        });
      } else if (it.reschedule === 'installation' && it.quotationId) {
        res = await fetch(`/api/quotations/${it.quotationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ installationScheduledAt: newDate }),
        });
      } else if (it.reschedule === 'followup' && it.clientId) {
        res = await fetch(`/api/clients/${it.clientId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nextFollowUpAt: dateInputToIso(newDate) }),
        });
      } else {
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error ?? 'No se pudo reprogramar');
        return;
      }
      toast.success(`Reprogramado para el ${formatDate(newDate)}`);
      await Promise.all([load(), fetchQuotations(), fetchClients()]);
    } catch {
      toast.error('No se pudo conectar para reprogramar');
    } finally {
      setReschedulingId(null);
    }
  }

  return (
    <div className="space-y-4">
      {/* Cabecera */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-amber-600" aria-hidden />
            Calendario operativo
          </h2>
          <p className="text-sm text-stone-500">
            Producción, entregas, instalaciones, cobros, posventa y seguimientos CRM.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-lg bg-stone-100 p-1 border border-stone-200">
            {(
              [
                ['mes', 'Mes'],
                ['semana', 'Semana'],
                ['lista', 'Lista'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewMode(id)}
                className={cn(
                  'flex items-center gap-1 px-3 py-1 text-xs font-medium rounded-md transition-colors',
                  viewMode === id
                    ? 'bg-white text-stone-900 shadow-sm'
                    : 'text-stone-500 hover:text-stone-800'
                )}
              >
                {id === 'lista' && <LayoutList className="h-3.5 w-3.5" aria-hidden />}
                {id === 'mes' && <CalendarDays className="h-3.5 w-3.5" aria-hidden />}
                {label}
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} aria-hidden />
            Actualizar
          </Button>
        </div>
      </div>

      {/* Alerta de instalaciones pendientes de agendar */}
      {unscheduled.length > 0 && (
        <div className="rounded-lg border border-violet-200 bg-violet-50/70 p-3 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-violet-900">
            <AlertTriangle className="h-4 w-4 text-violet-600 shrink-0" aria-hidden />
            {unscheduled.length === 1
              ? '1 pedido con instalación pendiente de agendar'
              : `${unscheduled.length} pedidos con instalación pendiente de agendar`}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {unscheduled.map((u) => (
              <button
                key={u.quotationId}
                type="button"
                onClick={() => {
                  setOpenQuotationId(u.quotationId);
                  onNavigate?.('cotizaciones');
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-300 bg-white px-2.5 py-1 text-[11px] font-medium text-violet-800 hover:bg-violet-100 transition-colors"
              >
                <Wrench className="h-3 w-3" aria-hidden />
                {u.orderCode ?? u.folio} · {u.clientName}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Filtros + completados */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['ALL', 'Todos'],
              ['PRODUCCION', 'Producción'],
              ['ENTREGA', 'Entregas'],
              ['INSTALACION', 'Instalaciones'],
              ['COBRO', 'Cobros'],
              ['POSVENTA', 'Posventa'],
              ['SEGUIMIENTO', 'Seguimientos'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setKindFilter(key)}
              aria-pressed={kindFilter === key}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                kindFilter === key
                  ? 'border-amber-600 bg-amber-600 text-white'
                  : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
              )}
            >
              {key !== 'ALL' && (
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full shrink-0',
                    kindFilter === key ? 'bg-white' : KIND_META[key].dotCls
                  )}
                />
              )}
              {label}
              <span
                className={cn(
                  'rounded-full px-1.5 text-[10px] font-semibold',
                  kindFilter === key ? 'bg-white/25 text-white' : 'bg-stone-100 text-stone-600'
                )}
              >
                {counts[key] ?? 0}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs text-stone-600">
          <Switch
            id="cal-completed"
            checked={includeCompleted}
            onCheckedChange={setIncludeCompleted}
            className="data-[state=checked]:bg-emerald-600"
          />
          <Label htmlFor="cal-completed" className="text-xs font-normal cursor-pointer">
            Mostrar completados
          </Label>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <Skeleton className="h-96 w-full rounded-xl" />
      ) : viewMode === 'mes' ? (
        <div className="grid gap-4 lg:grid-cols-[1fr_340px] items-start">
          {/* Cuadrícula mensual */}
          <Card className="overflow-hidden py-0 gap-0 min-w-0">
            <div className="py-3 px-4 flex items-center justify-between gap-2 border-b border-stone-200 bg-white">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-8 w-8"
                  aria-label="Mes anterior"
                  onClick={() => setVisibleMonth((m) => shiftMonth(m, -1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <h3 className="text-sm sm:text-base font-bold text-stone-900 min-w-[140px] text-center">
                  {monthLabel(visibleMonth)}
                </h3>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-8 w-8"
                  aria-label="Mes siguiente"
                  onClick={() => setVisibleMonth((m) => shiftMonth(m, 1))}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  setVisibleMonth(startOfMonthStr(today));
                  setSelectedDay(today);
                }}
              >
                Hoy
              </Button>
            </div>
            <CardContent className="p-0">
              <div className="grid grid-cols-7 border-b border-stone-200 bg-stone-50">
                {WEEKDAYS_SHORT.map((w) => (
                  <div
                    key={w}
                    className="py-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-stone-500"
                  >
                    {w}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-px bg-stone-200">
                {monthCells.map(({ day, inMonth }) => {
                  const dayEvents = itemsByDay.get(day) ?? [];
                  const isToday = day === today;
                  const isSelected = day === selectedDay;
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => setSelectedDay(day)}
                      className={cn(
                        'min-w-0 min-h-[82px] sm:min-h-[96px] p-1.5 text-left flex flex-col gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-500',
                        isSelected
                          ? 'bg-amber-50 ring-1 ring-inset ring-amber-400'
                          : !inMonth
                            ? 'bg-stone-50 text-stone-400 hover:bg-stone-100/70'
                            : 'bg-white hover:bg-amber-50/50'
                      )}
                    >
                      <span
                        className={cn(
                          'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold self-end',
                          isToday
                            ? 'bg-amber-600 text-white'
                            : inMonth
                              ? 'text-stone-700'
                              : 'text-stone-400'
                        )}
                      >
                        {Number(day.slice(8, 10))}
                      </span>
                      <div className="flex flex-col gap-0.5 w-full overflow-hidden">
                        {dayEvents.slice(0, 3).map((ev) => {
                          const meta = KIND_META[ev.kind];
                          return (
                            <span
                              key={ev.id}
                              className={cn(
                                'block truncate rounded border px-1 py-px text-[10px] leading-tight font-medium',
                                meta.pillCls,
                                ev.completed && 'opacity-65 line-through'
                              )}
                              title={`${meta.label}: ${ev.title}`}
                            >
                              {ev.title}
                            </span>
                          );
                        })}
                        {dayEvents.length > 3 && (
                          <span className="text-[10px] font-semibold text-stone-500 pl-0.5">
                            +{dayEvents.length - 3} más
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* Panel del día seleccionado */}
          <Card className="lg:sticky lg:top-18 py-0 gap-0 overflow-hidden min-w-0">
            <CardHeader className="px-4 py-3 border-b border-stone-100 [.border-b]:pb-3">
              <CardTitle className="text-sm font-bold text-stone-900">
                {formatDate(selectedDay)}
                {selectedDay === today && (
                  <Badge variant="outline" className="ml-2 border-amber-300 bg-amber-50 text-[10px] text-amber-800">
                    Hoy
                  </Badge>
                )}
              </CardTitle>
              <CardDescription className="text-xs">
                {selectedDayItems.length === 0
                  ? 'Sin eventos registrados este día.'
                  : `${selectedDayItems.length} ${selectedDayItems.length === 1 ? 'evento' : 'eventos'}`}
              </CardDescription>
            </CardHeader>
            <CardContent ref={fillRef} style={fillStyle} className="p-3.5 space-y-2.5 max-h-[65vh] overflow-y-auto">
              {selectedDayItems.map((it) => {
                const meta = KIND_META[it.kind];
                const Icon = meta.icon;
                return (
                  <div
                    key={it.id}
                    className={cn(
                      'rounded-lg border p-2.5 space-y-2 bg-white',
                      it.overdue ? 'border-rose-200 bg-rose-50/30' : 'border-stone-200'
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className={cn(
                          'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border',
                          meta.badgeCls
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className={cn('text-[10px]', meta.badgeCls)}>
                            {meta.label}
                          </Badge>
                          {it.completed && (
                            <Badge variant="outline" className="text-[10px] border-emerald-200 bg-emerald-50 text-emerald-700">
                              Completado
                            </Badge>
                          )}
                          {it.overdue && !it.completed && (
                            <Badge variant="outline" className="text-[10px] border-rose-200 bg-rose-100 text-rose-700">
                              Atrasado
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs font-semibold text-stone-900 mt-1">{it.title}</p>
                        <p className="text-[11px] text-stone-500 mt-0.5">{it.subtitle}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-stone-100">
                      {it.reschedule ? (
                        <div className="flex items-center gap-1.5">
                          <Label htmlFor={`res-${it.id}`} className="text-[10px] text-stone-400">
                            Mover:
                          </Label>
                          <Input
                            id={`res-${it.id}`}
                            type="date"
                            value={it.date}
                            disabled={reschedulingId === it.id}
                            onChange={(e) => void rescheduleItem(it, e.target.value)}
                            className="h-7 w-[132px] text-[11px] px-1.5"
                          />
                        </div>
                      ) : (
                        <span className="text-[10px] text-stone-400">{it.meta ?? ''}</span>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[11px] text-amber-700 gap-1"
                        onClick={() => handleOpen(it)}
                      >
                        Abrir
                        <ExternalLink className="h-3 w-3" aria-hidden />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>
      ) : viewMode === 'semana' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8"
                aria-label="Semana anterior"
                onClick={() => setWeekStart((w) => addDays(w, -7))}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-sm font-semibold text-stone-800">
                {formatDate(weekDays[0])} — {formatDate(weekDays[6])}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8"
                aria-label="Semana siguiente"
                onClick={() => setWeekStart((w) => addDays(w, 7))}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setWeekStart(startOfWeekMonday(today))}
            >
              Esta semana
            </Button>
          </div>
          <div className="grid gap-3 md:grid-cols-7 overflow-x-auto">
            {weekDays.map((day) => {
              const label = dayHeaderLabel(day, today);
              const dayItems = itemsByDay.get(day) ?? [];
              return (
                <div
                  key={day}
                  className={cn(
                    'rounded-xl border p-2.5 min-h-[240px] flex flex-col gap-2',
                    day === today ? 'border-amber-300 bg-amber-50/40' : 'border-stone-200 bg-white'
                  )}
                >
                  <div className="border-b border-stone-100 pb-1.5">
                    <p
                      className={cn(
                        'text-xs font-bold uppercase',
                        day === today ? 'text-amber-700' : 'text-stone-700'
                      )}
                    >
                      {label.top}
                    </p>
                    <p className="text-[11px] text-stone-400">{label.bottom}</p>
                  </div>
                  {dayItems.length === 0 ? (
                    <p className="text-[11px] italic text-stone-400 py-4 text-center">Libre</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {dayItems.map((it) => {
                        const meta = KIND_META[it.kind];
                        return (
                          <li key={it.id}>
                            <button
                              type="button"
                              onClick={() => handleOpen(it)}
                              className={cn(
                                'w-full rounded-lg border bg-white p-2 text-left text-[11px] shadow-xs hover:border-amber-300 transition-colors',
                                it.completed && 'opacity-65'
                              )}
                            >
                              <div className="flex items-center gap-1 mb-0.5">
                                <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', meta.dotCls)} />
                                <span className="font-semibold text-stone-500">{meta.label}</span>
                              </div>
                              <p
                                className={cn(
                                  'font-medium text-stone-900 line-clamp-2 leading-tight',
                                  it.completed && 'line-through'
                                )}
                              >
                                {it.title}
                              </p>
                              <p className="text-[10px] text-stone-500 truncate mt-0.5">{it.subtitle}</p>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {groups.every((g) => g.items.length === 0) ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-stone-500">
                No hay pendientes programados para los próximos 30 días con este filtro.
              </CardContent>
            </Card>
          ) : (
            groups.map((g) =>
              g.items.length === 0 ? null : (
                <Card key={g.id} className={g.cls}>
                  <CardHeader className="pb-2">
                    <CardTitle className={cn('text-sm flex items-center gap-2', g.titleCls)}>
                      {g.label}
                      <Badge variant="secondary" className="bg-white/80 text-stone-700 text-[11px]">
                        {g.items.length}
                      </Badge>
                    </CardTitle>
                    {g.id === 'overdue' && (
                      <CardDescription className="text-xs text-rose-700/80">
                        Pendientes cuya fecha ya pasó. Haz clic para atenderlos directamente.
                      </CardDescription>
                    )}
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {g.items.map((it) => {
                      const meta = KIND_META[it.kind];
                      const Icon = meta.icon;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => handleOpen(it)}
                          className="w-full flex items-center gap-3 rounded-lg border border-stone-200 bg-white p-3 text-left transition-colors hover:bg-stone-50 hover:border-amber-300"
                        >
                          <span
                            className={cn(
                              'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border',
                              meta.badgeCls
                            )}
                          >
                            <Icon className="h-4 w-4" aria-hidden />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-sm text-stone-900 truncate">
                                {it.title}
                              </span>
                              <Badge variant="outline" className={cn('text-[10px]', meta.badgeCls)}>
                                {meta.label}
                              </Badge>
                            </div>
                            <p className="text-xs text-stone-500 truncate mt-0.5">{it.subtitle}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-right">
                            <span
                              className={cn(
                                'text-xs font-medium whitespace-nowrap',
                                it.overdue ? 'text-rose-600' : 'text-stone-600'
                              )}
                            >
                              {formatDate(it.date)}
                            </span>
                            <ChevronRight className="h-4 w-4 text-stone-400" aria-hidden />
                          </div>
                        </button>
                      );
                    })}
                  </CardContent>
                </Card>
              )
            )
          )}
        </div>
      )}

      {openCase && (
        <CaseDialog
          quotationId={openCase.quotationId}
          caseId={openCase.caseId}
          onClose={() => setOpenCase(null)}
          onChanged={() => void load()}
          onOpenOrder={(quotationId) => {
            setOpenQuotationId(quotationId);
            onNavigate?.('cotizaciones');
          }}
        />
      )}
    </div>
  );
}
