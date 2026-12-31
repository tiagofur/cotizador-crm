'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  BarChart3,
  Banknote,
  Download,
  Lock,
  RefreshCw,
  TrendingUp,
  Truck,
  Wrench,
} from 'lucide-react';
import type { TabProps } from '@/app/page';
import { money } from '@/lib/format';
import { PAYMENT_METHOD_LABELS } from '@/lib/payments';
import {
  REPORT_PERIODS,
  REPORT_PERIOD_LABELS,
  type ExecutiveReportDTO,
  type ReportPeriod,
} from '@/lib/reports';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const STATUS_LABELS: Record<string, string> = {
  SOLICITUD: 'Solicitud',
  BORRADOR: 'Borrador',
  ENVIADA: 'Enviada',
  ACEPTADA: 'Aceptada',
  RECHAZADA: 'Rechazada',
  POR_APROBAR: 'Por aprobar',
  PRODUCCION: 'En producción',
  TERMINADO: 'Terminado',
  ENTREGADA: 'Entregada',
  CANCELADA: 'Cancelada',
};

export default function ReportsTab({ onNavigate }: TabProps) {
  const [period, setPeriod] = useState<ReportPeriod>('month');
  const [report, setReport] = useState<ExecutiveReportDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const loadReport = useCallback(async (p: ReportPeriod) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/reports?period=${encodeURIComponent(p)}`, { cache: 'no-store' });
      const json = (await res.json().catch(() => null)) as ExecutiveReportDTO | { error?: string } | null;
      if (!res.ok || !json || !('sales' in json)) {
        throw new Error((json && 'error' in json && json.error) || 'No se pudo cargar el reporte');
      }
      setReport(json);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al cargar el reporte');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport(period);
  }, [period, loadReport]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await fetch(`/api/reports/export?period=${encodeURIComponent(period)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || 'No se pudo exportar el Excel');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `reporte-ejecutivo-${period}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('Excel descargado');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al exportar Excel');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Encabezado */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Reportes ejecutivos</h2>
          <p className="text-sm text-stone-500">
            Ventas por línea, márgenes, conversión, cartera por cobrar y operación consolidada.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap rounded-lg border border-stone-200 bg-white p-0.5">
            {REPORT_PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  period === p ? 'bg-brand-600 text-white' : 'text-stone-600 hover:bg-stone-50'
                )}
              >
                {REPORT_PERIOD_LABELS[p]}
              </button>
            ))}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadReport(period)}
            disabled={loading}
            className="h-8 bg-white"
            aria-label="Actualizar reporte"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden />
          </Button>

          <Button
            type="button"
            size="sm"
            onClick={() => void handleExport()}
            disabled={exporting || loading}
            className="h-8 bg-emerald-700 text-white hover:bg-emerald-800"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            {exporting ? 'Exportando…' : 'Exportar Excel'}
          </Button>
        </div>
      </div>

      {report && (
        <p className="text-xs text-stone-500">
          Periodo: <span className="font-semibold text-stone-700">{report.periodLabel}</span> (
          {report.fromDay ?? 'Inicio'} al {report.toDay})
        </p>
      )}

      {loading && !report ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
        </div>
      ) : report ? (
        <div className="space-y-5">
          {/* KPIs superiores */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">Ventas con IVA ({report.periodLabel})</CardDescription>
                <CardTitle className="text-2xl tabular-nums">{money(report.sales.salesWithIva)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-500">
                {report.sales.ordersCount} pedido{report.sales.ordersCount === 1 ? '' : 's'} · Sin IVA{' '}
                {money(report.sales.salesSubtotal)}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">Conversión</CardDescription>
                <CardTitle className="text-2xl tabular-nums">{report.conversion.conversionRate}%</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-500">
                {report.conversion.convertedOrders} de {report.conversion.totalQuotations} cotizaciones
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">Cobrado neto (periodo)</CardDescription>
                <CardTitle className="text-2xl tabular-nums text-emerald-700">
                  {money(report.receivables.periodCashflow.totals.net)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-500">
                Cartera viva: {money(report.receivables.totalReceivable)}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">Vencido por cobrar (vivo)</CardDescription>
                <CardTitle
                  className={cn(
                    'text-2xl tabular-nums',
                    report.receivables.overdueAmount > 0 ? 'text-rose-600' : 'text-stone-900'
                  )}
                >
                  {money(report.receivables.overdueAmount)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-500">
                {report.receivables.overdueOrdersCount} pedido(s) con vencimiento atrasado
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* 1. Ventas por línea */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BarChart3 className="h-4 w-4 text-brand-600" aria-hidden />
                  1. Ventas por línea
                </CardTitle>
                <CardDescription>Cocinas, Maquila y Distribuidores en el periodo.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {report.sales.byLine.map((line) => (
                  <div key={line.line} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-stone-800">{line.label}</span>
                      <span className="tabular-nums text-stone-600">
                        {line.ordersCount} ped. · <strong>{money(line.salesWithIva)}</strong> ({line.sharePercent}%)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-stone-100">
                      <div
                        className="h-full rounded-full bg-brand-600 transition-all"
                        style={{ width: `${Math.min(100, Math.max(0, line.sharePercent))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* 2. Márgenes brutos */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <TrendingUp className="h-4 w-4 text-emerald-700" aria-hidden />
                  2. Márgenes brutos
                </CardTitle>
                <CardDescription>Comparativo venta neta (sin IVA) vs costo directo.</CardDescription>
              </CardHeader>
              <CardContent>
                {report.margins ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-center">
                      <div>
                        <p className="text-[11px] text-stone-500">Costo directo</p>
                        <p className="text-sm font-bold tabular-nums text-stone-900">
                          {money(report.margins.costTotal)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-stone-500">Margen bruto</p>
                        <p className="text-sm font-bold tabular-nums text-emerald-700">
                          {money(report.margins.grossMargin)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-stone-500">Margen %</p>
                        <p className="text-sm font-bold tabular-nums text-stone-900">
                          {report.margins.marginPercent}%
                        </p>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 text-left text-stone-500">
                            <th className="py-1.5 font-medium">Línea</th>
                            <th className="py-1.5 text-right font-medium">Venta neta</th>
                            <th className="py-1.5 text-right font-medium">Costo</th>
                            <th className="py-1.5 text-right font-medium">Margen</th>
                            <th className="py-1.5 text-right font-medium">%</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {report.margins.byLine.map((m) => (
                            <tr key={m.line}>
                              <td className="py-1.5 font-medium text-stone-800">{m.label}</td>
                              <td className="py-1.5 text-right tabular-nums">{money(m.salesSubtotal)}</td>
                              <td className="py-1.5 text-right tabular-nums text-stone-500">{money(m.costTotal)}</td>
                              <td className="py-1.5 text-right tabular-nums font-semibold text-emerald-700">
                                {money(m.grossMargin)}
                              </td>
                              <td className="py-1.5 text-right tabular-nums">{m.marginPercent}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 p-4 text-xs text-stone-600">
                    <Lock className="h-4 w-4 shrink-0 text-stone-400" aria-hidden />
                    Los costos directos y márgenes brutos son visibles únicamente para administradores.
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* 3. Conversión por estado */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">3. Conversión de cotizaciones</CardTitle>
                <CardDescription>Distribución por estado de documentos creados en el periodo.</CardDescription>
              </CardHeader>
              <CardContent>
                {report.conversion.byStatus.length === 0 ? (
                  <p className="py-4 text-center text-xs text-stone-500">Sin cotizaciones en este periodo.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 text-left text-stone-500">
                          <th className="py-1.5 font-medium">Estado</th>
                          <th className="py-1.5 text-right font-medium">Cantidad</th>
                          <th className="py-1.5 text-right font-medium">Monto</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {report.conversion.byStatus.map((row) => (
                          <tr key={row.status}>
                            <td className="py-1.5 font-medium text-stone-800">
                              {STATUS_LABELS[row.status] ?? row.status}
                            </td>
                            <td className="py-1.5 text-right tabular-nums">{row.count}</td>
                            <td className="py-1.5 text-right tabular-nums">{money(row.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* 4. Cartera y vencimientos */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Banknote className="h-4 w-4 text-emerald-700" aria-hidden />
                  4. Cartera y flujo de cobros
                </CardTitle>
                <CardDescription>
                  Movimientos reales del periodo (restando reversas) y saldos vivos por cobrar.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  {report.receivables.periodCashflow.byMethod.map((m) => (
                    <div key={m.method} className="rounded-lg border border-stone-200 bg-stone-50 p-2">
                      <p className="text-[11px] text-stone-500">{PAYMENT_METHOD_LABELS[m.method]}</p>
                      <p className="font-bold tabular-nums text-stone-900">{money(m.net)}</p>
                      <p className="text-[10px] text-stone-400">{m.count} mov.</p>
                    </div>
                  ))}
                </div>

                <p className="text-xs text-stone-600">
                  Próximos 7 días: <strong>{report.receivables.upcomingDuesCount}</strong> vencimiento(s) por{' '}
                  <strong>{money(report.receivables.upcomingDuesAmount)}</strong>.
                </p>

                {report.receivables.topDebtors.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 text-left text-stone-500">
                          <th className="py-1.5 font-medium">Pedido</th>
                          <th className="py-1.5 font-medium">Cliente</th>
                          <th className="py-1.5 text-right font-medium">Saldo</th>
                          <th className="py-1.5 text-right font-medium">Vencido</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {report.receivables.topDebtors.map((d) => (
                          <tr key={d.quotationId} className="hover:bg-stone-50">
                            <td className="py-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onNavigate?.('cotizaciones', { cot: d.orderCode ?? d.folio })
                                }
                                className="font-semibold text-brand-700 hover:underline"
                              >
                                {d.orderCode ?? d.folio}
                              </button>
                            </td>
                            <td className="py-1.5 max-w-[140px] truncate text-stone-700">{d.clientName}</td>
                            <td className="py-1.5 text-right tabular-nums">{money(d.pending)}</td>
                            <td
                              className={cn(
                                'py-1.5 text-right tabular-nums',
                                d.overdueAmount > 0 ? 'font-semibold text-rose-600' : 'text-stone-400'
                              )}
                            >
                              {d.overdueAmount > 0 ? `${money(d.overdueAmount)} (${d.daysLate}d)` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* 5. Operación, entregas y posventa */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Truck className="h-4 w-4 text-sky-700" aria-hidden />
                5. Operación, entregas y posventa
              </CardTitle>
              <CardDescription>
                Pedidos en producción/atrasados, entregas parciales pendientes e incidencias de garantía.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6 text-center text-xs">
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                  <p className="text-[11px] text-stone-500">En producción</p>
                  <p className="text-lg font-bold tabular-nums">{report.operations.ordersInProduction}</p>
                </div>
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                  <p className="text-[11px] text-stone-500">Terminados</p>
                  <p className="text-lg font-bold tabular-nums">{report.operations.ordersReady}</p>
                </div>
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
                  <p className="text-[11px] text-rose-700">Atrasados</p>
                  <p className="text-lg font-bold tabular-nums text-rose-700">
                    {report.operations.delayedOrdersCount}
                  </p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
                  <p className="text-[11px] text-amber-800">Entregas parciales</p>
                  <p className="text-lg font-bold tabular-nums text-amber-900">
                    {report.operations.partialDeliveriesCount}
                  </p>
                </div>
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                  <p className="text-[11px] text-stone-500">Uds. por entregar</p>
                  <p className="text-lg font-bold tabular-nums">{report.operations.pendingDeliveryUnits}</p>
                </div>
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                  <p className="text-[11px] text-stone-500">Posventa abierta</p>
                  <p className="text-lg font-bold tabular-nums">
                    {report.operations.warrantyOpenCount + report.operations.warrantyScheduledCount}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600">
                <span className="inline-flex items-center gap-1">
                  <Wrench className="h-3.5 w-3.5 text-stone-400" aria-hidden />
                  Resueltos en periodo: <strong>{report.operations.warrantyResolvedInPeriodCount}</strong>
                </span>
                <span>
                  Trabajos correctivos: <strong>{report.operations.correctiveWorksCount}</strong>
                </span>
                {report.operations.correctiveInternalCost !== null && (
                  <span>
                    Costo interno correctivo:{' '}
                    <strong>{money(report.operations.correctiveInternalCost)}</strong>
                  </span>
                )}
              </div>

              {report.showCosts && report.costVariance && (
                <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-3 space-y-2 text-xs">
                  <p className="font-semibold text-teal-900">
                    Desviación de compras y consumo en taller (solo ADMIN)
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-md border border-teal-100 bg-white p-2.5 space-y-1">
                      <p className="text-[11px] font-medium text-stone-500">
                        Compras recibidas ({report.costVariance.purchasesCount})
                      </p>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span>
                          Est. <strong>{money(report.costVariance.purchasesEstimatedTotal)}</strong> · Real{' '}
                          <strong>{money(report.costVariance.purchasesActualTotal)}</strong>
                        </span>
                        <span
                          className={cn(
                            'font-semibold tabular-nums',
                            report.costVariance.purchasesVariance > 0
                              ? 'text-rose-600'
                              : report.costVariance.purchasesVariance < 0
                                ? 'text-emerald-700'
                                : 'text-stone-600'
                          )}
                        >
                          {report.costVariance.purchasesVariance > 0 ? '+' : ''}
                          {money(report.costVariance.purchasesVariance)} (
                          {report.costVariance.purchasesVariancePercent}%)
                        </span>
                      </div>
                    </div>
                    <div className="rounded-md border border-teal-100 bg-white p-2.5 space-y-1">
                      <p className="text-[11px] font-medium text-stone-500">
                        Consumo real en taller ({report.costVariance.consumptionOrdersCount} pedido(s))
                      </p>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span>
                          Teór. <strong>{money(report.costVariance.consumptionTheoreticalCost)}</strong> · Real{' '}
                          <strong>{money(report.costVariance.consumptionActualCost)}</strong>
                        </span>
                        <span
                          className={cn(
                            'font-semibold tabular-nums',
                            report.costVariance.consumptionVariance > 0
                              ? 'text-rose-600'
                              : report.costVariance.consumptionVariance < 0
                                ? 'text-emerald-700'
                                : 'text-stone-600'
                          )}
                        >
                          {report.costVariance.consumptionVariance > 0 ? '+' : ''}
                          {money(report.costVariance.consumptionVariance)} (
                          {report.costVariance.consumptionVariancePercent}%)
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {report.operations.delayedOrders.length > 0 && (
                <div className="space-y-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                    <AlertTriangle className="h-3.5 w-3.5 text-rose-600" aria-hidden />
                    Pedidos atrasados o por vencer (cola FIFO)
                  </h4>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 text-left text-stone-500">
                          <th className="py-1.5 font-medium">#</th>
                          <th className="py-1.5 font-medium">Pedido</th>
                          <th className="py-1.5 font-medium">Cliente</th>
                          <th className="py-1.5 font-medium">Estado</th>
                          <th className="py-1.5 font-medium">Situación</th>
                          <th className="py-1.5 text-right font-medium">Saldo</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {report.operations.delayedOrders.map((o) => (
                          <tr key={o.quotationId} className="hover:bg-stone-50">
                            <td className="py-1.5 tabular-nums text-stone-500">{o.queuePosition}</td>
                            <td className="py-1.5">
                              <button
                                type="button"
                                onClick={() => onNavigate?.('cotizaciones', { cot: o.orderCode })}
                                className="font-semibold text-brand-700 hover:underline"
                              >
                                {o.orderCode}
                              </button>
                            </td>
                            <td className="py-1.5 text-stone-700">{o.clientName}</td>
                            <td className="py-1.5 text-stone-500">{STATUS_LABELS[o.status] ?? o.status}</td>
                            <td
                              className={cn(
                                'py-1.5 font-medium',
                                o.state === 'ATRASADO' ? 'text-rose-600' : 'text-amber-700'
                              )}
                            >
                              {o.label}
                            </td>
                            <td className="py-1.5 text-right tabular-nums">{money(o.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
