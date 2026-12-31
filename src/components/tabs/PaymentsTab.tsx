'use client';

/* Reporte de cobros por periodo y cliente, atajos de fecha, pagos vencidos y saldos por cobrar.
   Cada movimiento cuenta en la fecha en que ocurrió; una reversa resta en su propia fecha. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { formatDate, money } from '@/lib/format';
import {
  PAYMENT_METHOD_LABELS,
  billableTotal,
  type PaymentBreakdown,
  type PaymentMethod,
  type PaymentReport,
} from '@/lib/payments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import ClientCombobox from '@/components/crm/client-combobox';
import { cn } from '@/lib/utils';

interface Movement {
  id: string;
  quotationId: string;
  kind: 'COBRO' | 'REVERSA';
  amount: number;
  method: PaymentMethod;
  paidAt: string;
  reference: string | null;
  note: string | null;
  reason: string | null;
  createdByName: string | null;
  folio: string;
  orderCode: string | null;
  clientName: string;
}
type ReportResponse = PaymentReport & { movements: Movement[] };
interface OverdueOrder {
  quotationId: string;
  folio: string;
  orderCode: string | null;
  clientName: string;
  overdueAmount: number;
  oldestDueDate: string | null;
  daysLate: number;
}
interface OverdueResponse {
  totalOverdue: number;
  orders: OverdueOrder[];
}

const ALL = '__all__';
const dayInput = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function Totals({ b, className }: { b: PaymentBreakdown; className?: string }) {
  return (
    <>
      <TableCell className={cn('text-right tabular-nums', className)}>{money(b.collected)}</TableCell>
      <TableCell className={cn('text-right tabular-nums text-rose-700', className)}>
        {b.reversed > 0 ? `−${money(b.reversed)}` : money(0)}
      </TableCell>
      <TableCell className={cn('text-right tabular-nums font-semibold', className)}>
        {money(b.net)}
      </TableCell>
    </>
  );
}

export default function PaymentsTab({ onNavigate }: TabProps) {
  const clients = useAppStore((s) => s.clients);
  const quotations = useAppStore((s) => s.quotations);
  const fetchClients = useAppStore((s) => s.fetchClients);
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);

  const now = new Date();
  const [from, setFrom] = useState(dayInput(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(dayInput(now));
  const [clientId, setClientId] = useState(ALL);
  const [result, setResult] = useState<{
    key: string;
    data: ReportResponse | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (clients.length === 0) void fetchClients();
  }, [clients.length, fetchClients]);

  const applyPreset = (preset: 'today' | 'week' | 'month' | 'last_month' | '90d') => {
    const d = new Date();
    const end = dayInput(d);
    if (preset === 'today') {
      setFrom(end);
      setTo(end);
    } else if (preset === 'week') {
      const start = new Date(d);
      const day = start.getDay();
      const diff = day === 0 ? 6 : day - 1;
      start.setDate(start.getDate() - diff);
      setFrom(dayInput(start));
      setTo(end);
    } else if (preset === 'month') {
      setFrom(dayInput(new Date(d.getFullYear(), d.getMonth(), 1)));
      setTo(end);
    } else if (preset === 'last_month') {
      setFrom(dayInput(new Date(d.getFullYear(), d.getMonth() - 1, 1)));
      setTo(dayInput(new Date(d.getFullYear(), d.getMonth(), 0)));
    } else {
      const start = new Date(d);
      start.setDate(start.getDate() - 90);
      setFrom(dayInput(start));
      setTo(end);
    }
  };

  const openOrder = (quotationId: string) => {
    setOpenQuotationId(quotationId);
    onNavigate?.('cotizaciones');
  };

  const query = useCallback(
    (format?: 'xlsx') => {
      const sp = new URLSearchParams();
      if (from) sp.set('from', from);
      if (to) sp.set('to', to);
      if (clientId !== ALL) sp.set('clientId', clientId);
      if (format) sp.set('format', format);
      return `/api/payments/report?${sp.toString()}`;
    },
    [from, to, clientId]
  );
  const currentKey = query();

  useEffect(() => {
    let cancelled = false;
    fetch(currentKey, { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        setResult(
          res.ok
            ? { key: currentKey, data: body, error: null }
            : {
                key: currentKey,
                data: null,
                error: body?.error ?? 'No se pudo cargar el reporte',
              }
        );
      })
      .catch(
        () =>
          !cancelled &&
          setResult({ key: currentKey, data: null, error: 'No se pudo cargar el reporte' })
      );
    return () => {
      cancelled = true;
    };
  }, [currentKey]);

  const [overdue, setOverdue] = useState<OverdueResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/payments/overdue', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => !cancelled && setOverdue(body))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  /* Cuentas por cobrar: todos los pedidos activos con saldo pendiente */
  const receivables = useMemo(() => {
    return quotations
      .filter(
        (q) =>
          q.orderCode &&
          q.status !== 'CANCELADA' &&
          (q.summary?.balance ?? 0) > 0.005 &&
          (clientId === ALL || q.clientId === clientId)
      )
      .sort((a, b) => {
        const oa = a.summary?.hasOverdueDue ? 0 : 1;
        const ob = b.summary?.hasOverdueDue ? 0 : 1;
        return oa - ob || (b.summary?.balance ?? 0) - (a.summary?.balance ?? 0);
      });
  }, [quotations, clientId]);

  const totalReceivable = useMemo(
    () => receivables.reduce((s, q) => s + (q.summary?.balance ?? 0), 0),
    [receivables]
  );

  const loading = !result || result.key !== currentKey;
  const data = result?.key === currentKey ? result.data : (result?.data ?? null);
  const error = result?.key === currentKey ? result.error : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Cobros por periodo y cliente</CardTitle>
          <CardDescription className="text-xs">
            Cada movimiento cuenta en la fecha en que ocurrió; una reversa resta en su propia fecha.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['today', 'Hoy'],
                ['week', 'Esta semana'],
                ['month', 'Este mes'],
                ['last_month', 'Mes pasado'],
                ['90d', 'Últimos 90 días'],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => applyPreset(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="rep-from" className="text-[11px]">
                Desde
              </Label>
              <Input
                id="rep-from"
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
                className="h-9 w-[150px] text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rep-to" className="text-[11px]">
                Hasta
              </Label>
              <Input
                id="rep-to"
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
                className="h-9 w-[150px] text-xs"
              />
            </div>
            <div className="space-y-1 w-[240px]">
              <Label className="text-[11px]">Cliente</Label>
              <ClientCombobox
                clients={clients}
                value={clientId}
                onChange={setClientId}
                emptyValue={ALL}
                emptyLabel="Todos los clientes"
                ariaLabel="Filtrar por cliente"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 text-xs"
              disabled={!data || data.movements.length === 0}
              onClick={() => {
                window.location.href = query('xlsx');
                toast.success('Descargando el reporte en Excel');
              }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden /> Descargar Excel
            </Button>
            {loading && <Loader2 className="h-4 w-4 animate-spin text-stone-400" aria-label="Cargando" />}
          </div>
        </CardContent>
      </Card>

      {overdue && overdue.orders.length > 0 && (
        <Card className="border-rose-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-rose-800">
              Pagos vencidos · {money(overdue.totalOverdue)} en {overdue.orders.length}{' '}
              {overdue.orders.length === 1 ? 'pedido' : 'pedidos'}
            </CardTitle>
            <CardDescription className="text-xs">
              Haz clic en cualquier fila para abrir el pedido y registrar el cobro.
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table className="min-w-[560px]" aria-label="Pedidos con pagos vencidos">
              <TableHeader>
                <TableRow>
                  <TableHead>Pedido</TableHead>
                  <TableHead>Cliente</TableHead>
                  <TableHead>Vence desde</TableHead>
                  <TableHead className="text-right">Atraso</TableHead>
                  <TableHead className="text-right">Vencido</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {overdue.orders.map((o) => (
                  <TableRow
                    key={o.quotationId}
                    onClick={() => openOrder(o.quotationId)}
                    className="cursor-pointer hover:bg-rose-50/60"
                  >
                    <TableCell className="whitespace-nowrap font-semibold text-amber-700">
                      {o.orderCode ?? o.folio}
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate" title={o.clientName}>
                      {o.clientName}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {o.oldestDueDate ? formatDate(o.oldestDueDate) : ''}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {o.daysLate} {o.daysLate === 1 ? 'día' : 'días'}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-rose-700">
                      {money(o.overdueAmount)}
                    </TableCell>
                    <TableCell className="text-right">
                      <ChevronRight className="h-4 w-4 text-stone-400 inline" aria-hidden />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Cuentas por cobrar: vigentes + vencidos */}
      {receivables.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center justify-between gap-2">
              <span>Saldos por cobrar ({receivables.length})</span>
              <span className="font-bold tabular-nums text-amber-700">
                {money(totalReceivable)}
              </span>
            </CardTitle>
            <CardDescription className="text-xs">
              Pedidos activos con saldo pendiente (incluye vigentes y vencidos). Haz clic para abrir.
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table className="min-w-[600px]" aria-label="Saldos por cobrar">
              <TableHeader>
                <TableRow>
                  <TableHead>Pedido</TableHead>
                  <TableHead>Cliente</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Cobrado</TableHead>
                  <TableHead className="text-right">Saldo</TableHead>
                  <TableHead className="text-center">Estado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {receivables.map((q) => {
                  const party =
                    q.source === 'DISTRIBUIDOR' && q.client
                      ? q.client.company || q.client.name
                      : q.clientName;
                  return (
                    <TableRow
                      key={q.id}
                      onClick={() => openOrder(q.id)}
                      className="cursor-pointer hover:bg-stone-50"
                    >
                      <TableCell className="whitespace-nowrap font-semibold text-amber-700">
                        {q.orderCode ?? q.folio}
                      </TableCell>
                      <TableCell className="max-w-[180px] truncate" title={party}>
                        {party}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-stone-600">
                        {money(billableTotal(q))}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-emerald-700">
                        {money(q.summary?.paidNet ?? 0)}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums text-amber-700">
                        {money(q.summary?.balance ?? 0)}
                      </TableCell>
                      <TableCell className="text-center">
                        {q.summary?.hasOverdueDue ? (
                          <Badge variant="outline" className="border-rose-200 bg-rose-50 text-[10px] text-rose-700">
                            Vencido
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="border-amber-200 bg-amber-50 text-[10px] text-amber-800">
                            Vigente
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {error && <p className="text-sm text-rose-600">{error}</p>}

      {data && (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['Cobrado', money(data.totals.collected), 'text-emerald-700'],
              [
                'Revertido',
                data.totals.reversed > 0 ? `−${money(data.totals.reversed)}` : money(0),
                'text-rose-700',
              ],
              ['Neto del periodo', money(data.totals.net), 'text-stone-900'],
              ['Movimientos', String(data.totals.count), 'text-stone-700'],
            ].map(([label, value, color]) => (
              <div
                key={label}
                className="rounded-lg border border-stone-200 bg-white p-3 text-center"
              >
                <dt className="text-[11px] text-stone-500">{label}</dt>
                <dd className={cn('text-lg font-semibold tabular-nums', color)}>{value}</dd>
              </div>
            ))}
          </dl>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Por medio de pago</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Medio</TableHead>
                      <TableHead className="text-right">Cobrado</TableHead>
                      <TableHead className="text-right">Revertido</TableHead>
                      <TableHead className="text-right">Neto</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.byMethod.map((m) => (
                      <TableRow key={m.method}>
                        <TableCell>{PAYMENT_METHOD_LABELS[m.method]}</TableCell>
                        <Totals b={m} />
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Por cliente</CardTitle>
              </CardHeader>
              <CardContent>
                {data.byClient.length === 0 ? (
                  <p className="text-xs text-stone-500">Sin cobros en este periodo.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Cliente</TableHead>
                        <TableHead className="text-right">Cobrado</TableHead>
                        <TableHead className="text-right">Revertido</TableHead>
                        <TableHead className="text-right">Neto</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.byClient.map((c) => (
                        <TableRow key={c.key}>
                          <TableCell className="max-w-[180px] truncate" title={c.clientName}>
                            {c.clientName}
                          </TableCell>
                          <Totals b={c} />
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Movimientos</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {data.movements.length === 0 ? (
                <p className="text-xs text-stone-500">No hay movimientos con estos filtros.</p>
              ) : (
                <Table className="min-w-[760px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Fecha</TableHead>
                      <TableHead>Pedido</TableHead>
                      <TableHead>Cliente</TableHead>
                      <TableHead>Medio</TableHead>
                      <TableHead>Referencia / motivo</TableHead>
                      <TableHead className="text-right">Importe</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.movements.map((m) => (
                      <TableRow
                        key={m.id}
                        onClick={() => openOrder(m.quotationId)}
                        className="cursor-pointer hover:bg-stone-50"
                      >
                        <TableCell className="whitespace-nowrap">{formatDate(m.paidAt)}</TableCell>
                        <TableCell className="whitespace-nowrap font-semibold text-amber-700">
                          {m.orderCode ?? m.folio}
                        </TableCell>
                        <TableCell className="max-w-[160px] truncate" title={m.clientName}>
                          {m.clientName}
                        </TableCell>
                        <TableCell>
                          {PAYMENT_METHOD_LABELS[m.method] ?? m.method}
                          {m.kind === 'REVERSA' ? ' · Reversa' : ''}
                        </TableCell>
                        <TableCell
                          className="max-w-[220px] truncate text-stone-500"
                          title={m.reason ?? m.reference ?? ''}
                        >
                          {m.reason ?? m.reference ?? ''}
                        </TableCell>
                        <TableCell
                          className={cn(
                            'text-right tabular-nums',
                            m.kind === 'REVERSA' && 'text-rose-700'
                          )}
                        >
                          {m.kind === 'REVERSA' ? '−' : ''}
                          {money(m.amount)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
