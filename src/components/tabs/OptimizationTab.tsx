'use client';

import { useEffect, useMemo, useState } from 'react';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import type { CutPlanDTO, CutPlanStatusDTO, QuotationDTO } from '@/lib/types';
import { CutBoardSvg } from '@/components/optimization/cut-board-svg';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { toast } from 'sonner';
import { money, num } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { CutPlanHardwareDTO } from '@/lib/types';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileDown,
  Loader2,
  ShoppingCart,
  Zap,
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

/** Documentos con despiece optimizable: maquila con piezas o cocina con muebles */
function hasDespiece(q: QuotationDTO): boolean {
  return q.kind === 'MAQUILA' ? q.maquilaPieces.length > 0 : q.items.length > 0;
}

export default function OptimizationTab({ onNavigate }: TabProps) {
  void onNavigate;
  const catalog = useAppStore((s) => s.catalog);
  const quotations = useAppStore((s) => s.quotations);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const optimizationTargetId = useAppStore((s) => s.optimizationTargetId);
  const setOptimizationTargetId = useAppStore((s) => s.setOptimizationTargetId);

  const [quotationId, setQuotationId] = useState('');
  const [plan, setPlan] = useState<CutPlanDTO | null>(null);
  const [stale, setStale] = useState(false);
  const [applied, setApplied] = useState(false);
  const [hardware, setHardware] = useState<CutPlanHardwareDTO[]>([]);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [params, setParams] = useState<ParamState>({
    sawKerfMm: '4',
    trimMarginMm: '10',
    deductEdgeBand: true,
    edgeBandThicknessMm: '1',
    allowRotationNoGrain: true,
    minRemnantWidthMm: '400',
    minRemnantLengthMm: '600',
  });

  const docs = useMemo(() => quotations.filter(hasDespiece), [quotations]);
  const selected = docs.find((q) => q.id === quotationId) ?? null;
  const esMaquila = selected?.kind === 'MAQUILA';

  const prefillParams = (p: CutPlanDTO | null) => {
    const cfg = p?.config;
    const s = catalog?.settings;
    setParams((prev) => ({
      sawKerfMm: String(cfg?.sawKerfMm ?? s?.sawKerfMm ?? prev.sawKerfMm),
      trimMarginMm: String(cfg?.trim.topMm ?? s?.trimMarginMm ?? prev.trimMarginMm),
      deductEdgeBand: cfg?.deductEdgeBand ?? prev.deductEdgeBand,
      edgeBandThicknessMm: String(cfg?.edgeBandThicknessMm ?? s?.edgeBandThicknessMm ?? prev.edgeBandThicknessMm),
      allowRotationNoGrain: cfg?.allowRotationNoGrain ?? prev.allowRotationNoGrain,
      minRemnantWidthMm: String(cfg?.minRemnantWidthMm ?? s?.minRemnantWidthMm ?? prev.minRemnantWidthMm),
      minRemnantLengthMm: String(cfg?.minRemnantLengthMm ?? s?.minRemnantLengthMm ?? prev.minRemnantLengthMm),
    }));
  };

  const loadStatus = async (id: string) => {
    setLoadingPlan(true);
    try {
      const res = await fetch(`/api/quotations/${id}/cut-plan`, { cache: 'no-store' });
      if (!res.ok) throw new Error('No se pudo cargar el plan');
      const status: CutPlanStatusDTO = await res.json();
      setPlan(status.plan);
      setStale(status.stale);
      setApplied(status.applied);
      setHardware(status.hardware ?? []);
      prefillParams(status.plan);
      setSheetIndex(0);
    } catch (e) {
      console.error(e);
      toast.error('Error al consultar el plan de corte');
    } finally {
      setLoadingPlan(false);
    }
  };

  // Atajo desde Cotizaciones: preselecciona el documento una sola vez
  useEffect(() => {
    if (optimizationTargetId && docs.some((d) => d.id === optimizationTargetId)) {
      setQuotationId(optimizationTargetId);
      setOptimizationTargetId(null);
    }
  }, [optimizationTargetId, docs, setOptimizationTargetId]);

  useEffect(() => {
    if (quotationId) void loadStatus(quotationId);
     
  }, [quotationId]);

  // Parámetros default de Configuración si aún no hay plan
  useEffect(() => {
    if (!plan) prefillParams(null);
     
  }, [catalog]);

  const generate = async () => {
    if (!quotationId) return;
    setGenerating(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sawKerfMm: parseMm(params.sawKerfMm, 4),
          trimMarginMm: parseMm(params.trimMarginMm, 10),
          deductEdgeBand: params.deductEdgeBand,
          edgeBandThicknessMm: parseMm(params.edgeBandThicknessMm, 1),
          allowRotationNoGrain: params.allowRotationNoGrain,
          minRemnantWidthMm: Math.round(parseMm(params.minRemnantWidthMm, 400)),
          minRemnantLengthMm: Math.round(parseMm(params.minRemnantLengthMm, 600)),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Error al generar el plan');
      const newPlan: CutPlanDTO = data;
      setPlan(newPlan);
      setStale(false);
      setApplied(false);
      setSheetIndex(0);
      toast.success(
        `Plan v${newPlan.version}: ${newPlan.result.totals.sheets} tableros · ${newPlan.result.totals.passes} pasadas de sierra`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al generar el plan');
    } finally {
      setGenerating(false);
    }
  };

  const apply = async () => {
    if (!plan || !quotationId) return;
    setApplying(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/cut-plan/${plan.id}/apply`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Error al aplicar el plan');
      setPlan(data.plan);
      setApplied(true);
      setStale(false);
      await fetchQuotations();
      const { before, after } = data as { before: { totalWithIva: number }; after: { totalWithIva: number } };
      toast.success(
        `Plan aplicado al documento · Total: ${money(before.totalWithIva)} → ${money(after.totalWithIva)}`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al aplicar el plan');
    } finally {
      setApplying(false);
    }
  };

  const downloadPdf = () => {
    if (!plan || !quotationId) return;
    window.open(`/api/quotations/${quotationId}/cut-plan/pdf?version=${plan.version}`, '_blank');
  };

  const totals = plan?.result.totals;
  const sheets = plan?.result.sheets ?? [];
  const currentSheet = sheets[sheetIndex] ?? null;
  // La tarifa del documento manda sobre la de Configuración: es la que se cobra al aplicar el plan
  const cutRate = selected?.cutUnitCost || catalog?.settings.cutCostPerPass || 0;

  const beforeSheets = selected?.kind === 'MAQUILA' ? selected.maquilaLines.reduce((a, l) => a + l.sheetsQty, 0) : 0;
  const beforePasses = selected?.cutQty ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold">Optimización de corte</h2>
          <p className="text-sm text-stone-500">
            Qué comprar (tableros, cintilla y herrajes), layout por hoja y pasadas reales de sierra.
            En cocinas es informativo; en maquila puedes aplicar tableros y pasadas al documento.
          </p>
        </div>
        {plan && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={downloadPdf}>
              <FileDown className="w-4 h-4 mr-2" aria-hidden="true" />
              PDF de taller
            </Button>
          </div>
        )}
      </div>

      {docs.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-stone-500">
            No hay documentos con despiece. Crea una maquila con piezas o una cocina con muebles para optimizar.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
          {/* Columna izquierda: documento, parámetros y acciones */}
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ClipboardList className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Documento
                </CardTitle>
                <CardDescription>Cotización o pedido con despiece (cocina o maquila)</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="opt-doc">Documento</Label>
                  <Select value={quotationId} onValueChange={setQuotationId}>
                    <SelectTrigger id="opt-doc" className="bg-white">
                      <SelectValue placeholder="Selecciona un documento" />
                    </SelectTrigger>
                    <SelectContent>
                      {docs.map((q) => (
                        <SelectItem key={q.id} value={q.id}>
                          {q.folio} · {q.clientName}
                          {q.orderCode ? ` · ${q.orderCode}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {selected && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={esMaquila ? 'default' : 'secondary'}>{esMaquila ? 'Maquila' : 'Cocina'}</Badge>
                    {selected.cutsEstimated && <Badge variant="outline">cortes estimados</Badge>}
                    {!esMaquila && <Badge variant="outline" className="text-stone-600">informativo</Badge>}
                  </div>
                )}
                {loadingPlan && (
                  <div className="flex items-center gap-2 text-sm text-stone-500">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Consultando plan…
                  </div>
                )}
                {plan && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant={plan.status === 'APLICADO' ? 'default' : 'secondary'}>
                      v{plan.version} · {plan.status}
                    </Badge>
                    {stale && (
                      <Badge variant="outline" className="text-amber-700 border-amber-300">
                        <AlertTriangle className="w-3 h-3 mr-1" aria-hidden="true" /> despiece cambió
                      </Badge>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Zap className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Parámetros del plan de corte
                </CardTitle>
                <CardDescription>Guillotina 2D con disco, refilado y retazos útiles</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="opt-kerf">Disco / kerf (mm)</Label>
                    <Input id="opt-kerf" type="number" min="0" step="0.5" value={params.sawKerfMm} onChange={(e) => setParams((p) => ({ ...p, sawKerfMm: e.target.value }))} className="bg-white" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="opt-trim">Refilado/lado (mm)</Label>
                    <Input id="opt-trim" type="number" min="0" step="1" value={params.trimMarginMm} onChange={(e) => setParams((p) => ({ ...p, trimMarginMm: e.target.value }))} className="bg-white" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="opt-band">Cintilla (mm)</Label>
                    <Input id="opt-band" type="number" min="0" step="0.1" value={params.edgeBandThicknessMm} onChange={(e) => setParams((p) => ({ ...p, edgeBandThicknessMm: e.target.value }))} className="bg-white" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="opt-remw">Retazo mín. (mm)</Label>
                    <Input
                      id="opt-remw"
                      type="number"
                      min="0"
                      step="10"
                      value={params.minRemnantWidthMm}
                      onChange={(e) => setParams((p) => ({ ...p, minRemnantWidthMm: e.target.value }))}
                      className="bg-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="opt-reml">Retazo máx. lado (mm)</Label>
                    <Input
                      id="opt-reml"
                      type="number"
                      min="0"
                      step="10"
                      value={params.minRemnantLengthMm}
                      onChange={(e) => setParams((p) => ({ ...p, minRemnantLengthMm: e.target.value }))}
                      className="bg-white"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={params.deductEdgeBand} onCheckedChange={(v) => setParams((p) => ({ ...p, deductEdgeBand: !!v }))} />
                    Descontar cintilla del crudo
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={params.allowRotationNoGrain} onCheckedChange={(v) => setParams((p) => ({ ...p, allowRotationNoGrain: !!v }))} />
                    Girar piezas sin veta
                  </label>
                </div>
                <Button className="w-full" onClick={generate} disabled={!quotationId || generating}>
                  {generating ? <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" /> : <Zap className="w-4 h-4 mr-2" aria-hidden="true" />}
                  {generating ? 'Optimizando…' : 'Generar plan de corte'}
                </Button>
              </CardContent>
            </Card>

            {plan && esMaquila && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Aplicar al documento</CardTitle>
                  <CardDescription>
                    Reemplaza tableros y pasadas del documento con las reales del plan (corte = pasadas × tarifa).
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="text-sm text-stone-600 space-y-1">
                    <div className="flex justify-between"><span>Tableros</span><span className="font-medium">{beforeSheets} → {totals?.sheets ?? 0}</span></div>
                    <div className="flex justify-between"><span>Pasadas de sierra</span><span className="font-medium">{beforePasses} → {totals?.passes ?? 0}</span></div>
                    <div className="flex justify-between"><span>Corte estimado</span><span className="font-medium">{money((totals?.passes ?? 0) * cutRate)}</span></div>
                  </div>
                  {plan.status === 'APLICADO' ? (
                    <div className="flex items-center gap-2 text-sm text-green-800">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Aplicado al documento
                    </div>
                  ) : (
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button className="w-full" disabled={stale || applying}>
                          {applying ? <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" /> : null}
                          {stale ? 'Re-genera el plan (despiece cambió)' : 'Aplicar al documento'}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>¿Aplicar plan v{plan.version}?</AlertDialogTitle>
                          <AlertDialogDescription>
                            {`Se reemplazan las líneas de tableros (${beforeSheets} → ${totals?.sheets ?? 0}) y las pasadas (${beforePasses} → ${totals?.passes ?? 0}). Los cortes dejan de ser estimados.`}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancelar</AlertDialogCancel>
                          <AlertDialogAction onClick={apply}>Aplicar</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                </CardContent>
              </Card>
            )}

            {plan && !esMaquila && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Plan informativo</CardTitle>
                  <CardDescription>
                    En cocinas el plan no cambia la cotización: es tu guía de qué comprar y cómo cortar.
                  </CardDescription>
                </CardHeader>
              </Card>
            )}
          </div>

          {/* Columna derecha: resultados */}
          <div className="space-y-6">
            {stale && (
              <Card className="border-amber-300 bg-amber-50">
                <CardContent className="flex items-start gap-3 py-4">
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="text-sm text-amber-900">
                    El despiece del documento cambió después de generar el plan v{plan?.version}. Re-genera el plan para
                    que tableros, compras y pasadas coincidan con el despiece actual.
                  </div>
                </CardContent>
              </Card>
            )}

            {!plan ? (
              <Card>
                <CardContent className="py-12 text-center text-sm text-stone-500">
                  Selecciona un documento y genera el plan para ver tableros, layout y pasadas.
                </CardContent>
              </Card>
            ) : (
              <>
                {plan.result.issues.length > 0 && (
                  <Card className="border-red-200 bg-red-50">
                    <CardContent className="py-4 text-sm text-red-900 space-y-1">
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
                    </CardContent>
                  </Card>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  {[
                    { label: 'Tableros', value: String(totals?.sheets ?? 0) },
                    { label: 'Piezas', value: String(totals?.pieces ?? 0) },
                    { label: 'Pasadas', value: String(totals?.passes ?? 0) },
                    { label: 'Merma', value: `${num(totals?.wastePercent ?? 0, 1)}%` },
                    { label: 'Retazos útiles', value: `${num(totals?.usableRemnantAreaM2 ?? 0)} m²` },
                  ].map((k) => (
                    <Card key={k.label}>
                      <CardContent className="py-4 px-4">
                        <div className="text-xs text-stone-500">{k.label}</div>
                        <div className="text-xl font-bold">{k.value}</div>
                      </CardContent>
                    </Card>
                  ))}
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Requisición de tableros</CardTitle>
                    <CardDescription>
                      {esMaquila
                        ? `Corte facturable: ${totals?.passes ?? 0} pasadas × ${money(cutRate)} = ${money((totals?.passes ?? 0) * cutRate)}`
                        : 'Tableros completos a despachar del almacén'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Material</TableHead>
                          <TableHead className="text-right">Tableros</TableHead>
                          <TableHead className="text-right">Piezas</TableHead>
                          <TableHead className="text-right">Pasadas</TableHead>
                          <TableHead className="text-right">m² netos</TableHead>
                          <TableHead className="text-right">Aprovech.</TableHead>
                          <TableHead className="text-right">Retazos m²</TableHead>
                          <TableHead className="text-right">$ tableros</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {plan.result.stats.map((s) => (
                          <TableRow key={s.materialId}>
                            <TableCell className="font-medium">{s.materialName}</TableCell>
                            <TableCell className="text-right font-bold">{s.sheets}</TableCell>
                            <TableCell className="text-right">{s.piecesCount}</TableCell>
                            <TableCell className="text-right">{s.passes}</TableCell>
                            <TableCell className="text-right">{num(s.netAreaM2)}</TableCell>
                            <TableCell className="text-right">{num(s.yieldPercent, 1)}%</TableCell>
                            <TableCell className="text-right">{num(s.usableRemnantAreaM2)}</TableCell>
                            <TableCell className="text-right">{money(s.sheetsTotal)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <ShoppingCart className="w-4 h-4 text-amber-600" aria-hidden="true" />
                      Lista de compras
                    </CardTitle>
                    <CardDescription>
                      Cantidades exactas del despiece para comprar (sin margen de compra)
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-5 md:grid-cols-2">
                    <div>
                      <div className="text-xs font-semibold text-stone-500 mb-2">TABLEROS</div>
                      <ul className="space-y-1 text-sm">
                        {plan.result.stats.map((s) => (
                          <li key={s.materialId} className="flex justify-between gap-3">
                            <span className="truncate">{s.materialName}</span>
                            <span className="font-medium whitespace-nowrap">
                              {s.sheets} hoja{s.sheets === 1 ? '' : 's'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-stone-500 mb-2">CINTILLA</div>
                      <ul className="space-y-1 text-sm">
                        {plan.result.stats.map((s) => (
                          <li key={s.materialId} className="flex justify-between gap-3">
                            <span className="truncate">{s.materialName}</span>
                            <span className="font-medium whitespace-nowrap">{num(s.edgeBandMl)} m</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {!esMaquila && (
                      <div className="md:col-span-2">
                        <div className="text-xs font-semibold text-stone-500 mb-2">HERRAJES</div>
                        {hardware.length ? (
                          <ul className="space-y-1 text-sm">
                            {hardware.map((h) => (
                              <li key={h.hardwareId} className="flex justify-between gap-3">
                                <span className="truncate">{h.name}</span>
                                <span className="font-medium whitespace-nowrap">
                                  {num(h.qty, 0)} {h.unit.toLowerCase()}
                                  {h.qty === 1 ? '' : 's'}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-stone-500">
                            Estos muebles no tienen herrajes asignados. Se agregan en Muebles → herrajes del mueble.
                          </p>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>

                {currentSheet && (
                  <Card>
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <CardTitle className="text-base">
                          Tablero {currentSheet.index} de {sheets.length} · {currentSheet.materialName}
                        </CardTitle>
                        <div className="flex items-center gap-2">
                          <Button variant="outline" size="sm" onClick={() => setSheetIndex((i) => Math.max(0, i - 1))} disabled={sheetIndex === 0}>
                            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                          </Button>
                          <span className="text-sm text-stone-500">
                            {sheetIndex + 1} / {sheets.length}
                          </span>
                          <Button variant="outline" size="sm" onClick={() => setSheetIndex((i) => Math.min(sheets.length - 1, i + 1))} disabled={sheetIndex >= sheets.length - 1}>
                            <ChevronRight className="w-4 h-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                      <CardDescription>
                        {currentSheet.pieces.length} piezas · {currentSheet.passes} pasadas · aprovechamiento{' '}
                        {num(currentSheet.yieldPercent, 1)}% · {currentSheet.sheetLengthMm} × {currentSheet.sheetWidthMm} mm
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="grid gap-4 lg:grid-cols-[1fr_240px]">
                        <CutBoardSvg sheet={currentSheet} />
                        <div>
                          <div className="text-xs font-semibold text-stone-500 mb-2">
                            SECUENCIA DE CORTE ({currentSheet.cutLines.length})
                          </div>
                          <ol className="space-y-1 max-h-72 overflow-auto pr-1 text-xs">
                            {currentSheet.cutLines.map((c) => (
                              <li key={c.order} className="flex items-center gap-1.5">
                                <span className={cn('w-2 h-2 rounded-full shrink-0', PHASE_DOT[c.phase])} aria-hidden="true" />
                                <span className="font-mono text-stone-400 w-6 text-right">{c.order}</span>
                                <span>
                                  {PHASE_LABEL[c.phase]} {c.orientation} @ {Math.round(c.positionMm)} mm
                                </span>
                              </li>
                            ))}
                          </ol>
                          <div className="mt-3 space-y-1 text-xs text-stone-500">
                            <div className="flex items-center gap-1.5"><span className={cn('w-2 h-2 rounded-full', PHASE_DOT[1])} /> refilado</div>
                            <div className="flex items-center gap-1.5"><span className={cn('w-2 h-2 rounded-full', PHASE_DOT[2])} /> longitudinal</div>
                            <div className="flex items-center gap-1.5"><span className={cn('w-2 h-2 rounded-full', PHASE_DOT[3])} /> transversal</div>
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
