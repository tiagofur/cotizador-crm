'use client';

/* Reporte de cobros por periodo y cliente. Cada movimiento cuenta en la fecha en que ocurrió;
   una reversa resta en su propia fecha. Ver docs/COBROS.md. */
import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { money, formatDate } from '@/lib/format';
import { PAYMENT_METHOD_LABELS, type PaymentBreakdown, type PaymentMethod, type PaymentReport } from '@/lib/payments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface Movement {
  id: string;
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
      <TableCell className={cn('text-right tabular-nums text-rose-700', className)}>{b.reversed > 0 ? `−${money(b.reversed)}` : money(0)}</TableCell>
      <TableCell className={cn('text-right tabular-nums font-semibold', className)}>{money(b.net)}</TableCell>
    </>
  );
}

export default function PaymentsTab(_props: TabProps) {
  const clients = useAppStore((s) => s.clients);
  const fetchClients = useAppStore((s) => s.fetchClients);
  const now = new Date();
  const [from, setFrom] = useState(dayInput(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(dayInput(now));
  const [clientId, setClientId] = useState(ALL);
  // El reporte guarda para qué consulta se pidió: "cargando" es que aún no llegó el de la actual
  const [result, setResult] = useState<{ key: string; data: ReportResponse | null; error: string | null } | null>(null);

  useEffect(() => {
    if (clients.length === 0) void fetchClients();
  }, [clients.length, fetchClients]);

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
        setResult(res.ok ? { key: currentKey, data: body, error: null } : { key: currentKey, data: null, error: body?.error ?? 'No se pudo cargar el reporte' });
      })
      .catch(() => !cancelled && setResult({ key: currentKey, data: null, error: 'No se pudo cargar el reporte' }));
    return () => {
      cancelled = true;
    };
  }, [currentKey]);

  // Vencidos: no dependen de los filtros del reporte; se piden al abrir la pestaña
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
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="rep-from" className="text-[11px]">Desde</Label>
            <Input id="rep-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="h-8 w-[150px] text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="rep-to" className="text-[11px]">Hasta</Label>
            <Input id="rep-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="h-8 w-[150px] text-xs" />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">Cliente</Label>
            <Select value={clientId} onValueChange={setClientId}>
              <SelectTrigger className="h-8 w-[220px] text-xs" aria-label="Filtrar por cliente"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Todos los clientes</SelectItem>
                {clients.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            disabled={!data || data.movements.length === 0}
            onClick={() => {
              window.location.href = query('xlsx');
              toast.success('Descargando el reporte en Excel');
            }}
          >
            <Download className="h-3.5 w-3.5" aria-hidden /> Descargar Excel
          </Button>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-stone-400" aria-label="Cargando" />}
        </CardContent>
      </Card>

      {overdue && overdue.orders.length > 0 && (
        <Card className="border-rose-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-rose-800">
              Pagos vencidos · {money(overdue.totalOverdue)} en {overdue.orders.length} {overdue.orders.length === 1 ? 'pedido' : 'pedidos'}
            </CardTitle>
            <CardDescription className="text-xs">
              Vencimientos acordados cuya fecha ya pasó sin cubrirse. Lo cobrado se aplica primero al vencimiento más antiguo.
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
                </TableRow>
              </TableHeader>
              <TableBody>
                {overdue.orders.map((o) => (
                  <TableRow key={o.quotationId}>
                    <TableCell className="whitespace-nowrap">{o.orderCode ?? o.folio}</TableCell>
                    <TableCell className="max-w-[180px] truncate" title={o.clientName}>{o.clientName}</TableCell>
                    <TableCell className="whitespace-nowrap">{o.oldestDueDate ? formatDate(o.oldestDueDate) : ''}</TableCell>
                    <TableCell className="text-right tabular-nums">{o.daysLate} {o.daysLate === 1 ? 'día' : 'días'}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-rose-700">{money(o.overdueAmount)}</TableCell>
                  </TableRow>
                ))}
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
              ['Revertido', data.totals.reversed > 0 ? `−${money(data.totals.reversed)}` : money(0), 'text-rose-700'],
              ['Neto del periodo', money(data.totals.net), 'text-stone-900'],
              ['Movimientos', String(data.totals.count), 'text-stone-700'],
            ].map(([label, value, color]) => (
              <div key={label} className="rounded-lg border border-stone-200 bg-white p-3 text-center">
                <dt className="text-[11px] text-stone-500">{label}</dt>
                <dd className={cn('text-lg font-semibold tabular-nums', color)}>{value}</dd>
              </div>
            ))}
          </dl>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Por medio de pago</CardTitle></CardHeader>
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
              <CardHeader className="pb-2"><CardTitle className="text-sm">Por cliente</CardTitle></CardHeader>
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
                          <TableCell className="max-w-[180px] truncate" title={c.clientName}>{c.clientName}</TableCell>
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
            <CardHeader className="pb-2"><CardTitle className="text-sm">Movimientos</CardTitle></CardHeader>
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
                      <TableRow key={m.id}>
                        <TableCell className="whitespace-nowrap">{formatDate(m.paidAt)}</TableCell>
                        <TableCell className="whitespace-nowrap">{m.orderCode ?? m.folio}</TableCell>
                        <TableCell className="max-w-[160px] truncate" title={m.clientName}>{m.clientName}</TableCell>
                        <TableCell>{PAYMENT_METHOD_LABELS[m.method] ?? m.method}{m.kind === 'REVERSA' ? ' · Reversa' : ''}</TableCell>
                        <TableCell className="max-w-[220px] truncate text-stone-500" title={m.reason ?? m.reference ?? ''}>{m.reason ?? m.reference ?? ''}</TableCell>
                        <TableCell className={cn('text-right tabular-nums', m.kind === 'REVERSA' && 'text-rose-700')}>
                          {m.kind === 'REVERSA' ? '−' : ''}{money(m.amount)}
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
