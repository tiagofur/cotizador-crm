'use client';

/* ============================================================
 * MaquilaTab — Cotizador de maquila para carpinteros
 * Dos modos de captura:
 *  · Despiece (predeterminado): el cliente registra pieza por pieza
 *    (cantidad, mm, material, veta, cantos L1/L2/A1/A2) o importa el
 *    Excel de formato; el sistema estima hojas por material y cortes.
 *  · Tableros: venta directa de tableros completos al costo de hoja
 *    con ml de cintilla capturados a mano.
 * Derecha: cliente, materiales estimados/directos, servicios
 * (corte por pasada, encintado sobre la Σ de cintilla) y totales.
 * Guarda documentos kind='MAQUILA' (folio MAQ-) que entran al mismo
 * flujo de pedidos.
 * ============================================================ */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { TabProps } from '@/app/page';
import { useAppStore, settingsLike } from '@/lib/store';
import { loadDraft, saveDraft, clearDraft } from '@/lib/draft-storage';
import ClientCombobox from '@/components/crm/client-combobox';
import {
  computeMaquilaTotals,
  frozenMaterialCosts,
  planFromPieces,
  withFrozenCosts,
  type MaquilaLineLike,
  type MaquilaPieceLike,
} from '@/lib/maquila-pricing';
import {
  cutPlanConfigFromSettings,
  optimizeCutPlan,
  type CutInputRow,
  type CutPlanResult,
} from '@/lib/optimizer';
import { round2 } from '@/lib/num';
import { buildMaquilaPiecesCsv } from '@/lib/maquila-csv';
import type { CutPlanConfigInput, QuotationInput, MaterialDTO, SettingsDTO } from '@/lib/types';
import { money, num, formatDate } from '@/lib/format';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileDown,
  FileUp,
  Layers,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Trash2,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import PiecesEditor, { type PieceDraft } from '@/components/maquila/pieces-editor';
import { CutBoardSvg } from '@/components/optimization/cut-board-svg';
import { cn } from '@/lib/utils';

/** Normaliza texto para búsqueda (minúsculas y sin acentos) */
function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Línea del modo tableros: strings para permitir captura intermedia */
interface LineDraft {
  materialId: string;
  sheets: string; // tableros completos
  ml: string; // metros de cintilla
}

