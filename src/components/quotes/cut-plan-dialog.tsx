'use client';

/* ============================================================
 * CutPlanDialog — Plan de corte y lista de compras por documento
 * Reemplaza la antigua pestaña separada "Optimización": se abre
 * directo desde cualquier cotización o pedido (Muebles o Maquila),
 * genera o refresca el plan automáticamente y permite ajustar
 * parámetros, revisar cada tablero SVG y exportar PDF/Excel/CSV.
 * ============================================================ */

import { useEffect, useState } from 'react';
import { useAppStore } from '@/lib/store';
import type {
  CutPlanDTO,
  CutPlanHardwareDTO,
  CutPlanStatusDTO,
  QuotationDTO,
} from '@/lib/types';
import { CutBoardSvg } from '@/components/optimization/cut-board-svg';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileDown,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Scissors,
  ShoppingCart,
} from 'lucide-react';

const PHASE_LABEL: Record<number, string> = { 1: 'Refilado', 2: 'Longitudinal', 3: 'Transversal' };
const PHASE_DOT: Record<number, string> = { 1: 'bg-amber-500', 2: 'bg-green-700', 3: 'bg-stone-400' };

interface ParamState {
  sawKerfMm: string;
  trimMarginMm: string;
  deductEdgeBand: boolean;
  edgeBandThicknessMm: string;
  allowRotationNoGrain: boolean;
  minRemnantWidthMm: string;
  minRemnantLengthMm: string;
}

