'use client';

/* Cobros de un pedido: anticipo y abonos, saldo (o saldo a favor) y reversas.
   El saldo viene del servidor (mismo cálculo que valida los cobros): ver docs/COBROS.md. */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Banknote, Undo2 } from 'lucide-react';
import { money, formatDate } from '@/lib/format';
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  type PaymentMethod,
  type PaymentSummary,
} from '@/lib/payments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import DuesSection from '@/components/quotes/dues-section';

interface PaymentRow {
  id: string;
  kind: 'COBRO' | 'REVERSA';
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  reason: string | null;
  paidAt: string;
  createdByName: string | null;
  reversed: boolean;
}

const STATUS_STYLE: Record<PaymentSummary['status'], string> = {
  SIN_COBROS: 'bg-stone-100 text-stone-700 border-stone-300',
  PARCIAL: 'bg-amber-100 text-amber-800 border-amber-300',
  PAGADO: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  SALDO_A_FAVOR: 'bg-sky-100 text-sky-800 border-sky-300',
};

const todayInput = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random());

export default function PaymentsPanel({
  quotationId,
  total,
  cancelled,
  onChanged,
}: {
  quotationId: string;
  /** Total vigente del pedido: al editarlo (revisión) el saldo se vuelve a pedir */
  total: number;
  cancelled: boolean;
  onChanged?: () => void;
}) {
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [error, setError] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('TRANSFERENCIA');
  const [paidAt, setPaidAt] = useState(todayInput());
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  // Una clave por intento de alta: un doble clic o un reintento no duplican el cobro
  const [idempotencyKey, setIdempotencyKey] = useState(newKey);
  const [saving, setSaving] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<PaymentRow | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/quotations/${quotationId}/payments`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setPayments(data.payments);
      setSummary(data.summary);
      setError(false);
    } catch {
      setError(true);
    }
  }, [quotationId, total]);

  useEffect(() => {
    void load();
  }, [load]);

  async function register() {
    const value = Number(amount.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) {
      toast.error('Escribe un importe mayor a cero');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: value,
          method,
          paidAt,
          reference: reference.trim() || undefined,
          note: note.trim() || undefined,
          idempotencyKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error ?? 'No se pudo registrar el cobro');
        return;
      }
      toast.success(`Cobro de ${money(value)} registrado`);
      setAmount('');
      setReference('');
      setNote('');
      setIdempotencyKey(newKey());
      await load();
      onChanged?.();
    } catch {
      toast.error('No se pudo registrar el cobro');
    } finally {
      setSaving(false);
    }
  }

  async function confirmReverse() {
    if (!reverseTarget) return;
    if (!reason.trim()) {
      toast.error('Escribe el motivo de la reversa');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/payments/${reverseTarget.id}/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim(), paidAt: todayInput() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error ?? 'No se pudo revertir el cobro');
        return;
      }
      toast.success('Cobro revertido');
      setReverseTarget(null);
      setReason('');
      await load();
      onChanged?.();
    } catch {
      toast.error('No se pudo revertir el cobro');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border border-stone-200 bg-white p-3 space-y-3" aria-label="Cobros del pedido">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-800">
          <Banknote className="h-4 w-4 text-emerald-700" aria-hidden /> Cobros
        </h3>
        {summary && (
          <Badge variant="outline" className={cn('text-[11px]', STATUS_STYLE[summary.status])}>
            {PAYMENT_STATUS_LABELS[summary.status]}
          </Badge>
        )}
      </div>

      {error && <p className="text-xs text-rose-600">No se pudieron cargar los cobros.</p>}

      {summary && (
        <dl className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-md bg-stone-50 p-2">
            <dt className="text-[11px] text-stone-500">Total vendido</dt>
            <dd className="text-sm font-semibold tabular-nums">{money(summary.total)}</dd>
          </div>
          <div className="rounded-md bg-stone-50 p-2">
            <dt className="text-[11px] text-stone-500">Cobrado</dt>
            <dd className="text-sm font-semibold tabular-nums text-emerald-700">{money(summary.collected)}</dd>
          </div>
          <div className={cn('rounded-md p-2', summary.creditBalance > 0 ? 'bg-sky-50' : 'bg-stone-50')}>
            <dt className="text-[11px] text-stone-500">{summary.creditBalance > 0 ? 'Saldo a favor' : 'Pendiente'}</dt>
            <dd className={cn('text-sm font-semibold tabular-nums', summary.creditBalance > 0 ? 'text-sky-700' : 'text-amber-700')}>
              {money(summary.creditBalance > 0 ? summary.creditBalance : summary.pending)}
            </dd>
          </div>
        </dl>
      )}

      {payments.length > 0 && (
        <ul className="divide-y divide-stone-100 text-xs">
          {payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <div className="min-w-0">
                <p className={cn('font-medium tabular-nums', p.kind === 'REVERSA' ? 'text-rose-700' : 'text-stone-800', p.reversed && 'line-through text-stone-400')}>
                  {p.kind === 'REVERSA' ? '−' : ''}
                  {money(p.amount)} · {PAYMENT_METHOD_LABELS[p.method] ?? p.method}
                  {p.kind === 'REVERSA' && ' · Reversa'}
                </p>
                <p className="text-[11px] text-stone-500">
                  {formatDate(p.paidAt)}
                  {p.reference ? ` · ${p.reference}` : ''}
                  {p.createdByName ? ` · ${p.createdByName}` : ''}
                  {p.reversed ? ' · revertido' : ''}
                </p>
                {(p.reason || p.note) && <p className="text-[11px] italic text-stone-500">«{p.reason ?? p.note}»</p>}
              </div>
              {p.kind === 'COBRO' && !p.reversed && (
                <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[11px] text-stone-600" onClick={() => setReverseTarget(p)}>
                  <Undo2 className="h-3 w-3" aria-hidden /> Revertir
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {payments.length === 0 && !error && <p className="text-xs text-stone-500">Aún no hay cobros registrados.</p>}

      {cancelled ? (
        <p className="text-xs text-stone-500">El pedido está cancelado: ya no se registran cobros, solo se pueden revertir.</p>
      ) : (
        <form
          className="grid grid-cols-2 gap-2 border-t border-stone-100 pt-3 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            void register();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="pay-amount" className="text-[11px]">Importe</Label>
            <Input id="pay-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-8 text-xs" />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">Medio</Label>
            <Select value={method} onValueChange={(v) => setMethod(v as PaymentMethod)}>
              <SelectTrigger className="h-8 text-xs" aria-label="Medio de pago"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.map((m) => (
                  <SelectItem key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="pay-date" className="text-[11px]">Fecha</Label>
            <Input id="pay-date" type="date" max={todayInput()} value={paidAt} onChange={(e) => setPaidAt(e.target.value)} className="h-8 text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pay-ref" className="text-[11px]">Referencia</Label>
            <Input id="pay-ref" placeholder="Folio, SPEI…" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} className="h-8 text-xs" />
          </div>
          <div className="col-span-2 space-y-1 sm:col-span-3">
            <Label htmlFor="pay-note" className="text-[11px]">Nota (opcional)</Label>
            <Input id="pay-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-xs" />
          </div>
          <div className="col-span-2 flex items-end sm:col-span-1">
            <Button type="submit" size="sm" disabled={saving} className="h-8 w-full bg-emerald-700 text-xs hover:bg-emerald-800">
              Registrar cobro
            </Button>
          </div>
        </form>
      )}

      <DuesSection
        quotationId={quotationId}
        total={total}
        cancelled={cancelled}
        refreshKey={`${summary?.collected ?? ''}|${payments.length}`}
      />

      <Dialog open={!!reverseTarget} onOpenChange={(o) => !o && (setReverseTarget(null), setReason(''))}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Revertir cobro</DialogTitle>
            <DialogDescription>
              {reverseTarget && `${money(reverseTarget.amount)} · ${PAYMENT_METHOD_LABELS[reverseTarget.method]} del ${formatDate(reverseTarget.paidAt)}. El cobro original no se borra: se registra una reversa enlazada.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="rev-reason" className="text-xs">Motivo (obligatorio)</Label>
            <Textarea id="rev-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} rows={3} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => (setReverseTarget(null), setReason(''))}>Cancelar</Button>
            <Button disabled={saving || !reason.trim()} onClick={() => void confirmReverse()} className="bg-rose-700 hover:bg-rose-800">
              Revertir cobro
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
