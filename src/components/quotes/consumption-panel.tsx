'use client';

/* Panel de consumo real vs teórico en taller para un pedido (#65).
   No modifica precios ni totales congelados del pedido vendido. */

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Download, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { money } from '@/lib/format';
import {
  PURCHASE_ITEM_KINDS,
  PURCHASE_ITEM_KIND_LABELS,
  type OrderConsumptionDTO,
  type PurchaseItemKind,
} from '@/lib/purchases';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface DraftConsumptionLine {
  kind: PurchaseItemKind;
  materialId: string | null;
  hardwareId: string | null;
  description: string;
  unit: string;
  theoreticalQty: string;
  actualQty: string;
  unitCost: string;
  notes: string;
}

interface ConsumptionPanelProps {
  quotationId: string;
  cancelled: boolean;
}

export function ConsumptionPanel({ quotationId, cancelled }: ConsumptionPanelProps) {
  const [data, setData] = useState<OrderConsumptionDTO | null>(null);
  const [lines, setLines] = useState<DraftConsumptionLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/quotations/${quotationId}/consumption`, { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as OrderConsumptionDTO | null;
        if (!alive) return;
        if (!res.ok || !json) {
          toast.error('No se pudo cargar el consumo del pedido');
          return;
        }
        setData(json);
        setLines(
          json.lines.map((l) => ({
            kind: l.kind,
            materialId: l.materialId,
            hardwareId: l.hardwareId,
            description: l.description,
            unit: l.unit,
            theoreticalQty: String(l.theoreticalQty),
            actualQty: String(l.actualQty),
            unitCost: String(l.unitCost),
            notes: l.notes ?? '',
          }))
        );
      })
      .catch(() => {
        if (alive) toast.error('No se pudo cargar el consumo del pedido');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [quotationId]);

  const loadTheoretical = () => {
    if (!data) return;
    if (data.theoretical.length === 0) {
      toast.info('Este pedido no tiene despiece teórico calculable');
      return;
    }
    const existingByKey = new Map(
      lines.map((l) => [`${l.kind}|${l.materialId ?? ''}|${l.hardwareId ?? ''}|${l.description}`, l])
    );
    const merged: DraftConsumptionLine[] = data.theoretical.map((t) => {
      const key = `${t.kind}|${t.materialId ?? ''}|${t.hardwareId ?? ''}|${t.description}`;
      const prev = existingByKey.get(key);
      if (prev) existingByKey.delete(key);
      return {
        kind: t.kind,
        materialId: t.materialId,
        hardwareId: t.hardwareId,
        description: t.description,
        unit: t.unit,
        theoreticalQty: String(t.theoreticalQty),
        actualQty: prev ? prev.actualQty : String(t.theoreticalQty),
        unitCost: String(t.unitCost),
        notes: prev ? prev.notes : '',
      };
    });
    for (const extra of existingByKey.values()) {
      merged.push(extra);
    }
    setLines(merged);
    toast.success('Despiece teórico cargado');
  };

  const addExtraLine = () => {
    setLines((prev) => [
      ...prev,
      {
        kind: 'OTRO',
        materialId: null,
        hardwareId: null,
        description: '',
        unit: 'Pieza',
        theoreticalQty: '0',
        actualQty: '1',
        unitCost: '0',
        notes: '',
      },
    ]);
  };

  async function saveLines() {
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/consumption`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: lines.map((l) => ({
            kind: l.kind,
            materialId: l.materialId,
            hardwareId: l.hardwareId,
            description: l.description.trim(),
            unit: l.unit.trim() || 'Pieza',
            theoreticalQty: Number(l.theoreticalQty) || 0,
            actualQty: Number(l.actualQty) || 0,
            ...(data?.summary.showCosts ? { unitCost: Number(l.unitCost) || 0 } : {}),
            notes: l.notes.trim() || null,
          })),
        }),
      });
      const json = (await res.json().catch(() => null)) as (OrderConsumptionDTO & { error?: string }) | null;
      if (!res.ok || !json) {
        throw new Error(json?.error || 'No se pudo guardar el consumo real');
      }
      setData(json);
      setLines(
        json.lines.map((l) => ({
          kind: l.kind,
          materialId: l.materialId,
          hardwareId: l.hardwareId,
          description: l.description,
          unit: l.unit,
          theoreticalQty: String(l.theoreticalQty),
          actualQty: String(l.actualQty),
          unitCost: String(l.unitCost),
          notes: l.notes ?? '',
        }))
      );
      toast.success('Consumo real en taller guardado');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar consumo');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8 text-xs text-stone-500">
        <Loader2 className="h-4 w-4 animate-spin mr-2 text-amber-600" />
        Cargando consumo teórico y real…
      </div>
    );
  }

  const showCosts = data?.summary.showCosts ?? false;

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-stone-600">
          Compara el consumo real en taller contra el despiece teórico sin alterar el precio congelado del pedido.
        </p>
        {!cancelled && (
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={loadTheoretical}>
              <Download className="h-3.5 w-3.5" />
              Cargar despiece teórico
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={addExtraLine}>
              <Plus className="h-3.5 w-3.5" />
              Agregar material extra
            </Button>
          </div>
        )}
      </div>

      {data && (
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
            <p className="text-[11px] text-stone-500">Líneas registradas</p>
            <p className="text-base font-bold tabular-nums">{data.summary.linesCount}</p>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
            <p className="text-[11px] text-amber-800">Con sobreconsumo</p>
            <p className="text-base font-bold tabular-nums text-amber-900">{data.summary.overrunCount}</p>
          </div>
          {showCosts ? (
            <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-2.5">
              <p className="text-[11px] text-teal-800">Desviación en costo</p>
              <p
                className={cn(
                  'text-base font-bold tabular-nums',
                  (data.summary.varianceCost ?? 0) > 0 ? 'text-rose-600' : 'text-emerald-700'
                )}
              >
                {(data.summary.varianceCost ?? 0) > 0 ? '+' : ''}
                {money(data.summary.varianceCost ?? 0)}
              </p>
            </div>
          ) : (
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
              <p className="text-[11px] text-stone-500">Costos</p>
              <p className="text-xs text-stone-400 mt-1">Visibles solo para ADMIN</p>
            </div>
          )}
        </div>
      )}

      {lines.length === 0 ? (
        <div className="rounded-lg border border-dashed border-stone-300 py-8 text-center text-stone-500">
          Sin consumo capturado. Usa «Cargar despiece teórico» para iniciar desde el plan de corte o snapshot.
        </div>
      ) : (
        <div className="rounded-lg border border-stone-200 overflow-x-auto">
          <Table className="text-xs">
            <TableHeader className="bg-stone-50">
              <TableRow>
                <TableHead className="w-[105px]">Tipo</TableHead>
                <TableHead className="min-w-[150px]">Descripción</TableHead>
                <TableHead className="w-[80px] text-right">Teórico</TableHead>
                <TableHead className="w-[85px] text-right">Real</TableHead>
                <TableHead className="w-[70px] text-right">Dif.</TableHead>
                {showCosts && <TableHead className="w-[85px] text-right">Costo u.</TableHead>}
                <TableHead className="min-w-[120px]">Notas</TableHead>
                {!cancelled && <TableHead className="w-8" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((ln, idx) => {
                const tq = Number(ln.theoreticalQty) || 0;
                const aq = Number(ln.actualQty) || 0;
                const diff = aq - tq;
                return (
                  <TableRow key={idx}>
                    <TableCell>
                      <Select
                        disabled={cancelled}
                        value={ln.kind}
                        onValueChange={(v) =>
                          setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, kind: v as PurchaseItemKind } : x)))
                        }
                      >
                        <SelectTrigger className="h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PURCHASE_ITEM_KINDS.map((k) => (
                            <SelectItem key={k} value={k}>
                              {PURCHASE_ITEM_KIND_LABELS[k]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <Input
                        disabled={cancelled}
                        value={ln.description}
                        onChange={(e) =>
                          setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))
                        }
                        className="h-7 text-xs"
                      />
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-stone-600">
                      {tq} {ln.unit}
                    </TableCell>
                    <TableCell>
                      <Input
                        disabled={cancelled}
                        type="number"
                        min="0"
                        step="any"
                        value={ln.actualQty}
                        onChange={(e) =>
                          setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, actualQty: e.target.value } : x)))
                        }
                        className="h-7 text-right text-xs"
                      />
                    </TableCell>
                    <TableCell
                      className={cn(
                        'text-right font-semibold tabular-nums',
                        diff > 0.0005 ? 'text-rose-600' : diff < -0.0005 ? 'text-sky-700' : 'text-emerald-700'
                      )}
                    >
                      {diff > 0 ? '+' : ''}
                      {Number(diff.toFixed(2))}
                    </TableCell>
                    {showCosts && (
                      <TableCell>
                        <Input
                          disabled={cancelled}
                          type="number"
                          min="0"
                          step="any"
                          value={ln.unitCost}
                          onChange={(e) =>
                            setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, unitCost: e.target.value } : x)))
                          }
                          className="h-7 text-right text-xs"
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <Input
                        disabled={cancelled}
                        value={ln.notes}
                        onChange={(e) =>
                          setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, notes: e.target.value } : x)))
                        }
                        placeholder="Merma, daño…"
                        className="h-7 text-xs"
                      />
                    </TableCell>
                    {!cancelled && (
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-rose-500"
                          onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label="Quitar línea"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {!cancelled && (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={() => void saveLines()}
            className="bg-brand-600 hover:bg-brand-700 text-white h-8"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Guardar consumo
          </Button>
        </div>
      )}
    </div>
  );
}