function parsePositive(s: string): number {
  const n = Number(s.replace(',', '.').trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseNonNeg(s: string, fallback: number): number {
  const trimmed = s.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

interface CutParamDraft {
  sawKerfMm: string;
  trimMarginMm: string;
  edgeBandThicknessMm: string;
  minRemnantWidthMm: string;
  minRemnantLengthMm: string;
  deductEdgeBand: boolean;
  allowRotationNoGrain: boolean;
}

function defaultCutParamsFrom(settings?: Partial<SettingsDTO> | null): CutParamDraft {
  return {
    sawKerfMm: String(settings?.sawKerfMm ?? 4),
    trimMarginMm: String(settings?.trimMarginMm ?? 10),
    edgeBandThicknessMm: String(settings?.edgeBandThicknessMm ?? 1),
    minRemnantWidthMm: String(settings?.minRemnantWidthMm ?? 400),
    minRemnantLengthMm: String(settings?.minRemnantLengthMm ?? 600),
    deductEdgeBand: true,
    allowRotationNoGrain: true,
  };
}

function parseCutParams(draft: CutParamDraft, settings?: Partial<SettingsDTO> | null): CutPlanConfigInput {
  return {
    sawKerfMm: parseNonNeg(draft.sawKerfMm, settings?.sawKerfMm ?? 4),
    trimMarginMm: parseNonNeg(draft.trimMarginMm, settings?.trimMarginMm ?? 10),
    edgeBandThicknessMm: parseNonNeg(draft.edgeBandThicknessMm, settings?.edgeBandThicknessMm ?? 1),
    minRemnantWidthMm: Math.round(parseNonNeg(draft.minRemnantWidthMm, settings?.minRemnantWidthMm ?? 400)),
    minRemnantLengthMm: Math.round(parseNonNeg(draft.minRemnantLengthMm, settings?.minRemnantLengthMm ?? 600)),
    deductEdgeBand: draft.deductEdgeBand,
    allowRotationNoGrain: draft.allowRotationNoGrain,
  };
}

/** Filas no vacías del editor de despiece */
function activePiecesFrom(pieces: PieceDraft[]): PieceDraft[] {
  return pieces.filter(
    (p) => p.name.trim() || p.materialId || parsePositive(p.length) > 0 || parsePositive(p.width) > 0
  );
}

/** Firma determinista del despiece y parámetros de corte para detectar cambios tras optimizar */
function piecesSignature(pieces: PieceDraft[], cutCfg: CutPlanConfigInput): string {
  return JSON.stringify({
    pieces: activePiecesFrom(pieces).map((p) => [
      p.name.trim(),
      Math.max(1, Math.round(parsePositive(p.qty) || 1)),
      parsePositive(p.length),
      parsePositive(p.width),
      p.materialId,
      p.grain ? 1 : 0,
      p.bandL1 ? 1 : 0,
      p.bandL2 ? 1 : 0,
      p.bandA1 ? 1 : 0,
      p.bandA2 ? 1 : 0,
    ]),
    cutCfg: [
      cutCfg.sawKerfMm ?? 4,
      cutCfg.trimMarginMm ?? 10,
      cutCfg.edgeBandThicknessMm ?? 1,
      cutCfg.minRemnantWidthMm ?? 400,
      cutCfg.minRemnantLengthMm ?? 600,
      cutCfg.deductEdgeBand ? 1 : 0,
      cutCfg.allowRotationNoGrain ? 1 : 0,
    ],
  });
}

const MAQUILA_DRAFT_KEY = 'nahu:draft:maquila:v1';

interface MaquilaDraft {
  mode: 'despiece' | 'tableros';
  pieces: PieceDraft[];
  lines: LineDraft[];
  clientId: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  title: string;
  notes: string;
  cutQty: string;
  cutParams: CutParamDraft;
}

export default function MaquilaTab({ onNavigate }: TabProps) {
  const catalog = useAppStore((s) => s.catalog);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const editingQuotation = useAppStore((st) => st.editingQuotation);
  const setEditingQuotation = useAppStore((st) => st.setEditingQuotation);
  const maquilaClientId = useAppStore((s) => s.maquilaClientId);
  const setMaquilaClientId = useAppStore((s) => s.setMaquilaClientId);
  const [draftRestored, setDraftRestored] = useState(false);

  /* ----- cliente ----- */
  const clients = useAppStore((s) => s.clients);
  const fetchClients = useAppStore((s) => s.fetchClients);
  const [clientId, setClientId] = useState<string>('none');
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [title, setTitle] = useState('');
  const [extraOpen, setExtraOpen] = useState(false);

  const selectedClient = useMemo(
    () => (clientId !== 'none' ? (clients.find((c) => c.id === clientId) ?? null) : null),
    [clientId, clients]
  );

  /* ----- modo de captura y datos ----- */
  const [mode, setMode] = useState<'despiece' | 'tableros'>('despiece');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [pieces, setPieces] = useState<PieceDraft[]>([]);
  const [optimizedPlan, setOptimizedPlan] = useState<CutPlanResult | null>(null);
  const [optimizedSignature, setOptimizedSignature] = useState<string | null>(null);
  const [optimizationErrors, setOptimizationErrors] = useState<string[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewSheetIndex, setPreviewSheetIndex] = useState(0);
  const [cutParamsOpen, setCutParamsOpen] = useState(false);
  const [cutParams, setCutParams] = useState<CutParamDraft>(() => defaultCutParamsFrom(null));

  /* ----- servicios y tarifas ----- */
  const [cutQty, setCutQty] = useState('');
  const [cutRateStr, setCutRateStr] = useState('');
  const [bandRateStr, setBandRateStr] = useState('');
  /** Al editar: conservar el costo guardado de hoja y cintilla (default) o recotizar con el catálogo de hoy */
  const [pricingMode, setPricingMode] = useState<'keep' | 'current'>('keep');
  const [ratesOpen, setRatesOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void fetchClients();
  }, [fetchClients]);

  /* «Cotizar maquila» desde la ficha de un cliente del CRM */
  useEffect(() => {
    if (!maquilaClientId) return;
    if (clients.some((c) => c.id === maquilaClientId)) {
      setClientId(maquilaClientId);
      setMaquilaClientId(null);
    }
  }, [maquilaClientId, clients, setMaquilaClientId]);

  /* Borrador automático en localStorage (solo cuando no se edita un documento existente) */
  const draftLoadedRef = useRef(false);
  useEffect(() => {
    if (draftLoadedRef.current || editingQuotation) return;
    draftLoadedRef.current = true;
    const d = loadDraft<MaquilaDraft>(MAQUILA_DRAFT_KEY);
    if (!d) return;
    const hasContent =
      (Array.isArray(d.pieces) && d.pieces.length > 0) ||
      (Array.isArray(d.lines) && d.lines.length > 0) ||
      !!d.title?.trim() ||
      !!d.clientName?.trim() ||
      !!d.notes?.trim();
    if (!hasContent) return;
    if (d.mode === 'despiece' || d.mode === 'tableros') setMode(d.mode);
    if (Array.isArray(d.pieces)) setPieces(d.pieces);
    if (Array.isArray(d.lines)) setLines(d.lines);
    if (d.clientId) setClientId(d.clientId);
    if (d.clientName) setClientName(d.clientName);
    if (d.clientPhone) setClientPhone(d.clientPhone);
    if (d.clientEmail) setClientEmail(d.clientEmail);
    if (d.title) setTitle(d.title);
    if (d.notes) setNotes(d.notes);
    if (d.cutQty) setCutQty(d.cutQty);
    if (d.cutParams) setCutParams(d.cutParams);
    setDraftRestored(true);
  }, [editingQuotation]);

  useEffect(() => {
    if (!draftLoadedRef.current || editingQuotation) return;
    const hasContent =
      pieces.length > 0 ||
      lines.length > 0 ||
      title.trim().length > 0 ||
      clientName.trim().length > 0 ||
      notes.trim().length > 0;
    if (!hasContent) {
      clearDraft(MAQUILA_DRAFT_KEY);
      return;
    }
    saveDraft<MaquilaDraft>(MAQUILA_DRAFT_KEY, {
      mode,
      pieces,
      lines,
      clientId,
      clientName,
      clientPhone,
      clientEmail,
      title,
      notes,
      cutQty,
      cutParams,
    });
  }, [
    editingQuotation,
    mode,
    pieces,
    lines,
    clientId,
    clientName,
    clientPhone,
    clientEmail,
    title,
    notes,
    cutQty,
    cutParams,
  ]);

  /** Al elegir un cliente registrado, autocompleta nombre/tel/correo */
  useEffect(() => {
    if (selectedClient) {
      setClientName(selectedClient.name);
      setClientPhone(selectedClient.phone ?? '');
      setClientEmail(selectedClient.email ?? '');
    }
  }, [selectedClient]);

  /* Tarifas iniciales desde Configuración (una sola vez) */
  const initialized = useRef(false);
  useEffect(() => {
    if (catalog && !initialized.current) {
      initialized.current = true;
      setCutRateStr(String(catalog.settings.cutCostPerPass ?? 0));
      setBandRateStr(String(catalog.settings.edgeBandServiceCostMl ?? 0));
      setCutParams(defaultCutParamsFrom(catalog.settings));
    }
  }, [catalog]);

  const boardMaterials: MaterialDTO[] = useMemo(
    () => (catalog?.materials ?? []).filter((m) => m.type === 'TABLERO' && m.active),
    [catalog]
  );

  /* Incluye los materiales retirados: un documento viejo puede usarlos y debe seguir
     editándose y cotizándose bien. El selector de arriba solo ofrece los activos. */
  const materialById = useMemo(() => {
    const map: Record<string, MaterialDTO> = {};
    for (const m of catalog?.materials ?? []) {
      if (m.type === 'TABLERO') map[m.id] = m;
    }
    return map;
  }, [catalog]);

  /* Costos guardados del documento que se edita: cada material que ya traía conserva su precio */
  const frozenCosts = useMemo(
    () => (editingQuotation?.kind === 'MAQUILA' ? frozenMaterialCosts(editingQuotation.maquilaLines) : null),
    [editingQuotation]
  );
  const keptMaterialById = useMemo(() => {
    if (!frozenCosts) return materialById;
    const map: Record<string, MaterialDTO> = {};
    for (const [id, m] of Object.entries(materialById)) map[id] = withFrozenCosts(m, frozenCosts);
    return map;
  }, [materialById, frozenCosts]);
  const pricedMaterialById = pricingMode === 'keep' ? keptMaterialById : materialById;

  const filteredMaterials = useMemo(() => {
    const q = norm(search.trim());
    if (!q) return boardMaterials;
    return boardMaterials.filter((m) => norm(m.name).includes(q) || norm(m.thickness ?? '').includes(q));
  }, [boardMaterials, search]);

  /* ----- modo edición: hidratar con la cotización de maquila a editar ----- */
  const hydratedIdRef = useRef<string | null>(null);
  useEffect(() => {
    const eq = editingQuotation;
    if (!eq || eq.kind !== 'MAQUILA' || hydratedIdRef.current === eq.id || !catalog) return;
    hydratedIdRef.current = eq.id;
    setTitle(eq.title ?? '');
    setClientId(eq.clientId ?? 'none');
    setClientName(eq.clientName);
    setClientPhone(eq.clientPhone ?? '');
    setClientEmail(eq.clientEmail ?? '');
    setNotes(eq.notes ?? '');
    setCutRateStr(String(eq.cutUnitCost));
    setBandRateStr(String(eq.edgeBandUnitCost));
    setPricingMode('keep');
    setOptimizationErrors([]);
    setOptimizedPlan(null);
    setPreviewOpen(false);
    setPreviewSheetIndex(0);

    // Las líneas derivadas/estimadas se hidratan SIEMPRE: al cambiar a Tableros
    // la tienda encuentra las hojas estimadas precargadas y solo ajusta a las reales
    let dropped = 0;
    const drafts: LineDraft[] = [];
    for (const ln of eq.maquilaLines) {
      if (materialById[ln.materialId]) {
        drafts.push({
          materialId: ln.materialId,
          sheets: String(ln.sheetsQty),
          ml: String(ln.edgeBandMl),
        });
      } else {
        dropped++;
      }
    }
    setLines(drafts);
    if (dropped > 0) {
      toast.warning(`${dropped} línea(s) usan materiales que ya no existen en el catálogo y se omitieron`);
    }

    if (eq.maquilaPieces?.length) {
      const hydratedPieces: PieceDraft[] = eq.maquilaPieces.map((p) => ({
        name: p.name,
        qty: String(p.qty),
        length: String(p.length),
        width: String(p.width),
        materialId: p.materialId ?? '',
        grain: p.grain,
        bandL1: p.bandL1,
        bandL2: p.bandL2,
        bandA1: p.bandA1,
        bandA2: p.bandA2,
        notes: p.notes ?? '',
      }));
      setPieces(hydratedPieces);
      if (!eq.sheetsEstimated && !eq.cutsEstimated && drafts.length > 0) {
        // Documento ya optimizado: abre directo en Tableros respetando hojas y pasadas reales
        const hydratedCutDraft = defaultCutParamsFrom(catalog.settings);
        setCutParams(hydratedCutDraft);
        setMode('tableros');
        setCutQty(eq.cutQty > 0 ? String(eq.cutQty) : '');
        setOptimizedSignature(piecesSignature(hydratedPieces, parseCutParams(hydratedCutDraft, catalog.settings)));
        return;
      }
      // Documento estimado (borrador legado o solicitud del portal): guiar a optimizar
      setMode('despiece');
      setCutQty(eq.cutQty > 0 && !eq.cutsEstimated ? String(eq.cutQty) : '');
      setOptimizedSignature(null);
      return;
    }

    setMode('tableros');
    setPieces([]);
    setOptimizedSignature(null);
    setCutQty(eq.cutQty > 0 ? String(eq.cutQty) : '');
  }, [editingQuotation, materialById, catalog]);

  function switchMode(next: 'despiece' | 'tableros') {
    if (next === mode) return;
    setMode(next);
  }

  /* ----- estado de optimización respecto al despiece y parámetros actuales ----- */
  const parsedCutOverrides = useMemo(
    () => parseCutParams(cutParams, catalog?.settings),
    [cutParams, catalog?.settings]
  );
  const activePieces = useMemo(() => activePiecesFrom(pieces), [pieces]);
  const currentPiecesSig = useMemo(
    () => piecesSignature(pieces, parsedCutOverrides),
    [pieces, parsedCutOverrides]
  );
  const isOptimizationStale =
    activePieces.length > 0 && optimizedSignature !== null && currentPiecesSig !== optimizedSignature;
  const needsOptimization =
    activePieces.length > 0 && (optimizedSignature === null || isOptimizationStale);

  /* ----- optimizar despiece y convertir a tableros completos ----- */
  function handleOptimizeAndConvert() {
    if (activePieces.length === 0) {
      toast.error('Captura o importa al menos una pieza para optimizar');
      return;
    }

    const errors: string[] = [];
    const rows: CutInputRow[] = [];

    pieces.forEach((p, idx) => {
      const hasData = p.name.trim() || p.materialId || parsePositive(p.length) > 0 || parsePositive(p.width) > 0;
      if (!hasData) return;
      const rowNum = idx + 1;
      const length = parsePositive(p.length);
      const width = parsePositive(p.width);
      if (length <= 0 || width <= 0) {
        errors.push(`Pieza ${rowNum}: captura largo y ancho en mm`);
        return;
      }
      const mat = p.materialId ? pricedMaterialById[p.materialId] : undefined;
      if (!p.materialId || !mat) {
        errors.push(`Pieza ${rowNum}: selecciona un material válido`);
        return;
      }
      if (!(mat.sheetCost && mat.sheetCost > 0)) {
        errors.push(`Pieza ${rowNum}: «${mat.name}» no tiene precio de hoja capturado`);
        return;
      }
      if (!(mat.sheetWidth && mat.sheetWidth > 0 && mat.sheetLength && mat.sheetLength > 0)) {
        errors.push(`Pieza ${rowNum}: «${mat.name}» no tiene medidas de hoja capturadas`);
        return;
      }
      rows.push({
        name: p.name.trim() || `Pieza ${rowNum}`,
        code: null,
        qty: Math.max(1, Math.round(parsePositive(p.qty) || 1)),
        length,
        width,
        materialId: p.materialId,
        material: {
          id: mat.id,
          name: mat.name,
          sheetWidth: mat.sheetWidth,
          sheetLength: mat.sheetLength,
          sheetCost: mat.sheetCost,
          isMaderado: mat.isMaderado,
        },
        grain: p.grain,
        bandL1: p.bandL1,
        bandL2: p.bandL2,
        bandA1: p.bandA1,
        bandA2: p.bandA2,
      });
    });

    if (errors.length > 0) {
      setOptimizationErrors(errors);
      toast.error(errors[0]);
      return;
    }

    const cfg = cutPlanConfigFromSettings(catalog?.settings, parsedCutOverrides);
    const result = optimizeCutPlan(rows, cfg);

    if (result.issues.length > 0) {
      const formattedIssues = result.issues.map((iss) => {
        const pieceList =
          iss.pieceNames.slice(0, 4).join(', ') +
          (iss.pieceNames.length > 4 ? ` y ${iss.pieceNames.length - 4} más` : '');
        const reason =
          iss.kind === 'NO_MATERIAL'
            ? 'sin material asignado'
            : iss.kind === 'NO_SHEET_DIMS'
              ? 'material sin medidas de hoja'
              : 'no cabe en la hoja útil';
        return `${iss.materialName}: ${pieceList} — ${reason}${iss.detail ? ` (${iss.detail})` : ''}`;
      });
      setOptimizationErrors(formattedIssues);
      toast.error('Hay piezas que no caben o tienen errores de material');
      return;
    }

    if (result.stats.length === 0) {
      setOptimizationErrors(['No se pudieron calcular tableros con las piezas capturadas.']);
      return;
    }

    setOptimizationErrors([]);
    setOptimizedPlan(result);
    setOptimizedSignature(currentPiecesSig);
    setPreviewSheetIndex(0);
    setLines(
      result.stats.map((s) => ({
        materialId: s.materialId,
        sheets: String(s.sheets),
        ml: s.edgeBandMl > 0 ? String(round2(s.edgeBandMl)) : '',
      }))
    );
    setCutQty(String(result.totals.passes));
    setMode('tableros');
    toast.success(
      `Optimizado: ${result.totals.sheets} ${result.totals.sheets === 1 ? 'tablero completo' : 'tableros completos'} · ${result.totals.passes} pasadas · ${num(result.totals.yieldPercent, 1)}% aprovechamiento`
    );
  }

  /* ----- despiece: plan de materiales estimado en vivo ----- */
  const plan = useMemo(() => {
    if (mode !== 'despiece') return null;
    const settings = settingsLike(catalog);
    const pieceLikes: MaquilaPieceLike[] = pieces.map((p) => ({
      name: p.name,
      qty: parsePositive(p.qty) || 0,
      length: parsePositive(p.length),
      width: parsePositive(p.width),
      materialId: p.materialId || null,
      grain: p.grain,
      bandL1: p.bandL1,
      bandL2: p.bandL2,
      bandA1: p.bandA1,
      bandA2: p.bandA2,
      material: p.materialId ? pricedMaterialById[p.materialId] ?? null : null,
    }));
    return planFromPieces(pieceLikes, {
      wasteFactorStandard: settings.wasteFactorStandard,
      wasteFactorMaderado: settings.wasteFactorMaderado,
      avgCutsPerSheet: catalog?.settings.avgCutsPerSheet ?? 0,
    });
  }, [mode, pieces, pricedMaterialById, catalog]);

  /* ----- totales en vivo ----- */
  const totalsWith = (mats: Record<string, MaterialDTO>) => {
    const settings = settingsLike(catalog);
    const parsedCut = Number(cutRateStr.replace(',', '.'));
    const parsedBand = Number(bandRateStr.replace(',', '.'));

    let maquilaLines: MaquilaLineLike[];
    if (mode === 'despiece') {
      maquilaLines = (plan?.perMaterial ?? []).map((m) => ({
        materialId: m.materialId,
        sheetsQty: m.sheetsQty,
        edgeBandMl: m.edgeBandMl,
        material: mats[m.materialId] ?? m.material,
      }));
    } else {
      maquilaLines = lines
        .filter((l) => mats[l.materialId])
        .map((l) => ({
          materialId: l.materialId,
          sheetsQty: parsePositive(l.sheets),
          edgeBandMl: parsePositive(l.ml),
          material: mats[l.materialId],
        }));
    }

    const cutEffective = parsePositive(cutQty) || (mode === 'despiece' ? (plan?.estimatedCuts ?? 0) : 0);
    return computeMaquilaTotals({
      lines: maquilaLines,
      cutQty: cutEffective,
      cutCostPerPass: Number.isFinite(parsedCut) && parsedCut >= 0 ? parsedCut : (settings.cutCostPerPass ?? 0),
      edgeBandServiceCostMl:
        Number.isFinite(parsedBand) && parsedBand >= 0 ? parsedBand : (settings.edgeBandServiceCostMl ?? 0),
      ivaRate: settings.ivaRate,
    });
  };
  const totals = useMemo(
    () => totalsWith(pricedMaterialById),
    [catalog, mode, lines, plan, pricedMaterialById, cutQty, cutRateStr, bandRateStr]
  );
  /** Diferencia entre recotizar con el catálogo de hoy y conservar los costos guardados */
  const priceDiff = useMemo(
    () => (frozenCosts ? totalsWith(materialById).totalWithIva - totalsWith(keptMaterialById).totalWithIva : 0),
    [catalog, mode, lines, plan, materialById, keptMaterialById, frozenCosts, cutQty, cutRateStr, bandRateStr]
  );

  const settings = settingsLike(catalog);
  const ivaPct = settings.ivaRate * 100;
  const cutsFromPlan = mode === 'despiece' && !cutQty.trim() && (plan?.estimatedCuts ?? 0) > 0;

  const canSave =
    clientName.trim().length > 0 &&
    totals.perLine.length > 0 &&
    !saving &&
    mode === 'tableros' &&
    !needsOptimization;

  /* ----- operaciones de líneas (modo tableros) ----- */
  function addMaterial(id: string) {
    setLines((prev) =>
      prev.some((l) => l.materialId === id) ? prev : [...prev, { materialId: id, sheets: '1', ml: '' }]
    );
  }
  function setLine(materialId: string, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l) => (l.materialId === materialId ? { ...l, ...patch } : l)));
  }
  function removeLine(materialId: string) {
    setLines((prev) => prev.filter((l) => l.materialId !== materialId));
  }

  /* ----- importación del Excel de formato ----- */
  async function handleImport(file: File) {
    setImporting(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/maquila/excel', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'No se pudo importar el archivo');
      const imported = (data.pieces as {
        name: string; qty: number; length: number; width: number; materialId: string;
        grain?: boolean; bandL1?: boolean; bandL2?: boolean; bandA1?: boolean; bandA2?: boolean; notes?: string | null;
      }[]).map((p) => ({
        name: p.name,
        qty: String(p.qty),
        length: String(p.length),
        width: String(p.width),
        materialId: p.materialId,
        grain: !!p.grain,
        bandL1: !!p.bandL1,
        bandL2: !!p.bandL2,
        bandA1: !!p.bandA1,
        bandA2: !!p.bandA2,
        notes: p.notes ?? '',
      }));
      let replace = pieces.length === 0;
      if (!replace) {
        replace = window.confirm(
          `Ya hay ${pieces.length} pieza(s) capturadas.\n\nAceptar: reemplazarlas con las ${imported.length} del archivo.\nCancelar: agregarlas al final.`
        );
      }
      setPieces((prev) => (replace ? imported : [...prev, ...imported]));
      if (data.errors?.length) {
        toast.warning(`${imported.length} pieza(s) importadas · ${data.errors.length} fila(s) con problema: ${data.errors.slice(0, 2).join(' · ')}`);
      } else {
        toast.success(`${imported.length} pieza(s) importadas del Excel`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al importar el archivo');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function resetForm() {
    clearDraft(MAQUILA_DRAFT_KEY);
    setDraftRestored(false);
    setEditingQuotation(null);
    hydratedIdRef.current = null;
    setTitle('');
    setMode('despiece');
    setPieces([]);
    setLines([]);
    setOptimizedPlan(null);
    setOptimizedSignature(null);
    setOptimizationErrors([]);
    setPreviewOpen(false);
    setPreviewSheetIndex(0);
    setCutParamsOpen(false);
    setCutQty('');
    setClientId('none');
    setClientName('');
    setClientPhone('');
    setClientEmail('');
    setNotes('');
    setExtraOpen(false);
    setPricingMode('keep');
    if (catalog) {
      setCutRateStr(String(catalog.settings.cutCostPerPass ?? 0));
      setBandRateStr(String(catalog.settings.edgeBandServiceCostMl ?? 0));
      setCutParams(defaultCutParamsFrom(catalog.settings));
    }
  }

  async function handleSave() {
    if (!canSave) return;
    setSaving(true);
    try {
      const cleanLines = lines.map((l) => ({
        materialId: l.materialId,
        sheetsQty: Math.max(0, Math.round(parsePositive(l.sheets))),
        edgeBandMl: parsePositive(l.ml),
      }));
      const cleanPieces = activePieces.map((p) => ({
        name: p.name.trim(),
        qty: Math.max(1, Math.round(parsePositive(p.qty) || 1)),
        length: parsePositive(p.length),
        width: parsePositive(p.width),
        materialId: p.materialId,
        grain: p.grain,
        bandL1: p.bandL1,
        bandL2: p.bandL2,
        bandA1: p.bandA1,
        bandA2: p.bandA2,
        notes: p.notes.trim() || null,
      }));
      const payload: QuotationInput = {
        clientId: clientId !== 'none' ? clientId : null,
        clientName: clientName.trim(),
        title: title.trim() || null,
        clientPhone: clientPhone.trim() || null,
        clientEmail: clientEmail.trim() || null,
        notes: notes.trim() || null,
        kind: 'MAQUILA',
        finish: 'BLANCO',
        applyDistributor: false,
        items: [],
        maquilaLines: cleanLines,
        cutQty: Math.round(parsePositive(cutQty)),
        ...(cleanPieces.length > 0
          ? {
              maquilaPieces: cleanPieces,
              cutsAreReal: true,
              sheetsEstimated: false,
              ...(optimizedPlan
                ? { cutPlanConfig: parsedCutOverrides }
                : {}),
            }
          : {}),
        cutCostPerPass: parsePositive(cutRateStr),
        edgeBandServiceCostMl: parsePositive(bandRateStr),
        ...(editingQuotation ? { pricing: pricingMode } : {}),
      };
      const isEdit = !!editingQuotation;
      const res = await fetch(isEdit ? `/api/quotations/${editingQuotation.id}` : '/api/quotations', {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Error al guardar la cotización');
      toast.success(
        isEdit
          ? editingQuotation!.orderCode
            ? `Pedido ${editingQuotation!.orderCode} actualizado — Rev. ${data.rev}`
            : `Cotización ${data.folio} actualizada`
          : `Cotización ${data.folio} guardada`
      );
      resetForm();
      // Guardar deja nota en el historial del cliente del CRM: su ficha también se refresca
      await Promise.all([fetchQuotations(), fetchClients()]);
      onNavigate?.('cotizaciones');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar la cotización');
    } finally {
      setSaving(false);
    }
  }

  if (!catalog) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-3 py-20 text-stone-500">
          <Loader2 className="w-8 h-8 animate-spin text-amber-600" aria-hidden />
          <p className="text-sm">Cargando catálogo…</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid gap-6 lg:gap-y-0 lg:gap-x-6 lg:grid-cols-[1fr_400px] lg:grid-rows-[auto_auto_minmax(0,1fr)] lg:flex-1 lg:min-h-0 items-start">
      {draftRestored && editingQuotation?.kind !== 'MAQUILA' && (
        <div className="lg:col-span-2 lg:mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>Borrador de maquila recuperado automáticamente de tu última sesión.</span>
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={resetForm}>
            Descartar borrador
          </Button>
        </div>
      )}
      {editingQuotation?.kind === 'MAQUILA' && (
        <div className="lg:col-span-2 lg:mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <p className="text-sm text-amber-900">
            Editando{' '}
            <strong>
              {editingQuotation.orderCode
                ? `pedido ${editingQuotation.orderCode} (Rev. ${editingQuotation.rev})`
                : editingQuotation.folio}
            </strong>
            {editingQuotation.orderCode && ' — al guardar se creará una revisión'}
          </p>
          <p className="basis-full text-xs text-amber-800 order-last">
            {Math.abs(priceDiff) < 0.005
              ? 'Se conserva el precio guardado de cada tablero y cintilla; un material nuevo toma el precio de hoy.'
              : pricingMode === 'keep'
                ? `Se conservan los precios guardados de tableros y cintilla. Con los precios de hoy el total cambiaría ${priceDiff > 0 ? '+' : '−'}${money(Math.abs(priceDiff))}.`
                : `Recotizando tableros y cintilla con los precios de hoy (${priceDiff > 0 ? '+' : '−'}${money(Math.abs(priceDiff))} frente a lo guardado).`}
            {Math.abs(priceDiff) >= 0.005 && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 pl-2 text-xs text-amber-900 underline"
                onClick={() => setPricingMode(pricingMode === 'keep' ? 'current' : 'keep')}
              >
                {pricingMode === 'keep' ? 'Actualizar a precios de hoy' : 'Conservar precios guardados'}
              </Button>
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={resetForm}
          >
            Cancelar edición
          </Button>
        </div>
      )}

      {/* ================= Columna izquierda: despiece o selector de tableros ================= */}
      <Card className="min-w-0 lg:row-start-3 lg:col-start-1 lg:h-full lg:min-h-0 lg:flex lg:flex-col">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="text-base flex items-center gap-2">
                {mode === 'despiece' ? (
                  <>
                    <Scissors className="w-4 h-4 text-amber-600" aria-hidden />
                    Despiece del cliente
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4 text-amber-600" aria-hidden />
                    Tableros del catálogo
                  </>
                )}
              </CardTitle>
              <CardDescription className="text-xs">
                {mode === 'despiece'
                  ? 'Captura pieza por pieza o importa el Excel · optimiza para convertir a tableros completos'
                  : 'Cotización por tableros completos al costo de hoja'}
              </CardDescription>
            </div>

            {/* Switch de modo de captura */}
            <div className="flex gap-1 rounded-lg bg-stone-100 p-1 border border-stone-200 shrink-0">
              {([
                { id: 'despiece', label: 'Despiece' },
                { id: 'tableros', label: 'Tableros' },
              ] as const).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => switchMode(t.id)}
                  aria-pressed={mode === t.id}
                  className={cn(
                    'px-3 py-1.5 text-xs font-medium rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                    mode === t.id
                      ? 'bg-white text-stone-900 shadow-sm'
                      : 'text-stone-500 hover:text-stone-800'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {mode === 'despiece' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => window.open('/api/maquila/excel', '_blank')}
                  className="border-stone-200"
                >
                  <FileDown className="w-3.5 h-3.5 text-emerald-600" aria-hidden />
                  Plantilla Excel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={importing}
                  className="border-stone-200"
                >
                  {importing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                  ) : (
                    <FileUp className="w-3.5 h-3.5 text-amber-600" aria-hidden />
                  )}
                  Importar Excel
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  aria-label="Archivo de Excel del cliente"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImport(f);
                  }}
                />
              </div>

              <Button
                type="button"
                size="sm"
                onClick={handleOptimizeAndConvert}
                disabled={activePieces.length === 0}
                className="bg-amber-600 hover:bg-amber-700 text-white font-medium"
              >
                <Zap className="w-3.5 h-3.5" aria-hidden />
                {isOptimizationStale ? 'Re-optimizar y convertir a tableros' : 'Optimizar y convertir a tableros'}
                <ArrowRight className="w-3.5 h-3.5" aria-hidden />
              </Button>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row gap-2 pt-2">
              <div className="relative flex-1">
                <Search
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400 pointer-events-none"
                  aria-hidden
                />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar tablero por nombre o espesor…"
                  aria-label="Buscar tablero por nombre o espesor"
                  className="pl-8 h-9 bg-white border-stone-200"
                />
              </div>
            </div>
          )}
        </CardHeader>

        <CardContent className="pt-0 lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
          {mode === 'despiece' ? (
            <div className="min-w-0 space-y-3 lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
              <Collapsible open={cutParamsOpen} onOpenChange={setCutParamsOpen}>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    aria-expanded={cutParamsOpen}
                    className="flex items-center gap-1.5 text-xs text-stone-600 hover:text-stone-900 outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
                  >
                    <ChevronDown
                      className={cn('w-3.5 h-3.5 transition-transform', cutParamsOpen && 'rotate-180')}
                      aria-hidden
                    />
                    <span>
                      Parámetros de corte: disco {parsedCutOverrides.sawKerfMm} mm · refilado {parsedCutOverrides.trimMarginMm} mm · canto {parsedCutOverrides.edgeBandThicknessMm} mm
                    </span>
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-2">
                  <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                      <div className="space-y-1">
                        <Label htmlFor="maq-kerf" className="text-[11px] text-stone-600">Disco / kerf (mm)</Label>
                        <Input
                          id="maq-kerf"
                          type="number"
                          min={0}
                          step={0.5}
                          value={cutParams.sawKerfMm}
                          onChange={(e) => setCutParams((p) => ({ ...p, sawKerfMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="maq-trim" className="text-[11px] text-stone-600">Refilado/lado (mm)</Label>
                        <Input
                          id="maq-trim"
                          type="number"
                          min={0}
                          step={1}
                          value={cutParams.trimMarginMm}
                          onChange={(e) => setCutParams((p) => ({ ...p, trimMarginMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="maq-band" className="text-[11px] text-stone-600">Cintilla (mm)</Label>
                        <Input
                          id="maq-band"
                          type="number"
                          min={0}
                          step={0.1}
                          value={cutParams.edgeBandThicknessMm}
                          onChange={(e) => setCutParams((p) => ({ ...p, edgeBandThicknessMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="maq-remw" className="text-[11px] text-stone-600">Retazo mín. (mm)</Label>
                        <Input
                          id="maq-remw"
                          type="number"
                          min={0}
                          step={10}
                          value={cutParams.minRemnantWidthMm}
                          onChange={(e) => setCutParams((p) => ({ ...p, minRemnantWidthMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="maq-reml" className="text-[11px] text-stone-600">Retazo máx. (mm)</Label>
                        <Input
                          id="maq-reml"
                          type="number"
                          min={0}
                          step={10}
                          value={cutParams.minRemnantLengthMm}
                          onChange={(e) => setCutParams((p) => ({ ...p, minRemnantLengthMm: e.target.value }))}
                          className="h-8 bg-white border-stone-200"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-4 text-xs text-stone-700">
                      <label className="flex items-center gap-2">
                        <Checkbox
                          checked={cutParams.deductEdgeBand}
                          onCheckedChange={(v) => setCutParams((p) => ({ ...p, deductEdgeBand: !!v }))}
                        />
                        Descontar cintilla del crudo
                      </label>
                      <label className="flex items-center gap-2">
                        <Checkbox
                          checked={cutParams.allowRotationNoGrain}
                          onCheckedChange={(v) => setCutParams((p) => ({ ...p, allowRotationNoGrain: !!v }))}
                        />
                        Girar piezas sin veta
                      </label>
                    </div>
                  </div>
                </CollapsibleContent>
              </Collapsible>
              {isOptimizationStale && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden />
                    El despiece cambió desde la última optimización.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleOptimizeAndConvert}
                    className="h-7 text-xs border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden />
                    Re-optimizar
                  </Button>
                </div>
              )}
              {optimizationErrors.length > 0 && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 space-y-1"
                >
                  <p className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" aria-hidden />
                    Corrige estos detalles antes de optimizar:
                  </p>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {optimizationErrors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}
              <PiecesEditor pieces={pieces} materials={boardMaterials} onChange={setPieces} />
            </div>
          ) : (
            <div
              className={cn('max-h-[70vh] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-y-auto -mx-1 px-1 space-y-1')}
              role="list"
              aria-label="Lista de tableros del catálogo"
            >
              {filteredMaterials.length === 0 && (
                <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                  <Search className="w-8 h-8 text-stone-300" aria-hidden />
                  <p className="text-sm text-stone-500">
                    Sin resultados para «{search.trim()}»
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSearch('')}
                  >
                    Limpiar filtros
                  </Button>
                </div>
              )}

              {filteredMaterials.map((m) => {
                const inLines = lines.find((l) => l.materialId === m.id);
                return (
                  <div
                    key={m.id}
                    role="listitem"
                    className="flex items-center gap-3 p-2 rounded-lg border border-transparent hover:border-stone-200 hover:bg-stone-50 transition-colors"
                  >
                    <div className="w-12 h-12 shrink-0 rounded-lg bg-stone-100 border border-stone-200 flex items-center justify-center">
                      <Package className="w-6 h-6 text-stone-400" aria-hidden />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-snug line-clamp-1" title={m.name}>
                        {m.name}
                      </p>
                      <p className="text-[11px] text-stone-500 leading-tight">
                        {[m.thickness, m.sheetWidth && m.sheetLength ? `${num(m.sheetWidth, 0)}×${num(m.sheetLength, 0)} mm` : null]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </p>
                      <p className="text-xs font-semibold text-amber-700 tabular-nums">
                        {money(m.sheetCost || 0)}
                        <span className="font-normal text-stone-400"> / tablero</span>
                        {(m.edgeBandCostMl || 0) > 0 && (
                          <span className="font-normal text-stone-500">
                            {' '}
                            · cintilla {money(m.edgeBandCostMl || 0)}/m
                          </span>
                        )}
                      </p>
                    </div>

                    {!inLines ? (
                      <Button
                        size="icon"
                        aria-label={`Agregar ${m.name}`}
                        title="Agregar a la cotización"
                        onClick={() => addMaterial(m.id)}
                        className="h-8 w-8 shrink-0 bg-brand-600 hover:bg-brand-700 text-white rounded-lg"
                      >
                        <Plus className="w-4 h-4" aria-hidden />
                      </Button>
                    ) : (
                      <Badge variant="secondary" className="shrink-0 bg-brand-50 text-brand-700 border border-brand-200">
                        Agregado
                      </Badge>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ================= Columna derecha: panel de cotización ================= */}
      <Card className="flex flex-col lg:row-start-3 lg:col-start-2 lg:h-full lg:min-h-0">
        <CardHeader className="pb-3 shrink-0">
          <CardTitle className="text-base flex items-center gap-2">
            <Calculator className="w-4 h-4 text-amber-600" aria-hidden />
            {editingQuotation?.kind === 'MAQUILA' ? 'Editar maquila' : 'Nueva cotización de maquila'}
          </CardTitle>
          <CardDescription className="text-xs">
            Tableros y cintilla al costo · servicios por corte y encintado
          </CardDescription>
        </CardHeader>

        <CardContent className="flex-1 min-h-0 overflow-y-auto space-y-5 pb-4">
          {/* Cliente */}
          <section className="space-y-2" aria-label="Datos del cliente">
            <div className="space-y-1.5">
              <Label htmlFor="maquila-title" className="text-xs text-stone-600">
                Nombre de la cotización (opcional)
              </Label>
              <Input
                id="maquila-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Despiece closet Carlos — 5 tableros"
                className="h-9 border-stone-200"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="maquila-client-registered" className="text-xs text-stone-600">
                Cliente del CRM
              </Label>
              <ClientCombobox
                id="maquila-client-registered"
                clients={clients}
                value={clientId}
                onChange={setClientId}
                emptyValue="none"
                emptyLabel="Cliente ocasional (sin registro)"
                allowCreate
                ariaLabel="Seleccionar cliente registrado"
              />
              {selectedClient && (selectedClient.phone || selectedClient.email) && (
                <p className="text-[11px] text-stone-500">
                  Contacto: {[selectedClient.phone, selectedClient.email].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="maquila-client-name" className="text-xs text-stone-600">
                Nombre <span className="text-red-600" aria-hidden>*</span>
              </Label>
              <Input
                id="maquila-client-name"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder={selectedClient ? 'Nombre del cliente' : 'Nombre del cliente ocasional'}
                required
                aria-required="true"
                readOnly={!!selectedClient}
                className={cn('h-9 border-stone-200', selectedClient && 'bg-stone-50 text-stone-500')}
              />
            </div>

            <Collapsible open={extraOpen} onOpenChange={setExtraOpen}>
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs text-stone-500 hover:text-stone-800 outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
                  aria-expanded={extraOpen}
                >
                  <ChevronDown
                    className={cn('w-3.5 h-3.5 transition-transform', extraOpen && 'rotate-180')}
                    aria-hidden
                  />
                  Teléfono, correo y notas (opcional)
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2.5 pt-2.5">
                <div className="space-y-1.5">
                  <Label htmlFor="maquila-client-phone" className="text-xs text-stone-600">
                    Teléfono
                  </Label>
                  <Input
                    id="maquila-client-phone"
                    value={clientPhone}
                    onChange={(e) => setClientPhone(e.target.value)}
                    placeholder="Ej. 55 1234 5678"
                    type="tel"
                    readOnly={!!selectedClient}
                    className={cn('h-9 border-stone-200', selectedClient && 'bg-stone-50 text-stone-500')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="maquila-client-email" className="text-xs text-stone-600">
                    Correo electrónico
                  </Label>
                  <Input
                    id="maquila-client-email"
                    value={clientEmail}
                    onChange={(e) => setClientEmail(e.target.value)}
                    placeholder="cliente@correo.com"
                    type="email"
                    readOnly={!!selectedClient}
                    className={cn('h-9 border-stone-200', selectedClient && 'bg-stone-50 text-stone-500')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="maquila-notes" className="text-xs text-stone-600">
                    Notas
                  </Label>
                  <Textarea
                    id="maquila-notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Observaciones para esta maquila…"
                    rows={2}
                    className="min-h-0"
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </section>

          <Separator />

          {/* Materiales: estimados desde el despiece o capturados a mano */}
          <section className="space-y-1" aria-label="Materiales de la maquila">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-stone-600">
                {mode === 'despiece' ? 'Materiales estimados' : 'Materiales'}
              </Label>
              <div className="flex items-center gap-1">
                {mode === 'despiece' ? (
                  <Badge variant="secondary" className="bg-amber-50 text-amber-700 border border-amber-200">
                    Pendiente de optimizar
                  </Badge>
                ) : (
                  <>
                    <Badge variant="secondary" className="bg-stone-100 text-stone-600 border border-stone-200">
                      {lines.length} {lines.length === 1 ? 'línea' : 'líneas'}
                    </Badge>
                    {lines.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setLines([]);
                          setOptimizedPlan(null);
                          setOptimizedSignature(null);
                        }}
                        aria-label="Quitar todos los materiales"
                        title="Quitar todos los materiales"
                        className="h-7 px-2 text-xs text-stone-500 hover:text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="w-3 h-3 mr-1" aria-hidden />
                        Vaciar
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>

            {mode === 'despiece' ? (
              (plan?.perMaterial.length ?? 0) === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                  <Package className="w-8 h-8 text-stone-300" aria-hidden />
                  <p className="text-sm text-stone-500">
                    Captura o importa las piezas del cliente
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 pt-1">
                  <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 space-y-2">
                    <div className="divide-y divide-stone-200/70">
                      {plan!.perMaterial.map((m) => (
                        <div key={m.materialId} className="py-1.5 first:pt-0 last:pb-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-medium leading-tight" title={m.material?.name}>
                                {m.material?.name ?? 'Material'}
                              </p>
                              <p className="text-[11px] text-stone-500">
                                {m.piecesCount} {m.piecesCount === 1 ? 'pieza' : 'piezas'} · {num(m.areaM2)} m² ·{' '}
                                {num(m.edgeBandMl)} m cintilla
                              </p>
                            </div>
                            <span className="text-xs font-medium text-stone-500 tabular-nums whitespace-nowrap">
                              ~{m.sheetsQty} {m.sheetsQty === 1 ? 'hoja' : 'hojas'}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleOptimizeAndConvert}
                    className="w-full bg-amber-600 hover:bg-amber-700 text-white font-medium"
                  >
                    <Zap className="w-4 h-4" aria-hidden />
                    {isOptimizationStale ? 'Re-optimizar y convertir a tableros' : 'Optimizar y convertir a tableros'}
                    <ArrowRight className="w-4 h-4" aria-hidden />
                  </Button>
                  <p className="text-[11px] text-stone-500 text-center">
                    Siempre se cotizan tableros completos. Optimiza el despiece para calcular hojas reales, cintilla y pasadas de sierra.
                  </p>
                </div>
              )
            ) : (
              <div className="space-y-2">
                {activePieces.length > 0 && (
                  needsOptimization ? (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 space-y-2">
                      <p className="flex items-start gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden />
                        <span>
                          Tienes {activePieces.length} {activePieces.length === 1 ? 'fila' : 'filas'} en despiece sin optimizar en estos tableros.
                        </span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleOptimizeAndConvert}
                          className="h-7 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                        >
                          <Zap className="w-3 h-3" aria-hidden />
                          Optimizar y convertir
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPieces([]);
                            setOptimizedPlan(null);
                            setOptimizedSignature(null);
                            setOptimizationErrors([]);
                          }}
                          className="h-7 text-xs text-amber-800 hover:bg-amber-100"
                        >
                          Quitar despiece
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 p-2.5 text-xs text-emerald-950 space-y-2">
                      <p className="flex items-start gap-1.5 font-medium">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden />
                        <span>
                          {optimizedPlan
                            ? `Optimizado: ${optimizedPlan.totals.sheets} ${optimizedPlan.totals.sheets === 1 ? 'tablero' : 'tableros'} · ${optimizedPlan.totals.pieces} piezas · ${num(optimizedPlan.totals.yieldPercent, 1)}% aprovech. · ${optimizedPlan.totals.passes} pasadas`
                            : `Despiece adjunto (${activePieces.length} ${activePieces.length === 1 ? 'fila' : 'filas'})`}
                        </span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {optimizedPlan && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPreviewOpen(true)}
                            className="h-7 text-xs border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-100"
                          >
                            <Eye className="w-3 h-3" aria-hidden />
                            Ver planos
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setMode('despiece')}
                          className="h-7 text-xs border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-100"
                        >
                          <Scissors className="w-3 h-3" aria-hidden />
                          Editar piezas
                        </Button>
                        {!optimizedPlan && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={handleOptimizeAndConvert}
                            className="h-7 text-xs border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-100"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden />
                            Re-optimizar
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                )}

                {lines.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                    <Package className="w-8 h-8 text-stone-300" aria-hidden />
                    <p className="text-sm text-stone-500">Agrega tableros del catálogo</p>
                  </div>
                ) : (
                  <div className="divide-y divide-stone-100">
                    {lines.map((l, li) => {
                      const m = pricedMaterialById[l.materialId];
                      const per = totals.perLine[li];
                      if (!m || !per) return null;
                      return (
                        <div key={l.materialId} className="py-2.5 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-medium leading-tight" title={m.name}>
                                {m.name}
                              </p>
                              <p className="text-[11px] text-stone-500">
                                Hoja {money(m.sheetCost || 0)}
                                {(m.edgeBandCostMl || 0) > 0 && ` · cintilla ${money(m.edgeBandCostMl || 0)}/m`}
                              </p>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => removeLine(l.materialId)}
                              aria-label={`Eliminar ${m.name} de la cotización`}
                              title="Eliminar de la cotización"
                              className="h-7 w-7 shrink-0 text-red-500 hover:text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden />
                            </Button>
                          </div>
                          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                            <div className="space-y-1">
                              <Label className="text-[11px] text-stone-500">Tableros</Label>
                              <Input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                step={1}
                                value={l.sheets}
                                onChange={(e) => setLine(l.materialId, { sheets: e.target.value })}
                                aria-label={`Tableros de ${m.name}`}
                                className="h-8 border-stone-200"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[11px] text-stone-500">Cintilla (m)</Label>
                              <Input
                                type="number"
                                inputMode="decimal"
                                min={0}
                                step={0.1}
                                value={l.ml}
                                onChange={(e) => setLine(l.materialId, { ml: e.target.value })}
                                placeholder="0"
                                aria-label={`Metros de cintilla de ${m.name}`}
                                className="h-8 border-stone-200"
                              />
                            </div>
                            <span className="text-sm font-semibold tabular-nums pb-1.5 whitespace-nowrap">
                              {money(per.total)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          <Separator />

          {/* Servicios */}
          <section className="space-y-3" aria-label="Servicios de maquila">
            <div className="space-y-1.5">
              <Label htmlFor="cut-qty" className="text-xs text-stone-600">
                Cortes (pasadas de sierra)
              </Label>
              <Input
                id="cut-qty"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={cutQty}
                onChange={(e) => setCutQty(e.target.value)}
                placeholder={mode === 'despiece' && (plan?.estimatedCuts ?? 0) > 0 ? String(plan!.estimatedCuts) : '0'}
                className="h-9 w-full sm:max-w-[180px] border-stone-200"
              />
              <p className="text-[11px] text-stone-500">
                {money(totals.cutTotal)} · tarifa {money(parsePositive(cutRateStr))}/pasada
                {cutsFromPlan && (
                  <span className="text-amber-700 font-medium"> · estimado del despiece (ajústalo si lo conoces)</span>
                )}
              </p>
            </div>

            <Collapsible open={ratesOpen} onOpenChange={setRatesOpen}>
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs text-stone-500 hover:text-stone-800 outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
                  aria-expanded={ratesOpen}
                >
                  <ChevronDown
                    className={cn('w-3.5 h-3.5 transition-transform', ratesOpen && 'rotate-180')}
                    aria-hidden
                  />
                  Ajustar tarifas de esta cotización (opcional)
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="grid grid-cols-2 gap-3 pt-2.5">
                <div className="space-y-1.5">
                  <Label htmlFor="cut-rate" className="text-xs text-stone-600">
                    Tarifa por pasada
                  </Label>
                  <Input
                    id="cut-rate"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={1}
                    value={cutRateStr}
                    onChange={(e) => setCutRateStr(e.target.value)}
                    className="h-8 border-stone-200"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="band-rate" className="text-xs text-stone-600">
                    Tarifa encintado/ml
                  </Label>
                  <Input
                    id="band-rate"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={1}
                    value={bandRateStr}
                    onChange={(e) => setBandRateStr(e.target.value)}
                    className="h-8 border-stone-200"
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </section>

          <Separator />

          {/* Totales en vivo */}
          <section className="space-y-1" aria-label="Totales de la maquila" aria-live="polite">
            <div className="flex justify-between text-sm py-1">
              <span className="text-stone-500">
                Tableros ({totals.perLine.reduce((a, l) => a + l.sheetsQty, 0)}
                {mode === 'despiece' ? ' est.' : ''})
              </span>
              <span className="tabular-nums">{money(totals.sheetsTotal)}</span>
            </div>
            <div className="flex justify-between text-sm py-1">
              <span className="text-stone-500">Cintilla (material)</span>
              <span className="tabular-nums">{money(totals.bandMaterialTotal)}</span>
            </div>
            <div className="flex justify-between text-sm py-1">
              <span className="text-stone-500">Servicio de corte</span>
              <span className="tabular-nums">{money(totals.cutTotal)}</span>
            </div>
            <div className="flex justify-between text-sm py-1">
              <span className="text-stone-500">Encintado ({num(totals.edgeBandMlTotal)} m)</span>
              <span className="tabular-nums">{money(totals.edgeBandTotal)}</span>
            </div>

            <Separator className="my-1.5" />
            <div className="flex justify-between text-sm py-1">
              <span className="text-stone-500">Subtotal</span>
              <span className="tabular-nums">{money(totals.subtotal)}</span>
            </div>
            <div className="flex justify-between text-sm py-1">
              <span className="text-stone-500">IVA ({ivaPct % 1 === 0 ? ivaPct : ivaPct.toFixed(1)}%)</span>
              <span className="tabular-nums">{money(totals.ivaAmount)}</span>
            </div>
          </section>

          <p className="text-[11px] text-center text-stone-500">
            Entrega estimada: {formatDate(new Date(Date.now() + (settings.deliveryDaysMaquila ?? 7) * 86400000))} ·{' '}
            {settings.deliveryDaysMaquila ?? 7} días (editable al guardar)
          </p>
        </CardContent>

        {/* Footer fijo con total y botón Guardar */}
        <div className="shrink-0 sticky bottom-0 border-t border-stone-200 bg-white/95 backdrop-blur px-6 py-3 rounded-b-xl space-y-2">
          <div className="flex justify-between items-baseline">
            <span className="text-xs font-bold text-stone-700 uppercase tracking-wide">TOTAL (CON IVA)</span>
            <span className="text-xl font-bold text-amber-700 tabular-nums">
              {money(totals.totalWithIva)}
            </span>
          </div>
          <Button
            onClick={handleSave}
            disabled={!canSave}
            aria-label="Guardar cotización de maquila"
            className="w-full h-10 text-sm font-semibold bg-brand-600 hover:bg-brand-700 text-white"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                Guardando…
              </>
            ) : (
              <>
                <Calculator className="w-4 h-4" aria-hidden />
                {editingQuotation?.kind === 'MAQUILA' ? 'Guardar cambios' : 'Guardar cotización'}
              </>
            )}
          </Button>
          {mode === 'despiece' && (
            <p className="text-[11px] text-center text-amber-700 font-medium">
              Optimiza el despiece para convertirlo a tableros completos antes de guardar
            </p>
          )}
          {mode === 'tableros' && needsOptimization && (
            <p className="text-[11px] text-center text-amber-700 font-medium">
              El despiece cambió — vuelve a optimizar antes de guardar
            </p>
          )}
          {mode === 'tableros' && !needsOptimization && !clientName.trim() && (
            <p className="text-[11px] text-center text-stone-400">
              Escribe el nombre del cliente para habilitar el guardado
            </p>
          )}
          {mode === 'tableros' && !needsOptimization && clientName.trim() && totals.perLine.length === 0 && (
            <p className="text-[11px] text-center text-stone-400">
              Agrega al menos un tablero para habilitar el guardado
            </p>
          )}
        </div>
      </Card>

      {/* Vista previa de planos de corte */}
      {optimizedPlan && (
        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent className="max-w-4xl sm:max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <div className="flex flex-wrap items-start justify-between gap-2 pr-8">
                <div className="space-y-1">
                  <DialogTitle className="flex items-center gap-2">
                    <Scissors className="w-4 h-4 text-amber-600" aria-hidden />
                    Vista previa del plan de corte
                  </DialogTitle>
                  <DialogDescription>
                    Distribución optimizada en tableros completos (disco {parsedCutOverrides.sawKerfMm} mm · refilado {parsedCutOverrides.trimMarginMm} mm/lado)
                  </DialogDescription>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const csv = buildMaquilaPiecesCsv(
                      activePieces.map((p, i) => {
                        const mat = p.materialId ? pricedMaterialById[p.materialId] : undefined;
                        return {
                          name: p.name.trim() || `Pieza ${i + 1}`,
                          qty: Math.max(1, Math.round(parsePositive(p.qty) || 1)),
                          length: parsePositive(p.length),
                          width: parsePositive(p.width),
                          materialName: mat?.name ?? '',
                          thickness: mat?.thickness ?? '',
                          grain: p.grain,
                          bandL1: p.bandL1,
                          bandL2: p.bandL2,
                          bandA1: p.bandA1,
                          bandA2: p.bandA2,
                          notes: p.notes.trim(),
                        };
                      })
                    );
                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'despiece-maquila.csv';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="border-stone-200"
                >
                  <FileDown className="w-3.5 h-3.5 text-emerald-600" aria-hidden />
                  Descargar piezas (CSV)
                </Button>
              </div>
            </DialogHeader>

            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {[
                  { label: 'Tableros', value: String(optimizedPlan.totals.sheets) },
                  { label: 'Piezas', value: String(optimizedPlan.totals.pieces) },
                  { label: 'Pasadas', value: String(optimizedPlan.totals.passes) },
                  { label: 'Aprovech.', value: `${num(optimizedPlan.totals.yieldPercent, 1)}%` },
                  { label: 'Merma', value: `${num(optimizedPlan.totals.wastePercent, 1)}%` },
                ].map((k) => (
                  <div key={k.label} className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                    <div className="text-[11px] text-stone-500">{k.label}</div>
                    <div className="text-lg font-bold tabular-nums">{k.value}</div>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-stone-200 divide-y divide-stone-100 text-xs">
                {optimizedPlan.stats.map((s) => (
                  <div key={s.materialId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="font-medium text-stone-800">{s.materialName}</span>
                    <span className="text-stone-600 tabular-nums">
                      <strong>{s.sheets}</strong> {s.sheets === 1 ? 'tablero' : 'tableros'} · {s.piecesCount} piezas · {s.passes} pasadas · {num(s.edgeBandMl)} m cintilla
                    </span>
                  </div>
                ))}
              </div>

              {optimizedPlan.sheets[previewSheetIndex] && (() => {
                const currentSheet = optimizedPlan.sheets[previewSheetIndex];
                return (
                  <div className="space-y-2 rounded-lg border border-stone-200 p-3 bg-white">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold">
                          Tablero {previewSheetIndex + 1} de {optimizedPlan.sheets.length} · {currentSheet.materialName}
                        </p>
                        <p className="text-xs text-stone-500">
                          {currentSheet.pieces.length} piezas · {currentSheet.passes} pasadas · aprovech. {num(currentSheet.yieldPercent, 1)}% · {currentSheet.sheetLengthMm} × {currentSheet.sheetWidthMm} mm
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label="Tablero anterior"
                          onClick={() => setPreviewSheetIndex((i) => Math.max(0, i - 1))}
                          disabled={previewSheetIndex === 0}
                        >
                          <ChevronLeft className="w-4 h-4" aria-hidden />
                        </Button>
                        <span className="text-xs text-stone-500 tabular-nums">
                          {previewSheetIndex + 1} / {optimizedPlan.sheets.length}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label="Tablero siguiente"
                          onClick={() => setPreviewSheetIndex((i) => Math.min(optimizedPlan.sheets.length - 1, i + 1))}
                          disabled={previewSheetIndex >= optimizedPlan.sheets.length - 1}
                        >
                          <ChevronRight className="w-4 h-4" aria-hidden />
                        </Button>
                      </div>
                    </div>
                    <CutBoardSvg sheet={currentSheet} />
                  </div>
                );
              })()}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
