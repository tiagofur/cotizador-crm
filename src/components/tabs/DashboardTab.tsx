'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import type { QuotationStatus, SettingsDTO } from '@/lib/types';
import { STATUS_LABELS } from '@/lib/types';
import { formatDate, money, num } from '@/lib/format';
import { billableTotal } from '@/lib/payments';
import { followUpStatus } from '@/lib/crm';
import { listExpiringQuotes } from '@/lib/quote-expiry';
import type { TaskDTO, TaskSummaryDTO } from '@/lib/tasks';
import { useSession } from '@/lib/use-session';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import {
  AlertCircle,
  AlertTriangle,
  Armchair,
  Banknote,
  Calculator,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Hammer,
  Inbox,
  Layers,
  ListChecks,
  RefreshCw,
  Scissors,
  TrendingUp,
  UserPlus,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

interface DashboardAlert {
  level: 'error' | 'warning';
  message: string;
  detail?: string;
}

interface DashboardOperations {
  collectedThisMonth: number;
  totalReceivable: number;
  overduePaymentsTotal: number;
  overdueOrdersCount: number;
  overdueOrdersTop: {
    quotationId: string;
    folio: string;
    orderCode: string | null;
    clientName: string;
    overdueAmount: number;
    daysLate: number;
  }[];
  ordersInProduction: number;
  ordersReady: number;
  overdueDeliveriesCount: number;
  upcomingDeliveries: {
    quotationId: string;
    folio: string;
    orderCode: string | null;
    clientName: string;
    status: QuotationStatus;
    estimatedDeliveryAt: string;
    overdue: boolean;
  }[];
  orderDelays?: {
    totalOpen: number;
    overdueCount: number;
    dueSoonCount: number;
    onTimeCount: number;
    top: {
      quotationId: string;
      folio: string;
      orderCode: string;
      kind: string;
      status: string;
      clientName: string;
      commitmentDate: string;
      state: 'ATRASADO' | 'POR_VENCER' | 'EN_TIEMPO';
      daysLate: number;
      daysRemaining: number;
      daysOpen: number;
      balance: number;
      queuePosition: number;
      label: string;
    }[];
  };
  openCasesCount: number;
  scheduledCasesCount: number;
  pendingSolicitudesCount: number;
  pendingApprovalsCount: number;
  monthlySeries: { month: string; ventas: number; cobros: number }[];
}

interface DashboardData {
  furnitureCount: number;
  piecesCount: number;
  materialsCount: number;
  hardwareCount: number;
  quotationsCount: number;
  alerts: DashboardAlert[];
  settings: SettingsDTO;
  operations?: DashboardOperations;
}

type KpiKey =
  | 'furnitureCount'
  | 'piecesCount'
  | 'materialsCount'
  | 'hardwareCount'
  | 'quotationsCount';

const CATALOG_KPIS: { key: KpiKey; label: string; icon: LucideIcon }[] = [
  { key: 'furnitureCount', label: 'Muebles en catálogo', icon: Armchair },
  { key: 'piecesCount', label: 'Piezas de despiece', icon: Scissors },
  { key: 'materialsCount', label: 'Materiales activos', icon: Layers },
  { key: 'hardwareCount', label: 'Herrajes activos', icon: Wrench },
  { key: 'quotationsCount', label: 'Cotizaciones', icon: FileText },
];

const STATUS_BADGE_CLASS: Record<QuotationStatus, string> = {
  SOLICITUD: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  BORRADOR: 'bg-stone-100 text-stone-700 border-stone-200',
  ENVIADA: 'bg-amber-100 text-amber-800 border-amber-200',
  ACEPTADA: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  PRODUCCION: 'bg-orange-100 text-orange-800 border-orange-200',
  TERMINADO: 'bg-brand-100 text-brand-800 border-brand-200',
  ENTREGADA: 'bg-emerald-600 text-white border-emerald-600',
  RECHAZADA: 'bg-red-100 text-red-700 border-red-200',
  POR_APROBAR: 'bg-violet-100 text-violet-800 border-violet-200',
  CANCELADA: 'bg-stone-200 text-stone-700 border-stone-300',
};

function shortMoney(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `$${(v / 1_000).toFixed(0)}k`;
  return `$${v}`;
}

export default function DashboardTab({ onNavigate }: TabProps) {
  const quotations = useAppStore((s) => s.quotations);
  const allClients = useAppStore((s) => s.clients);
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);
  const setOpenClientId = useAppStore((s) => s.setOpenClientId);
  const setNavAlerts = useAppStore((s) => s.setNavAlerts);

  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/dashboard', { cache: 'no-store' });
      if (!res.ok) throw new Error('dashboard');
      const json: DashboardData = await res.json();
      setData(json);
      if (json.operations) {
        setNavAlerts({
          overduePaymentsCount: json.operations.overdueOrdersCount,
          openCasesCount: json.operations.openCasesCount,
        });
      }
      if (json.alerts.length > 0) setAuditOpen(true);
    } catch {
      setError('No se pudo cargar el resumen del sistema.');
    } finally {
      setLoading(false);
    }
  }, [setNavAlerts]);

  useEffect(() => {
    void load();
  }, [load]);

  const recent = quotations.slice(0, 5);
  const alerts = data?.alerts ?? [];
  const settings = data?.settings;
  const ops = data?.operations;
  const clients = useMemo(() => allClients.filter((c) => c.kind !== 'DISTRIBUIDOR'), [allClients]);
  const { user } = useSession();
  const canSeeFurniture = user?.role === 'ADMIN';
  const isAdmin = canSeeFurniture;
  const openCreateTask = useAppStore((s) => s.openCreateTask);
  const openTaskDetail = useAppStore((s) => s.openTaskDetail);
  const tasksVersion = useAppStore((s) => s.tasksVersion);
  const [myTasks, setMyTasks] = useState<TaskDTO[]>([]);
  const [taskSummary, setTaskSummary] = useState<TaskSummaryDTO | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/api/tasks?view=todas', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/tasks/summary?scope=mine', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([tData, sData]) => {
        if (cancelled) return;
        if (Array.isArray(tData?.tasks)) {
          const open = (tData.tasks as TaskDTO[]).filter(
            (t) => t.status === 'PENDIENTE' || t.status === 'EN_PROGRESO'
          );
          setMyTasks(open.slice(0, 5));
        }
        if (sData && typeof sData.overdue === 'number') setTaskSummary(sData as TaskSummaryDTO);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tasksVersion]);

  const pendingFollowUps = useMemo(
    () =>
      clients
        .filter((c) => c.stage !== 'PERDIDO' && ['overdue', 'today'].includes(followUpStatus(c)))
        .sort((a, b) => new Date(a.nextFollowUpAt!).getTime() - new Date(b.nextFollowUpAt!).getTime())
        .slice(0, 5),
    [clients]
  );

  const expiringQuotes = useMemo(() => listExpiringQuotes(quotations), [quotations]);
  const pendingDiscountApprovals = useMemo(
    () => (isAdmin ? quotations.filter((q) => q.discountApproval === 'PENDIENTE') : []),
    [isAdmin, quotations]
  );

  const openOrder = (id: string) => {
    setOpenQuotationId(id);
    onNavigate?.('cotizaciones');
  };

  const pendingInboxTotal =
    (ops?.pendingSolicitudesCount ?? 0) +
    (ops?.pendingApprovalsCount ?? 0) +
    (ops?.openCasesCount ?? 0);

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold">Panel operativo</h2>
          <p className="text-sm text-stone-500">
            Estado comercial, cobros, taller y pendientes del día.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {settings && (
            <div className="hidden md:flex items-center gap-2" aria-label="Parámetros actuales">
              <Badge variant="outline" className="border-stone-200 text-stone-600">
                Factor {num(settings.saleFactor)}
              </Badge>
              <Badge variant="outline" className="border-stone-200 text-stone-600">
                IVA {num(settings.ivaRate * 100, 0)}%
              </Badge>
              <Badge variant="outline" className="border-stone-200 text-stone-600">
                Distribuidor −{num(settings.distributorDiscount * 100, 0)}%
              </Badge>
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
            aria-label="Actualizar resumen"
          >
            <RefreshCw className={cn('w-4 h-4', loading && 'animate-spin')} aria-hidden="true" />
            Actualizar
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
            {error}
          </span>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      )}

      {/* Fila 1: 4 KPIs operativos clicables */}
      <section aria-label="Indicadores operativos" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate?.('cobros')}
          className="text-left rounded-xl border border-stone-200 bg-white p-4 shadow-sm transition-colors hover:border-emerald-300 hover:bg-emerald-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-stone-500">Cobrado este mes</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
              <Banknote className="h-4 w-4" aria-hidden />
            </span>
          </div>
          {loading ? (
            <Skeleton className="mt-2 h-7 w-28" />
          ) : (
            <p className="mt-1 text-2xl font-bold tabular-nums text-emerald-700">
              {money(ops?.collectedThisMonth ?? 0)}
            </p>
          )}
          <p className="mt-1 text-[11px] text-stone-500">
            Por cobrar: <span className="font-semibold text-stone-700">{money(ops?.totalReceivable ?? 0)}</span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate?.('cobros')}
          className={cn(
            'text-left rounded-xl border bg-white p-4 shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
            (ops?.overdueOrdersCount ?? 0) > 0
              ? 'border-rose-200 hover:border-rose-300 hover:bg-rose-50/30'
              : 'border-stone-200 hover:border-stone-300'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-stone-500">Pagos vencidos</span>
            <span
              className={cn(
                'flex h-8 w-8 items-center justify-center rounded-lg',
                (ops?.overdueOrdersCount ?? 0) > 0
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-stone-100 text-stone-500'
              )}
            >
              <AlertTriangle className="h-4 w-4" aria-hidden />
            </span>
          </div>
          {loading ? (
            <Skeleton className="mt-2 h-7 w-24" />
          ) : (
            <p
              className={cn(
                'mt-1 text-2xl font-bold tabular-nums',
                (ops?.overdueOrdersCount ?? 0) > 0 ? 'text-rose-700' : 'text-stone-800'
              )}
            >
              {money(ops?.overduePaymentsTotal ?? 0)}
            </p>
          )}
          <p className="mt-1 text-[11px] text-stone-500">
            {(ops?.overdueOrdersCount ?? 0) > 0
              ? `${ops!.overdueOrdersCount} ${ops!.overdueOrdersCount === 1 ? 'pedido vencido' : 'pedidos vencidos'}`
              : 'Sin pagos vencidos'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate?.('agenda')}
          className="text-left rounded-xl border border-stone-200 bg-white p-4 shadow-sm transition-colors hover:border-amber-300 hover:bg-amber-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-stone-500">En taller / entregas</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-50 text-orange-700">
              <Hammer className="h-4 w-4" aria-hidden />
            </span>
          </div>
          {loading ? (
            <Skeleton className="mt-2 h-7 w-20" />
          ) : (
            <p className="mt-1 text-2xl font-bold tabular-nums text-stone-900">
              {ops?.ordersInProduction ?? 0}
              <span className="ml-1.5 text-sm font-medium text-stone-500">
                en prod. · {ops?.ordersReady ?? 0} listos
              </span>
            </p>
          )}
          <p className="mt-1 text-[11px] text-stone-500">
            {(ops?.overdueDeliveriesCount ?? 0) > 0 ? (
              <span className="font-semibold text-rose-600">
                {ops!.overdueDeliveriesCount} entrega(s) vencida(s)
              </span>
            ) : (
              'Sin entregas vencidas'
            )}
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigate?.(
              (ops?.pendingApprovalsCount ?? 0) > 0
                ? 'distribuidores'
                : (ops?.openCasesCount ?? 0) > 0
                  ? 'posventa'
                  : 'cotizaciones'
            )
          }
          className="text-left rounded-xl border border-stone-200 bg-white p-4 shadow-sm transition-colors hover:border-violet-300 hover:bg-violet-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-stone-500">Pendientes por atender</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-50 text-violet-700">
              <Inbox className="h-4 w-4" aria-hidden />
            </span>
          </div>
          {loading ? (
            <Skeleton className="mt-2 h-7 w-14" />
          ) : (
            <p className="mt-1 text-2xl font-bold tabular-nums text-stone-900">
              {pendingInboxTotal}
            </p>
          )}
          <p className="mt-1 text-[11px] text-stone-500 truncate">
            {ops?.pendingApprovalsCount ?? 0} dist. · {ops?.pendingSolicitudesCount ?? 0} portal ·{' '}
            {ops?.openCasesCount ?? 0} posventa
          </p>
        </button>
      </section>

      {/* Fila 2: Gráfica Ventas vs Cobros + Entregas próximas / Acciones */}
      <section className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="w-4 h-4 text-amber-600" aria-hidden="true" />
              Ventas vs. Cobros (últimos 6 meses)
            </CardTitle>
            <CardDescription>
              Pedidos activos por fecha de creación frente a cobros netos por fecha real de pago.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading || !ops ? (
              <Skeleton className="h-64 w-full" />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={ops.monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                    <XAxis dataKey="month" tick={{ fontSize: 12, fill: '#78716c' }} />
                    <YAxis tickFormatter={shortMoney} tick={{ fontSize: 11, fill: '#78716c' }} width={58} />
                    <Tooltip
                      formatter={(value: number, name: string) => [
                        money(value),
                        name === 'ventas' ? 'Ventas' : 'Cobros netos',
                      ]}
                      contentStyle={{
                        borderRadius: '8px',
                        borderColor: '#e7e5e4',
                        fontSize: '12px',
                      }}
                    />
                    <Legend
                      formatter={(value: string) => (value === 'ventas' ? 'Ventas' : 'Cobros netos')}
                      wrapperStyle={{ fontSize: '12px' }}
                    />
                    <Bar dataKey="ventas" fill="#d97706" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="cobros" fill="#059669" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          {ops?.orderDelays && ops.orderDelays.totalOpen > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <CalendarClock className="w-4 h-4 text-amber-600" aria-hidden="true" />
                    Pedidos comprometidos / atrasados
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-1">
                    {ops.orderDelays.overdueCount > 0 && (
                      <Badge variant="outline" className="border-rose-200 bg-rose-50 text-rose-700 text-[10px]">
                        {ops.orderDelays.overdueCount} atrasado{ops.orderDelays.overdueCount === 1 ? '' : 's'}
                      </Badge>
                    )}
                    {ops.orderDelays.dueSoonCount > 0 && (
                      <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800 text-[10px]">
                        {ops.orderDelays.dueSoonCount} por vencer
                      </Badge>
                    )}
                    <Badge variant="outline" className="border-stone-200 bg-stone-50 text-stone-600 text-[10px]">
                      {ops.orderDelays.onTimeCount} en tiempo
                    </Badge>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5">
                  {ops.orderDelays.top.slice(0, 5).map((item) => (
                    <li key={item.quotationId}>
                      <button
                        type="button"
                        onClick={() => onNavigate?.('cotizaciones', { cot: item.orderCode || item.folio })}
                        className={cn(
                          'w-full rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:bg-stone-50',
                          item.state === 'ATRASADO'
                            ? 'border-rose-200 bg-rose-50/40'
                            : item.state === 'POR_VENCER'
                              ? 'border-amber-200 bg-amber-50/40'
                              : 'border-stone-200 bg-white'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold text-stone-900 truncate">
                            <span className="rounded bg-stone-100 border border-stone-200 px-1 py-px text-[10px] font-semibold text-stone-600 tabular-nums">
                              #{item.queuePosition}
                            </span>
                            {item.orderCode}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 font-medium',
                              item.state === 'ATRASADO'
                                ? 'text-rose-700'
                                : item.state === 'POR_VENCER'
                                  ? 'text-amber-800'
                                  : 'text-stone-600'
                            )}
                          >
                            {item.label}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5 text-stone-500">
                          <span className="truncate">{item.clientName}</span>
                          <span className="shrink-0 tabular-nums text-[11px]">
                            {formatDate(item.commitmentDate)}
                            {item.balance > 0.005 ? ` · Saldo ${money(item.balance)}` : ''}
                          </span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarClock className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Entregas próximas
                </CardTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-amber-700"
                  onClick={() => onNavigate?.('agenda')}
                >
                  Agenda
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : (ops?.upcomingDeliveries.length ?? 0) === 0 ? (
                <p className="text-xs text-stone-500">Sin entregas programadas en taller.</p>
              ) : (
                <ul className="space-y-1.5">
                  {ops!.upcomingDeliveries.map((d) => (
                    <li key={d.quotationId}>
                      <button
                        type="button"
                        onClick={() => openOrder(d.quotationId)}
                        className={cn(
                          'w-full rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:bg-stone-50',
                          d.overdue ? 'border-rose-200 bg-rose-50/40' : 'border-stone-200 bg-white'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-900 truncate">
                            {d.orderCode ?? d.folio}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 font-medium',
                              d.overdue ? 'text-rose-600' : 'text-stone-500'
                            )}
                          >
                            {formatDate(d.estimatedDeliveryAt)}
                            {d.overdue ? ' · vencida' : ''}
                          </span>
                        </div>
                        <p className="truncate text-stone-500 mt-0.5">{d.clientName}</p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CheckCircle2 className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Mis tareas
                </CardTitle>
                <div className="flex items-center gap-1.5">
                  {taskSummary && taskSummary.overdue > 0 && (
                    <Badge variant="outline" className="border-rose-200 bg-rose-50 text-rose-700 text-[10px]">
                      {taskSummary.overdue} vencida{taskSummary.overdue === 1 ? '' : 's'}
                    </Badge>
                  )}
                  {taskSummary && taskSummary.today > 0 && (
                    <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800 text-[10px]">
                      {taskSummary.today} hoy
                    </Badge>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-amber-700"
                    onClick={() => openCreateTask()}
                  >
                    + Nueva
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-stone-600"
                    onClick={() => onNavigate?.('tareas')}
                  >
                    Ver todas
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {myTasks.length === 0 ? (
                <p className="text-xs text-stone-500">Sin tareas pendientes.</p>
              ) : (
                <ul className="space-y-1.5">
                  {myTasks.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        onClick={() => openTaskDetail(t.id)}
                        className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-left text-xs transition-colors hover:bg-stone-50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-900 truncate">{t.title}</span>
                          <span className="shrink-0 text-[11px] text-stone-500">
                            {t.dueDate ?? 'Sin fecha'}
                          </span>
                        </div>
                        {(t.client || t.quotation) && (
                          <p className="truncate text-stone-500 mt-0.5">
                            {t.client?.company || t.client?.name || t.quotation?.orderCode || t.quotation?.folio}
                          </p>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {pendingDiscountApprovals.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <AlertTriangle className="w-4 h-4 text-amber-600" aria-hidden="true" />
                    Aprobaciones de descuento pendientes
                  </CardTitle>
                  <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-900 text-[10px]">
                    {pendingDiscountApprovals.length}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5">
                  {pendingDiscountApprovals.slice(0, 6).map((q) => (
                    <li key={q.id}>
                      <button
                        type="button"
                        onClick={() => onNavigate?.('cotizaciones', { cot: q.folio })}
                        className="w-full rounded-lg border border-amber-200 bg-amber-50/40 px-2.5 py-2 text-left text-xs transition-colors hover:bg-amber-50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-900 truncate">{q.folio}</span>
                          <span className="shrink-0 font-semibold text-amber-800">
                            −{Math.round((q.discountPercent ?? 0) * 1000) / 10}%
                          </span>
                        </div>
                        <p className="truncate text-stone-500 mt-0.5">
                          {q.clientName}
                          {q.discountApprovalRequestedBy ? ` · ${q.discountApprovalRequestedBy}` : ''}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {(expiringQuotes.expired.length > 0 || expiringQuotes.expiringSoon.length > 0) && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <AlertTriangle className="w-4 h-4 text-amber-600" aria-hidden="true" />
                    Vigencia de cotizaciones
                  </CardTitle>
                  <div className="flex items-center gap-1.5">
                    {expiringQuotes.expired.length > 0 && (
                      <Badge variant="outline" className="border-rose-200 bg-rose-50 text-rose-700 text-[10px]">
                        {expiringQuotes.expired.length} vencida{expiringQuotes.expired.length === 1 ? '' : 's'}
                      </Badge>
                    )}
                    {expiringQuotes.expiringSoon.length > 0 && (
                      <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800 text-[10px]">
                        {expiringQuotes.expiringSoon.length} por vencer
                      </Badge>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5">
                  {[...expiringQuotes.expired, ...expiringQuotes.expiringSoon].slice(0, 6).map(({ quote, expiry }) => (
                    <li key={quote.id}>
                      <button
                        type="button"
                        onClick={() => onNavigate?.('cotizaciones', { cot: quote.folio })}
                        className={cn(
                          'w-full rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:bg-stone-50',
                          expiry.state === 'EXPIRED'
                            ? 'border-rose-200 bg-rose-50/40'
                            : 'border-amber-200 bg-amber-50/40'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-900 truncate">{quote.folio}</span>
                          <span
                            className={cn(
                              'shrink-0 font-medium',
                              expiry.state === 'EXPIRED' ? 'text-rose-700' : 'text-amber-800'
                            )}
                          >
                            {expiry.label}
                          </span>
                        </div>
                        <p className="truncate text-stone-500 mt-0.5">{quote.clientName}</p>
                      </button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Acciones rápidas</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-2">
              <Button
                size="sm"
                className="bg-brand-600 text-white hover:bg-brand-700"
                onClick={() => onNavigate?.('cotizador')}
              >
                <Calculator className="w-3.5 h-3.5" aria-hidden />
                Cotizar
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onNavigate?.('maquila')}
              >
                <Scissors className="w-3.5 h-3.5 text-sky-600" aria-hidden />
                Maquila
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onNavigate?.('agenda')}
              >
                <CalendarDays className="w-3.5 h-3.5 text-amber-600" aria-hidden />
                Agenda
              </Button>
              {canSeeFurniture ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onNavigate?.('muebles')}
                >
                  <Armchair className="w-3.5 h-3.5" aria-hidden />
                  Muebles
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onNavigate?.('clientes')}
                >
                  <Users className="w-3.5 h-3.5" aria-hidden />
                  CRM
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Fila 3: Seguimientos CRM + Cotizaciones recientes */}
      <section className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Seguimientos CRM pendientes
                </CardTitle>
                <CardDescription>
                  {clients.length === 0
                    ? 'Registra prospectos y da seguimiento a cada comunicación.'
                    : `${clients.length} cliente${clients.length === 1 ? '' : 's'} en seguimiento.`}
                </CardDescription>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onNavigate?.('clientes', 'tareas')}
              >
                {clients.length === 0 ? (
                  <>
                    <UserPlus className="w-4 h-4" aria-hidden="true" />
                    Abrir CRM
                  </>
                ) : (
                  <>
                    Ver todos
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  </>
                )}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {pendingFollowUps.length === 0 ? (
              <p className="text-sm text-stone-500 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" aria-hidden="true" />
                Sin seguimientos pendientes para hoy. ¡Al día!
              </p>
            ) : (
              <ul className="space-y-2">
                {pendingFollowUps.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenClientId(c.id);
                        onNavigate?.('clientes', 'clientes');
                      }}
                      className="w-full rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-left transition-colors hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                      aria-label={`Abrir ficha de ${c.name}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-sm font-medium text-stone-900">
                          {c.name}
                        </span>
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 shrink-0">
                          <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />
                          {formatDate(c.nextFollowUpAt!)}
                        </span>
                      </div>
                      {c.phone && <p className="text-xs text-stone-500 mt-0.5">{c.phone}</p>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileText className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Cotizaciones recientes
                </CardTitle>
                <CardDescription>Haz clic en cualquiera para abrir su detalle.</CardDescription>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onNavigate?.('cotizaciones')}
              >
                Ver todas
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {recent.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-stone-300 bg-stone-50 p-6 text-center">
                <FileText className="h-7 w-7 text-stone-400" aria-hidden="true" />
                <p className="text-sm text-stone-500">Aún no hay cotizaciones.</p>
                <Button
                  size="sm"
                  onClick={() => onNavigate?.('cotizador')}
                  className="bg-brand-600 text-white hover:bg-brand-700"
                >
                  <Calculator className="w-4 h-4" aria-hidden="true" />
                  Cotizar proyecto
                </Button>
              </div>
            ) : (
              <ul className="space-y-2">
                {recent.map((q) => {
                  const units = q.items.reduce((acc, it) => acc + it.qty, 0);
                  const isDist = q.source === 'DISTRIBUIDOR';
                  const partyLabel =
                    isDist && q.client
                      ? `${q.client.company || q.client.name} (${q.clientName})`
                      : q.clientName;
                  return (
                    <li key={q.id}>
                      <button
                        type="button"
                        onClick={() => openOrder(q.id)}
                        className="w-full rounded-lg border border-stone-200 bg-white p-3 text-left transition-colors hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        aria-label={`Ver cotización ${q.folio} de ${partyLabel}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-bold text-stone-900">{q.folio}</span>
                            {q.orderCode && (
                              <span className="rounded-full bg-emerald-100 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                                {q.orderCode}
                              </span>
                            )}
                          </div>
                          <Badge
                            variant="outline"
                            className={cn('shrink-0', STATUS_BADGE_CLASS[q.status])}
                          >
                            {STATUS_LABELS[q.status]}
                          </Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                          <span className="min-w-0 truncate text-xs text-stone-500">
                            {partyLabel} · {formatDate(q.createdAt)} ·{' '}
                            {q.kind === 'MAQUILA'
                              ? `Maquila · ${q.maquilaLines.length} mat.`
                              : units === 1
                                ? '1 mueble'
                                : `${units} muebles`}
                          </span>
                          <span className="inline-flex items-center gap-1 text-sm font-semibold text-stone-900 tabular-nums">
                            {money(billableTotal(q))}
                            <ChevronRight className="h-4 w-4 text-stone-400" aria-hidden="true" />
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Fila 4: Catálogo y auditoría colapsable */}
      <Collapsible open={auditOpen} onOpenChange={setAuditOpen}>
        <Card>
          <CardHeader className="py-3">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
              >
                <div className="flex items-center gap-2">
                  <ListChecks className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  <span className="text-sm font-semibold text-stone-900">
                    Catálogo y auditoría de datos
                  </span>
                  {!loading && alerts.length === 0 && (
                    <Badge
                      variant="outline"
                      className="border-emerald-200 bg-emerald-50 text-emerald-700 text-[11px]"
                    >
                      Sin pendientes
                    </Badge>
                  )}
                  {!loading && alerts.length > 0 && (
                    <Badge
                      variant="outline"
                      className="border-amber-200 bg-amber-50 text-amber-800 text-[11px]"
                    >
                      {alerts.length} {alerts.length === 1 ? 'alerta' : 'alertas'}
                    </Badge>
                  )}
                </div>
                <ChevronDown
                  className={cn(
                    'h-4 w-4 text-stone-400 transition-transform',
                    auditOpen && 'rotate-180'
                  )}
                  aria-hidden
                />
              </button>
            </CollapsibleTrigger>
          </CardHeader>
          <CollapsibleContent>
            <CardContent className="space-y-4 pt-0">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {CATALOG_KPIS.map((kpi) => {
                  const Icon = kpi.icon;
                  return (
                    <div
                      key={kpi.key}
                      className="flex items-center gap-2.5 rounded-lg border border-stone-200 bg-stone-50/70 p-3"
                    >
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-amber-50 text-amber-700"
                        aria-hidden="true"
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] font-medium uppercase leading-tight tracking-wide text-stone-500">
                          {kpi.label}
                        </p>
                        <p className="text-lg font-bold leading-tight tabular-nums">
                          {num(data?.[kpi.key] ?? 0, 0)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {alerts.length === 0 ? (
                <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                  <p className="text-xs text-emerald-800">
                    Todo listo para cotizar. El catálogo, los despieces y los parámetros están
                    completos.
                  </p>
                </div>
              ) : (
                <ul className="max-h-60 space-y-2 overflow-y-auto pr-1" aria-label="Alertas de auditoría">
                  {alerts.map((a, i) => (
                    <li
                      key={`${a.level}-${i}`}
                      className={cn(
                        'flex items-start gap-2.5 rounded-lg border p-2.5',
                        a.level === 'error'
                          ? 'border-red-200 bg-red-50'
                          : 'border-amber-200 bg-amber-50'
                      )}
                    >
                      {a.level === 'error' ? (
                        <AlertCircle
                          className="mt-0.5 h-4 w-4 shrink-0 text-red-600"
                          aria-hidden="true"
                        />
                      ) : (
                        <AlertTriangle
                          className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0">
                        <p
                          className={cn(
                            'text-xs font-medium',
                            a.level === 'error' ? 'text-red-800' : 'text-amber-800'
                          )}
                        >
                          {a.message}
                        </p>
                        {a.detail && <p className="mt-0.5 text-[11px] text-stone-600">{a.detail}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
    </div>
  );
}
