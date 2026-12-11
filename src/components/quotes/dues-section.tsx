'use client';

/* Vencimientos de pago acordados de un pedido. Cada uno es una parte del total con su fecha límite;
   su estado (cubierto, parcial, pendiente, vencido) lo calcula el servidor repartiendo lo cobrado
   del vencimiento más antiguo al más nuevo. Es un plan: se puede editar o quitar. Ver docs/COBROS.md. */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CalendarClock, Pencil, Trash2, X } from 'lucide-react';
import { money, formatDate } from '@/lib/format';
import { DUE_STATUS_LABELS, MAX_DUES_PER_ORDER, type DueScheduleEntry, type DueStatus } from '@/lib/payments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

type DueRow = DueScheduleEntry & { note: string | null };

const STATUS_STYLE: Record<DueStatus, string> = {
  CUBIERTO: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  PARCIAL: 'bg-amber-100 text-amber-800 border-amber-300',
  PENDIENTE: 'bg-stone-100 text-stone-700 border-stone-300',
  VENCIDO: 'bg-rose-100 text-rose-800 border-rose-300',
};

export default function DuesSection({
  quotationId,
  total,
  cancelled,
  refreshKey,
}: {
  quotationId: string;
  total: number;
  cancelled: boolean;
  /** Cambia cuando cambian los cobros: el estado de cada vencimiento depende de lo cobrado */
  refreshKey: string;
}) {
  const [dues, setDues] = useState<DueRow[]>([]);
  const [error, setError] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/quotations/${quotationId}/dues`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setDues((await res.json()).dues);
      setError(false);
    } catch {
      setError(true);
    }
    // refreshKey: se vuelve a pedir cuando cambian los cobros o el total del pedido
  }, [quotationId, total, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const scheduled = dues.reduce((s, d) => s + d.amount, 0);

  function reset() {
    setEditingId(null);
    setDueDate('');
    setAmount('');
    setNote('');
  }

  function startEdit(d: DueRow) {
    setEditingId(d.id);
    setDueDate(d.dueDate);
    setAmount(String(d.amount));
    setNote(d.note ?? '');
  }

  async function save() {
    const value = Number(amount.replace(',', '.'));
    if (!dueDate) return void toast.error('Elige la fecha del vencimiento');
    if (!Number.isFinite(value) || value <= 0) return void toast.error('Escribe un importe mayor a cero');
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/dues${editingId ? `/${editingId}` : ''}`, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dueDate, amount: value, note: note.trim() || undefined }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return void toast.error(data?.error ?? 'No se pudo guardar el vencimiento');
      toast.success(editingId ? 'Vencimiento actualizado' : 'Vencimiento agregado');
      setDues(data.dues);
      reset();
    } catch {
      toast.error('No se pudo guardar el vencimiento');
    } finally {
      setSaving(false);
    }
  }

  async function remove(d: DueRow) {
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/dues/${d.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok) return void toast.error(data?.error ?? 'No se pudo quitar el vencimiento');
      toast.success('Vencimiento quitado');
      setDues(data.dues);
      if (editingId === d.id) reset();
    } catch {
      toast.error('No se pudo quitar el vencimiento');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-stone-100 pt-3" aria-label="Vencimientos de pago">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold text-stone-800">
          <CalendarClock className="h-3.5 w-3.5 text-stone-600" aria-hidden /> Vencimientos de pago
        </h4>
        {dues.length > 0 && (
          <span className="text-[11px] text-stone-500">
            Programado {money(scheduled)} de {money(total)}
          </span>
        )}
      </div>

      {error && <p className="text-xs text-rose-600">No se pudieron cargar los vencimientos.</p>}
      {dues.length === 0 && !error && (
        <p className="text-xs text-stone-500">Sin vencimientos acordados. Agrega las fechas en que el cliente se comprometió a pagar.</p>
      )}

      {dues.length > 0 && (
        <ul className="divide-y divide-stone-100 text-xs">
          {dues.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium tabular-nums text-stone-800">
                  {formatDate(d.dueDate)} · {money(d.amount)}
                  <Badge variant="outline" className={cn('text-[10px]', STATUS_STYLE[d.status])}>
                    {DUE_STATUS_LABELS[d.status]}
                  </Badge>
                </p>
                <p className="text-[11px] text-stone-500">
                  {d.status === 'CUBIERTO'
                    ? 'Cubierto por completo'
                    : `Cubierto ${money(d.covered)} · falta ${money(d.outstanding)}`}
                  {d.daysLate > 0 ? ` · ${d.daysLate} ${d.daysLate === 1 ? 'día' : 'días'} de atraso` : ''}
                </p>
                {d.note && <p className="text-[11px] italic text-stone-500">«{d.note}»</p>}
              </div>
              {!cancelled && (
                <div className="flex gap-1">
                  <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[11px] text-stone-600" onClick={() => startEdit(d)} aria-label={`Editar vencimiento del ${formatDate(d.dueDate)}`}>
                    <Pencil className="h-3 w-3" aria-hidden /> Editar
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[11px] text-rose-700" disabled={saving} onClick={() => void remove(d)} aria-label={`Quitar vencimiento del ${formatDate(d.dueDate)}`}>
                    <Trash2 className="h-3 w-3" aria-hidden /> Quitar
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {cancelled ? (
        <p className="text-xs text-stone-500">El pedido está cancelado: sus vencimientos ya no cambian.</p>
      ) : dues.length >= MAX_DUES_PER_ORDER && !editingId ? (
        <p className="text-xs text-stone-500">Se alcanzó el máximo de {MAX_DUES_PER_ORDER} vencimientos.</p>
      ) : (
        <form
          className="grid grid-cols-2 gap-2 rounded-md bg-stone-50 p-2 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="due-date" className="text-[11px]">Fecha límite</Label>
            <Input id="due-date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="h-8 bg-white text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="due-amount" className="text-[11px]">Importe</Label>
            <Input id="due-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-8 bg-white text-xs" />
          </div>
          <div className="col-span-2 space-y-1">
            <Label htmlFor="due-note" className="text-[11px]">Nota (opcional)</Label>
            <Input id="due-note" maxLength={300} placeholder="Ej. contra entrega" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 bg-white text-xs" />
          </div>
          <div className="col-span-2 flex gap-2 sm:col-span-4">
            <Button type="submit" size="sm" disabled={saving} className="h-8 bg-stone-800 text-xs hover:bg-stone-900">
              {editingId ? 'Guardar cambios' : 'Agregar vencimiento'}
            </Button>
            {editingId && (
              <Button type="button" variant="outline" size="sm" className="h-8 gap-1 text-xs" onClick={reset}>
                <X className="h-3 w-3" aria-hidden /> Cancelar
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