function parseMm(v: string, fallback: number): number {
  const n = Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function defaultParamsFrom(
  plan: CutPlanDTO | null,
  settings?: {
    sawKerfMm?: number;
    trimMarginMm?: number;
    edgeBandThicknessMm?: number;
    minRemnantWidthMm?: number;
    minRemnantLengthMm?: number;
  } | null
): ParamState {
  const cfg = plan?.config;
  return {
    sawKerfMm: String(cfg?.sawKerfMm ?? settings?.sawKerfMm ?? 4),
    trimMarginMm: String(cfg?.trim.topMm ?? settings?.trimMarginMm ?? 10),
    deductEdgeBand: cfg?.deductEdgeBand ?? true,
    edgeBandThicknessMm: String(cfg?.edgeBandThicknessMm ?? settings?.edgeBandThicknessMm ?? 1),
    allowRotationNoGrain: cfg?.allowRotationNoGrain ?? true,
    minRemnantWidthMm: String(cfg?.minRemnantWidthMm ?? settings?.minRemnantWidthMm ?? 400),
    minRemnantLengthMm: String(cfg?.minRemnantLengthMm ?? settings?.minRemnantLengthMm ?? 600),
  };
}

interface CutPlanDialogProps {
  quotation: QuotationDTO | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function CutPlanDialog({ quotation, open, onOpenChange }: CutPlanDialogProps) {
  const catalog = useAppStore((s) => s.catalog);
  const [plan, setPlan] = useState<CutPlanDTO | null>(null);
  const [stale, setStale] = useState(false);
  const [hardware, setHardware] = useState<CutPlanHardwareDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [params, setParams] = useState<ParamState>(() => defaultParamsFrom(null, null));

  const quotationId = quotation?.id ?? null;
  const esMaquila = quotation?.kind === 'MAQUILA';

  const runOptimize = async (id: string, p: ParamState, silent = false) => {
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch(`/api/quotations/${id}/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sawKerfMm: parseMm(p.sawKerfMm, 4),
          trimMarginMm: parseMm(p.trimMarginMm, 10),
          deductEdgeBand: p.deductEdgeBand,
          edgeBandThicknessMm: parseMm(p.edgeBandThicknessMm, 1),
          allowRotationNoGrain: p.allowRotationNoGrain,
          minRemnantWidthMm: Math.round(parseMm(p.minRemnantWidthMm, 400)),
          minRemnantLengthMm: Math.round(parseMm(p.minRemnantLengthMm, 600)),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Error al generar el plan de corte');
      const newPlan = data as CutPlanDTO;
      setPlan(newPlan);
      setStale(false);
      setSheetIndex(0);
      if (!silent) {
        toast.success(
          `Plan v${newPlan.version}: ${newPlan.result.totals.sheets} tableros · ${newPlan.result.totals.passes} pasadas de sierra`
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Error al generar el plan de corte';
      setError(msg);
      if (!silent) toast.error(msg);
    } finally {
      setGenerating(false);
    }
  };

  useEffect(() => {
    if (!open || !quotationId) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);
      setPlan(null);
      setHardware([]);
      setSheetIndex(0);
      setParamsOpen(false);
      try {
        const res = await fetch(`/api/quotations/${quotationId}/cut-plan`, { cache: 'no-store' });
        if (!res.ok) throw new Error('No se pudo consultar el plan de corte');
        const status: CutPlanStatusDTO = await res.json();
        if (cancelled) return;
        setHardware(status.hardware ?? []);
        const nextParams = defaultParamsFrom(status.plan, catalog?.settings);
        setParams(nextParams);

        if (!status.plan || status.stale) {
          setStale(false);
          setLoading(false);
          await runOptimize(quotationId, nextParams, true);
          return;
        }
        setPlan(status.plan);
        setStale(false);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Error al consultar el plan de corte');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [open, quotationId]);

  const totals = plan?.result.totals;
  const sheets = plan?.result.sheets ?? [];
  const currentSheet = sheets[sheetIndex] ?? null;

  const downloadPdf = () => {
    if (!quotation || !plan) return;
    window.open(`/api/quotations/${quotation.id}/cut-plan/pdf?version=${plan.version}`, '_blank');
  };

  const downloadExcel = () => {
    if (!quotation) return;
    window.open(`/api/quotations/${quotation.id}/excel`, '_blank');
  };

  const downloadCsv = () => {
    if (!quotation) return;
    window.open(`/api/quotations/${quotation.id}/pieces-csv`, '_blank');
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl sm:max-w-5xl max-h-[90vh] overflow-y-auto">
        {quotation && (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <DialogTitle className="flex items-center gap-2">
                      <Scissors className="w-4 h-4 text-amber-600" aria-hidden />
                      Plan de corte y compras · {quotation.folio}
                    </DialogTitle>
                    {quotation.orderCode && (
                      <Badge className="bg-emerald-100 text-emerald-800 border border-emerald-200 hover:bg-emerald-100">
                        {quotation.orderCode}
                      </Badge>
                    )}
                    <Badge variant={esMaquila ? 'default' : 'secondary'}>
                      {esMaquila ? 'Maquila' : 'Muebles'}
                    </Badge>
                  </div>
                  <DialogDescription className="text-xs">
                    {quotation.clientName}
                    {quotation.title ? ` · ${quotation.title}` : ''}
                    {plan ? ` · Plan v${plan.version}` : ''}
                  </DialogDescription>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={downloadPdf}
                    disabled={!plan || loading || generating}
                    className="border-stone-200"
                  >
                    <FileDown className="w-3.5 h-3.5 text-amber-600" aria-hidden />
                    PDF de taller
                  </Button>
                  {esMaquila ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={downloadCsv}
                      disabled={quotation.maquilaPieces.length === 0}
                      className="border-stone-200"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" aria-hidden />
                      Piezas (CSV)
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={downloadExcel}
                      className="border-stone-200"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" aria-hidden />
                      Excel producción
                    </Button>
                  )}
                </div>
              </div>
            </DialogHeader>

            <div className="space-y-4">
              {/* Parámetros de corte ajustables */}
              <Collapsible open={paramsOpen} onOpenChange={setParamsOpen}>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    aria-expanded={paramsOpen}
                    className="flex items-center gap-1.5 text-xs text-stone-600 hover:text-stone-900 outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
                  >
                    <ChevronDown
                      className={cn('w-3.5 h-3.5 transition-transform', paramsOpen && 'rotate-180')}
                      aria-hidden
                    />
                    Parámetros de corte: disco {params.sawKerfMm} mm · refilado {params.trimMarginMm} mm · canto {params.edgeBandThicknessMm} mm
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-2">
                  <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                      <div className="space-y-1">
                        <Label htmlFor="cpd-kerf" className="text-[11px] text-stone-600">Disco / kerf (mm)</Label>
                        <Input
                          id="cpd-kerf"
                          type="number"
                          min={0}
                          step={0.5}
                          value={params.sawKerfMm}
                          onChange={(e) => setParams((p) => ({ ...p, sawKerfMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="cpd-trim" className="text-[11px] text-stone-600">Refilado/lado (mm)</Label>
                        <Input
                          id="cpd-trim"
                          type="number"
                          min={0}
                          step={1}
                          value={params.trimMarginMm}
                          onChange={(e) => setParams((p) => ({ ...p, trimMarginMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="cpd-band" className="text-[11px] text-stone-600">Cintilla (mm)</Label>
                        <Input
                          id="cpd-band"
                          type="number"
                          min={0}
                          step={0.1}
                          value={params.edgeBandThicknessMm}
                          onChange={(e) => setParams((p) => ({ ...p, edgeBandThicknessMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="cpd-remw" className="text-[11px] text-stone-600">Retazo mín. (mm)</Label>
                        <Input
                          id="cpd-remw"
                          type="number"
                          min={0}
                          step={10}
                          value={params.minRemnantWidthMm}
                          onChange={(e) => setParams((p) => ({ ...p, minRemnantWidthMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="cpd-reml" className="text-[11px] text-stone-600">Retazo máx. (mm)</Label>
                        <Input
                          id="cpd-reml"
                          type="number"
                          min={0}
                          step={10}
                          value={params.minRemnantLengthMm}
                          onChange={(e) => setParams((p) => ({ ...p, minRemnantLengthMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap gap-4 text-xs text-stone-700">
                        <label className="flex items-center gap-2">
                          <Checkbox
                            checked={params.deductEdgeBand}
                            onCheckedChange={(v) => setParams((p) => ({ ...p, deductEdgeBand: !!v }))}
                          />
                          Descontar cintilla del crudo
                        </label>
                        <label className="flex items-center gap-2">
                          <Checkbox
                            checked={params.allowRotationNoGrain}
                            onCheckedChange={(v) => setParams((p) => ({ ...p, allowRotationNoGrain: !!v }))}
                          />
                          Girar piezas sin veta
                        </label>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void runOptimize(quotation.id, params, false)}
                        disabled={generating || loading}
                        className="h-8 bg-amber-600 hover:bg-amber-700 text-white"
                      >
                        {generating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden />
                        )}
                        Re-optimizar
                      </Button>
                    </div>
                  </div>
                </CollapsibleContent>
              </Collapsible>

              {(loading || generating) && !plan && (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-stone-500">
                  <Loader2 className="w-6 h-6 animate-spin text-amber-600" aria-hidden />
                  <p className="text-sm">{generating ? 'Generando plan de corte…' : 'Consultando plan…'}</p>
                </div>
              )}

              {error && (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" aria-hidden />
                  <span>{error}</span>
                </div>
              )}

              {stale && plan && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" aria-hidden />
                  <span>El despiece cambió después de este plan. Pulsa «Re-optimizar» para actualizarlo.</span>
                </div>
              )}

              {plan && (
                <>
                  {plan.result.issues.length > 0 && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900 space-y-1">
                      {plan.result.issues.map((iss, i) => (
                        <div key={i}>
                          · <span className="font-medium">{iss.materialName}</span>:{' '}
                          {iss.pieceNames.slice(0, 4).join(', ')}
                          {iss.pieceNames.length > 4 ? ` y ${iss.pieceNames.length - 4} más` : ''} —{' '}
                          {iss.kind === 'NO_MATERIAL'
                            ? 'sin material asignado'
                            : iss.kind === 'NO_SHEET_DIMS'
                              ? 'material sin medidas de hoja'
                              : 'no cabe en la hoja útil'}
                          {iss.detail && <span className="text-red-700"> {iss.detail}</span>}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* KPIs */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {[
                      { label: 'Tableros', value: String(totals?.sheets ?? 0) },
                      { label: 'Piezas', value: String(totals?.pieces ?? 0) },
                      { label: 'Pasadas', value: String(totals?.passes ?? 0) },
                      { label: 'Merma', value: `${num(totals?.wastePercent ?? 0, 1)}%` },
                      { label: 'Retazos útiles', value: `${num(totals?.usableRemnantAreaM2 ?? 0)} m²` },
                    ].map((k) => (
                      <div key={k.label} className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                        <div className="text-[11px] text-stone-500">{k.label}</div>
                        <div className="text-lg font-bold tabular-nums">{k.value}</div>
                      </div>
                    ))}
                  </div>

                  {/* Lista de compras */}
                  <Card>
                    <CardHeader className="py-3 px-4">
                      <CardTitle className="flex items-center gap-2 text-sm">
                        <ShoppingCart className="w-4 h-4 text-amber-600" aria-hidden />
                        Lista de compras
                      </CardTitle>
                      <CardDescription className="text-xs">
                        Cantidades exactas del despiece para comprar (sin margen de compra)
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="px-4 pb-4 grid gap-4 md:grid-cols-2">
                      <div>
                        <div className="text-[11px] font-semibold text-stone-500 mb-1.5">TABLEROS</div>
                        <ul className="space-y-1 text-xs">
                          {plan.result.stats.map((s) => (
                            <li key={s.materialId} className="flex justify-between gap-3">
                              <span className="truncate">{s.materialName}</span>
                              <span className="font-medium whitespace-nowrap tabular-nums">
                                {s.sheets} hoja{s.sheets === 1 ? '' : 's'}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-stone-500 mb-1.5">CINTILLA</div>
                        <ul className="space-y-1 text-xs">
                          {plan.result.stats.map((s) => (
                            <li key={s.materialId} className="flex justify-between gap-3">
                              <span className="truncate">{s.materialName}</span>
                              <span className="font-medium whitespace-nowrap tabular-nums">{num(s.edgeBandMl)} m</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      {!esMaquila && (
                        <div className="md:col-span-2">
                          <div className="text-[11px] font-semibold text-stone-500 mb-1.5">HERRAJES</div>
                          {hardware.length ? (
                            <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-xs">
                              {hardware.map((h) => (
                                <li key={h.hardwareId} className="flex justify-between gap-3">
                                  <span className="truncate">{h.name}</span>
                                  <span className="font-medium whitespace-nowrap tabular-nums">
                                    {num(h.qty, 0)} {h.unit.toLowerCase()}
                                    {h.qty === 1 ? '' : 's'}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-xs text-stone-500">
                              Estos muebles no tienen herrajes asignados. Se agregan en Muebles → herrajes del mueble.
                            </p>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Requisición de tableros */}
                  <div className="rounded-lg border border-stone-200 overflow-x-auto">
                    <Table className="text-xs">
                      <TableHeader className="bg-stone-100">
                        <TableRow className="hover:bg-stone-100 border-b border-stone-200">
                          <TableHead className="text-stone-600">Material</TableHead>
                          <TableHead className="text-stone-600 text-right">Tableros</TableHead>
                          <TableHead className="text-stone-600 text-right">Piezas</TableHead>
                          <TableHead className="text-stone-600 text-right">Pasadas</TableHead>
                          <TableHead className="text-stone-600 text-right">m² netos</TableHead>
                          <TableHead className="text-stone-600 text-right">Aprovech.</TableHead>
                          <TableHead className="text-stone-600 text-right">Retazos m²</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {plan.result.stats.map((s) => (
                          <TableRow key={s.materialId} className="border-b border-stone-100">
                            <TableCell className="font-medium">{s.materialName}</TableCell>
                            <TableCell className="text-right font-bold tabular-nums">{s.sheets}</TableCell>
                            <TableCell className="text-right tabular-nums">{s.piecesCount}</TableCell>
                            <TableCell className="text-right tabular-nums">{s.passes}</TableCell>
                            <TableCell className="text-right tabular-nums">{num(s.netAreaM2)}</TableCell>
                            <TableCell className="text-right tabular-nums">{num(s.yieldPercent, 1)}%</TableCell>
                            <TableCell className="text-right tabular-nums">{num(s.usableRemnantAreaM2)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>

                  {/* Plano por tablero */}
                  {currentSheet && (
                    <Card>
                      <CardHeader className="py-3 px-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <CardTitle className="text-sm">
                              Tablero {currentSheet.index} de {sheets.length} · {currentSheet.materialName}
                            </CardTitle>
                            <CardDescription className="text-xs">
                              {currentSheet.pieces.length} piezas · {currentSheet.passes} pasadas · aprovech.{' '}
                              {num(currentSheet.yieldPercent, 1)}% · {currentSheet.sheetLengthMm} × {currentSheet.sheetWidthMm} mm
                            </CardDescription>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-label="Tablero anterior"
                              onClick={() => setSheetIndex((i) => Math.max(0, i - 1))}
                              disabled={sheetIndex === 0}
                            >
                              <ChevronLeft className="w-4 h-4" aria-hidden />
                            </Button>
                            <span className="text-xs text-stone-500 tabular-nums">
                              {sheetIndex + 1} / {sheets.length}
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-label="Tablero siguiente"
                              onClick={() => setSheetIndex((i) => Math.min(sheets.length - 1, i + 1))}
                              disabled={sheetIndex >= sheets.length - 1}
                            >
                              <ChevronRight className="w-4 h-4" aria-hidden />
                            </Button>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="px-4 pb-4">
                        <div className="grid gap-4 lg:grid-cols-[1fr_220px]">
                          <CutBoardSvg sheet={currentSheet} />
                          <div>
                            <div className="text-[11px] font-semibold text-stone-500 mb-2">
                              SECUENCIA DE CORTE ({currentSheet.cutLines.length})
                            </div>
                            <ol className="space-y-1 max-h-72 overflow-auto pr-1 text-xs">
                              {currentSheet.cutLines.map((c) => (
                                <li key={c.order} className="flex items-center gap-1.5">
                                  <span className={cn('w-2 h-2 rounded-full shrink-0', PHASE_DOT[c.phase])} aria-hidden />
                                  <span className="font-mono text-stone-400 w-5 text-right">{c.order}</span>
                                  <span>
                                    {PHASE_LABEL[c.phase]} {c.orientation} @ {Math.round(c.positionMm)} mm
                                  </span>
                                </li>
                              ))}
                            </ol>
                            <div className="mt-3 space-y-1 text-[11px] text-stone-500">
                              <div className="flex items-center gap-1.5">
                                <span className={cn('w-2 h-2 rounded-full', PHASE_DOT[1])} /> refilado
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className={cn('w-2 h-2 rounded-full', PHASE_DOT[2])} /> longitudinal
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className={cn('w-2 h-2 rounded-full', PHASE_DOT[3])} /> transversal
                              </div>
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
