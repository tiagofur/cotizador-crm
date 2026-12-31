'use client';

/* Posventa de un pedido: sus casos y el alta de uno nuevo a partir de una entrega real. Si algo
   falta por entregar, no es posventa: se registra en Entregas. Ver docs/GARANTIAS.md. */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { LifeBuoy } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { CASE_STATUS_LABELS } from '@/lib/warranty';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import CaseDialog from './case-dialog';
import { CASE_STATUS_STYLE, COVERAGE_SHORT, COVERAGE_STYLE, callApi, newKey, todayInput, type CaseView } from './case-shared';

interface DeliveryOption {
  id: string;
  kind: 'ENTREGA' | 'AJUSTE';
  deliveredAt: string;
  receiverName: string | null;
  adjusted: boolean;
  lines: { id: string; lineKey: string; label: string; qty: number }[];
}

export default function CasesPanel({
  quotationId,
  refreshKey,
  onChanged,
}: {
  quotationId: string;
  refreshKey: string;
  onChanged?: () => void;
}) {
  const [cases, setCases] = useState<CaseView[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryOption[]>([]);
  const [error, setError] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deliveryId, setDeliveryId] = useState('');
  const [lineKey, setLineKey] = useState('');
  const [qty, setQty] = useState('1');
  const [occurredAt, setOccurredAt] = useState(todayInput());
  const [problem, setProblem] = useState('');
  const [reported, setReported] = useState('');
  // Una clave por intento de alta: un doble clic o un reintento no duplican el caso
  const [idempotencyKey, setIdempotencyKey] = useState(newKey);
  const [saving, setSaving] = useState(false);
  // Sube para volver a pedir los casos después de un cambio
  const [tick, setTick] = useState(0);
  const reload = () => {
    setTick((t) => t + 1);
    onChanged?.();
  };

  useEffect(() => {
    let live = true;
    (async () => {
      const [a, b] = await Promise.all([
        callApi<{ cases: CaseView[] }>('GET', `/api/quotations/${quotationId}/cases`),
        callApi<{ deliveries: DeliveryOption[] }>('GET', `/api/quotations/${quotationId}/deliveries`),
      ]);
      if (!live) return;
      if (a.ok && b.ok) {
        setCases(a.data.cases);
        setDeliveries(b.data.deliveries.filter((d) => d.kind === 'ENTREGA' && !d.adjusted));
        setError(false);
      } else setError(true);
    })();
    return () => {
      live = false;
    };
    // refreshKey: se vuelve a pedir cuando cambia el pedido (p. ej. se registra una entrega)
  }, [quotationId, refreshKey, tick]);

  const chosenDelivery = deliveries.find((d) => d.id === deliveryId);
  const chosenLine = chosenDelivery?.lines.find((l) => l.lineKey === lineKey);

  async function create() {
    if (!chosenDelivery || !chosenLine) return void toast.error('Elige la entrega y la pieza');
    if (!problem.trim()) return void toast.error('Describe el problema');
    setSaving(true);
    const r = await callApi<{ case: CaseView }>('POST', `/api/quotations/${quotationId}/cases`, {
      deliveryId: chosenDelivery.id,
      lineKey: chosenLine.lineKey,
      qty: Number(qty),
      occurredAt,
      problem: problem.trim(),
      reportedMeasure: reported.trim() || undefined,
      idempotencyKey,
    });
    setSaving(false);
    if (!r.ok) return void toast.error(r.error);
    toast.success('Caso abierto');
    setProblem('');
    setReported('');
    setShowForm(false);
    setIdempotencyKey(newKey());
    reload();
    setOpenId(r.data.case.id);
  }

  const open = cases.filter((c) => c.status !== 'RESUELTO').length;

  return (
    <section aria-label="Posventa del pedido" className="space-y-3 rounded-lg border border-stone-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-800">
          <LifeBuoy className="h-4 w-4 text-stone-500" aria-hidden /> Posventa
          {cases.length > 0 && (
            <Badge variant="outline" className="text-[11px]">
              {open > 0 ? `${open} abierto${open === 1 ? '' : 's'}` : 'Todo resuelto'}
            </Badge>
          )}
        </h3>
        <Button size="sm" variant="outline" onClick={() => setShowForm((v) => !v)} aria-expanded={showForm}>
          {showForm ? 'Cancelar' : 'Abrir caso'}
        </Button>
      </div>

      {error && <p className="text-xs text-red-700">No se pudo cargar la posventa.</p>}

      {showForm && (
        <div className="space-y-2 rounded-md bg-stone-50 p-3">
          {deliveries.length === 0 ? (
            <p className="text-xs text-stone-600">
              Aún no hay entregas de las que pueda partir un caso. Si algo falta por entregar, regístralo en Entregas: no es posventa.
            </p>
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="case-delivery" className="text-xs">Entrega de origen</Label>
                  <Select
                    value={deliveryId}
                    onValueChange={(v) => {
                      setDeliveryId(v);
                      setLineKey('');
                    }}
                  >
                    <SelectTrigger id="case-delivery" aria-label="Entrega de origen"><SelectValue placeholder="Elige una entrega" /></SelectTrigger>
                    <SelectContent>
                      {deliveries.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {formatDate(d.deliveredAt)} · {d.lines.reduce((s, l) => s + l.qty, 0)} pzas{d.receiverName ? ` · ${d.receiverName}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="case-line" className="text-xs">Pieza o mueble</Label>
                  <Select
                    value={lineKey}
                    onValueChange={(v) => {
                      setLineKey(v);
                      setQty('1');
                    }}
                    disabled={!chosenDelivery}
                  >
                    <SelectTrigger id="case-line" aria-label="Pieza o mueble"><SelectValue placeholder="Elige la pieza" /></SelectTrigger>
                    <SelectContent>
                      {chosenDelivery?.lines.map((l) => (
                        <SelectItem key={l.id} value={l.lineKey}>{l.label} ({l.qty})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="case-qty" className="text-xs">Piezas afectadas</Label>
                  <Input id="case-qty" type="number" min={1} max={chosenLine?.qty} value={qty} onChange={(e) => setQty(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="case-when" className="text-xs">Se detectó el</Label>
                  <Input id="case-when" type="date" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="case-problem" className="text-xs">Problema</Label>
                  <Textarea id="case-problem" value={problem} onChange={(e) => setProblem(e.target.value)} rows={2} maxLength={1000} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="case-measure" className="text-xs">Medida o dato que reporta el cliente (opcional)</Label>
                  <Input id="case-measure" value={reported} onChange={(e) => setReported(e.target.value)} maxLength={200} />
                </div>
              </div>
              <Button size="sm" onClick={create} disabled={saving || !chosenLine || !problem.trim()}>
                {saving ? 'Abriendo…' : 'Abrir caso'}
              </Button>
            </>
          )}
        </div>
      )}

      {cases.length === 0 ? (
        <p className="text-xs text-stone-500">Sin casos de posventa en este pedido.</p>
      ) : (
        <ul className="space-y-1.5">
          {cases.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => setOpenId(c.id)}
                className="flex w-full flex-wrap items-center gap-2 rounded-md border border-stone-200 px-3 py-2 text-left text-sm hover:bg-stone-50"
                aria-label={`Abrir el caso ${c.folio}`}
              >
                <span className="font-mono text-xs text-stone-500">{c.folio}</span>
                <Badge variant="outline" className={cn('text-[11px] font-medium', CASE_STATUS_STYLE[c.status])}>{CASE_STATUS_LABELS[c.status]}</Badge>
                <span className="min-w-0 flex-1 truncate">{c.qty} × {c.lineLabel} — {c.problem}</span>
                <Badge variant="outline" className={cn('text-[11px] font-normal', COVERAGE_STYLE[c.coverage.status])}>{COVERAGE_SHORT[c.coverage.status]}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}

      {openId && <CaseDialog quotationId={quotationId} caseId={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
    </section>
  );
}
