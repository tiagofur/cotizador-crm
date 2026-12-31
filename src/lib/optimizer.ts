/* ============================================================
 * Optimizador de corte 2D (guillotina) — cocinas y maquila
 * Entrada: filas de despiece en mm (veta, cantos) + material con
 * medidas de hoja. Salida: hojas con layout de piezas, pasadas de
 * sierra (incluido refilado, base del cobro de corte), retazos
 * útiles y estadísticas por material.
 * Estrategias: best-fit guillotina con split vertical/horizontal
 * primero y strip (tiras). Gana quien use menos hojas; desempate
 * por mayor área de retazo útil. La hoja se trabaja acostada: el
 * lado largo va sobre el eje X, que es también el eje de la veta, y
 * las piezas con veta no rotan 90°.
 * Puro y sin IO: mismo contrato cliente/servidor que pricing.
 * ============================================================ */

import { pieceBandMl } from './maquila-pricing';

/* ---------- Entradas ---------- */

export interface CutMaterialLike {
  id: string;
  name: string;
  /** Medidas de hoja estándar en mm; da igual cuál sea el lado largo (el catálogo las captura ancho × largo) */
  sheetWidth?: number | null;
  sheetLength?: number | null;
  sheetCost?: number | null;
  isMaderado?: boolean;
}

export interface CutInputRow {
  name: string;
  code?: string | null;
  qty: number;
  /** Largo final en mm (medida terminada, cantos incluidos) */
  length: number;
  /** Ancho final en mm */
  width: number;
  materialId: string | null;
  material?: CutMaterialLike | null;
  /** Veta: true = la pieza no puede girar 90°; su largo va sobre el lado largo de la hoja */
  grain?: boolean;
  /** Canto en lados LARGOS (descuenta espesor del ancho en crudo) */
  bandL1?: boolean;
  bandL2?: boolean;
  /** Canto en lados ANCHOS (descuenta espesor del largo en crudo) */
  bandA1?: boolean;
  bandA2?: boolean;
}

export interface CutTrimMargins {
  topMm: number;
  bottomMm: number;
  leftMm: number;
  rightMm: number;
}

export interface CutPlanConfig {
  /** Espesor del disco de sierra (desaparece en cada corte) */
  sawKerfMm: number;
  /** Refilado perimetral de la hoja (cada lado con margen > 0 = 1 pasada) */
  trim: CutTrimMargins;
  /** Descontar el espesor de cintilla de las piezas con canto */
  deductEdgeBand: boolean;
  edgeBandThicknessMm: number;
  /** Girar 90° las piezas sin veta */
  allowRotationNoGrain: boolean;
  /** Retazo útil: cabe en un rectángulo minRemnantLength × minRemnantWidth */
  minRemnantWidthMm: number;
  minRemnantLengthMm: number;
}

export const DEFAULT_CUT_PLAN_CONFIG: CutPlanConfig = {
  sawKerfMm: 4,
  trim: { topMm: 10, bottomMm: 10, leftMm: 10, rightMm: 10 },
  deductEdgeBand: true,
  edgeBandThicknessMm: 1,
  allowRotationNoGrain: true,
  minRemnantWidthMm: 400,
  minRemnantLengthMm: 600,
};

export function normalizeCutPlanConfig(input: Partial<CutPlanConfig> = {}): CutPlanConfig {
  const t = input.trim ?? DEFAULT_CUT_PLAN_CONFIG.trim;
  return {
    sawKerfMm: Math.max(0, input.sawKerfMm ?? DEFAULT_CUT_PLAN_CONFIG.sawKerfMm),
    trim: {
      topMm: Math.max(0, t.topMm ?? DEFAULT_CUT_PLAN_CONFIG.trim.topMm),
      bottomMm: Math.max(0, t.bottomMm ?? DEFAULT_CUT_PLAN_CONFIG.trim.bottomMm),
      leftMm: Math.max(0, t.leftMm ?? DEFAULT_CUT_PLAN_CONFIG.trim.leftMm),
      rightMm: Math.max(0, t.rightMm ?? DEFAULT_CUT_PLAN_CONFIG.trim.rightMm),
    },
    deductEdgeBand: input.deductEdgeBand ?? DEFAULT_CUT_PLAN_CONFIG.deductEdgeBand,
    edgeBandThicknessMm: Math.max(0, input.edgeBandThicknessMm ?? DEFAULT_CUT_PLAN_CONFIG.edgeBandThicknessMm),
    allowRotationNoGrain: input.allowRotationNoGrain ?? DEFAULT_CUT_PLAN_CONFIG.allowRotationNoGrain,
    minRemnantWidthMm: Math.max(0, input.minRemnantWidthMm ?? DEFAULT_CUT_PLAN_CONFIG.minRemnantWidthMm),
    minRemnantLengthMm: Math.max(0, input.minRemnantLengthMm ?? DEFAULT_CUT_PLAN_CONFIG.minRemnantLengthMm),
  };
}

export interface CutSettingsLike {
  sawKerfMm?: number | null;
  trimMarginMm?: number | null;
  edgeBandThicknessMm?: number | null;
  minRemnantWidthMm?: number | null;
  minRemnantLengthMm?: number | null;
}

export interface CutPlanConfigOverrides {
  sawKerfMm?: number;
  trimMarginMm?: number;
  deductEdgeBand?: boolean;
  edgeBandThicknessMm?: number;
  allowRotationNoGrain?: boolean;
  minRemnantWidthMm?: number;
  minRemnantLengthMm?: number;
}

export function cutPlanConfigFromSettings(
  settings: CutSettingsLike | null | undefined,
  overrides: CutPlanConfigOverrides = {}
): CutPlanConfig {
  return normalizeCutPlanConfig({
    sawKerfMm: overrides.sawKerfMm ?? settings?.sawKerfMm ?? DEFAULT_CUT_PLAN_CONFIG.sawKerfMm,
    trim: defaultTrim(overrides.trimMarginMm ?? settings?.trimMarginMm ?? DEFAULT_CUT_PLAN_CONFIG.trim.topMm),
    deductEdgeBand: overrides.deductEdgeBand ?? DEFAULT_CUT_PLAN_CONFIG.deductEdgeBand,
    edgeBandThicknessMm: overrides.edgeBandThicknessMm ?? settings?.edgeBandThicknessMm ?? DEFAULT_CUT_PLAN_CONFIG.edgeBandThicknessMm,
    allowRotationNoGrain: overrides.allowRotationNoGrain ?? DEFAULT_CUT_PLAN_CONFIG.allowRotationNoGrain,
    minRemnantWidthMm: overrides.minRemnantWidthMm ?? settings?.minRemnantWidthMm ?? DEFAULT_CUT_PLAN_CONFIG.minRemnantWidthMm,
    minRemnantLengthMm: overrides.minRemnantLengthMm ?? settings?.minRemnantLengthMm ?? DEFAULT_CUT_PLAN_CONFIG.minRemnantLengthMm,
  });
}

export function defaultTrim(marginMm: number): CutTrimMargins {
  const m = Math.max(0, marginMm);
  return { topMm: m, bottomMm: m, leftMm: m, rightMm: m };
}

/* ---------- Salidas ---------- */

/** Fase de la pasada: 1 refilado, 2 longitudinal (rip), 3 transversal */
export type CutPhase = 1 | 2 | 3;

export interface CutLine {
  phase: CutPhase;
  /** H = línea a y fija (longitudinal), V = línea a x fija (transversal) */
  orientation: 'H' | 'V';
  positionMm: number;
  fromMm: number;
  toMm: number;
  /** Secuencia de referencia 1-based dentro de la hoja */
  order: number;
}

export interface CutPlacedPiece {
  ref: string;
  name: string;
  code: string | null;
  /** Copia 1..qty de la fila original */
  copy: number;
  xMm: number;
  yMm: number;
  /** Medidas colocadas (tras rotación si aplica) */
  lengthMm: number;
  widthMm: number;
  rotated: boolean;
  bandTop: boolean;
  bandBottom: boolean;
  bandLeft: boolean;
  bandRight: boolean;
}

export interface CutRemnant {
  xMm: number;
  yMm: number;
  lengthMm: number;
  widthMm: number;
}

export interface CutSheet {
  /** 1-based dentro del material */
  index: number;
  materialId: string;
  materialName: string;
  sheetLengthMm: number;
  sheetWidthMm: number;
  trim: CutTrimMargins;
  pieces: CutPlacedPiece[];
  cutLines: CutLine[];
  /** Retazos útiles (≥ umbral configurado), en coords de hoja cruda */
  remnants: CutRemnant[];
  passes: number;
  netAreaM2: number;
  grossAreaM2: number;
  usableRemnantAreaM2: number;
  wasteAreaM2: number;
  wastePercent: number;
  yieldPercent: number;
}

export interface CutMaterialStat {
  materialId: string;
  materialName: string;
  sheets: number;
  piecesCount: number;
  passes: number;
  netAreaM2: number;
  grossAreaM2: number;
  usableRemnantAreaM2: number;
  wasteAreaM2: number;
  wastePercent: number;
  yieldPercent: number;
  /** Σ ml de cintilla del despiece del material (medidas finales) */
  edgeBandMl: number;
  unitSheetCost: number;
  /** $ del material en tableros completos */
  sheetsTotal: number;
}

export type CutPlanIssueKind = 'NO_MATERIAL' | 'NO_SHEET_DIMS' | 'PIECE_TOO_BIG';

export interface CutPlanIssue {
  materialId: string | null;
  materialName: string;
  kind: CutPlanIssueKind;
  pieceNames: string[];
  detail?: string;
}

export interface CutPlanTotals {
  sheets: number;
  pieces: number;
  passes: number;
  netAreaM2: number;
  grossAreaM2: number;
  usableRemnantAreaM2: number;
  wasteAreaM2: number;
  wastePercent: number;
  yieldPercent: number;
}

export interface CutPlanResult {
  sheets: CutSheet[];
  stats: CutMaterialStat[];
  totals: CutPlanTotals;
  issues: CutPlanIssue[];
}

/* ---------- Internos ---------- */

interface UnrolledPiece {
  ref: string;
  name: string;
  code: string | null;
  copy: number;
  /** mm en crudo (canto descontado) */
  length: number;
  width: number;
  grain: boolean;
  bandL1: boolean;
  bandL2: boolean;
  bandA1: boolean;
  bandA2: boolean;
  area: number;
}

interface Orientation {
  l: number;
  w: number;
  rotated: boolean;
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type PendingCut = Omit<CutLine, 'order'>;

interface SheetOutcome {
  pieces: CutPlacedPiece[];
  cuts: PendingCut[];
  freeRects: FreeRect[];
  strategy: CutStrategyId;
}

export type CutStrategyId = 'best-fit-v' | 'best-fit-h' | 'strip';

const EPS = 1e-6;

function fitsOrientations(p: UnrolledPiece, boxW: number, boxH: number, cfg: CutPlanConfig): Orientation[] {
  const out: Orientation[] = [];
  if (p.length <= boxW + EPS && p.width <= boxH + EPS) out.push({ l: p.length, w: p.width, rotated: false });
  if (cfg.allowRotationNoGrain && !p.grain && p.width <= boxW + EPS && p.length <= boxH + EPS) {
    out.push({ l: p.width, w: p.length, rotated: true });
  }
  return out;
}

function bandsFor(p: UnrolledPiece, rotated: boolean) {
  if (!rotated) {
    return { bandTop: p.bandL1, bandBottom: p.bandL2, bandLeft: p.bandA1, bandRight: p.bandA2 };
  }
  return { bandTop: p.bandA1, bandBottom: p.bandA2, bandLeft: p.bandL1, bandRight: p.bandL2 };
}

/** Mejor ajuste sobre rects libres: mínima área sobrante; sin rotación preferida en empate */
function packSheetGuillotine(
  demand: UnrolledPiece[],
  usable: FreeRect,
  cfg: CutPlanConfig,
  primaryFirst: 'V' | 'H'
): SheetOutcome {
  const freeRects: FreeRect[] = [{ ...usable }];
  const pieces: CutPlacedPiece[] = [];
  const cuts: PendingCut[] = [];
  const placedRefs = new Set<string>();
  const kerf = cfg.sawKerfMm;

  for (const p of demand) {
    if (placedRefs.has(p.ref)) continue;
    let best: { rect: FreeRect; rectIndex: number; o: Orientation; score: number } | null = null;
    for (let i = 0; i < freeRects.length; i++) {
      const r = freeRects[i];
      for (const o of fitsOrientations(p, r.w, r.h, cfg)) {
        const score = r.w * r.h - o.l * o.w;
        if (!best || score < best.score - EPS) best = { rect: r, rectIndex: i, o, score };
      }
    }
    if (!best) continue;

    const { rect: r } = best;
    const { l, w, rotated } = best.o;
    freeRects.splice(best.rectIndex, 1);
    const x = r.x;
    const y = r.y;

    if (primaryFirst === 'V') {
      // Columna de ancho l sobre el lado izquierdo del rect; resto a la derecha
      if (r.w - l > EPS) {
        cuts.push({ phase: 3, orientation: 'V', positionMm: x + l, fromMm: y, toMm: y + r.h });
        const rw = r.w - l - kerf;
        if (rw > EPS) freeRects.push({ x: x + l + kerf, y: r.y, w: rw, h: r.h });
      }
      if (r.h - w > EPS) {
        cuts.push({ phase: 2, orientation: 'H', positionMm: y + w, fromMm: x, toMm: x + l });
        const rh = r.h - w - kerf;
        if (rh > EPS) freeRects.push({ x: r.x, y: y + w + kerf, w: l, h: rh });
      }
    } else {
      // Fila de alto w sobre la parte superior del rect; resto abajo
      if (r.h - w > EPS) {
        cuts.push({ phase: 2, orientation: 'H', positionMm: y + w, fromMm: x, toMm: x + r.w });
        const rh = r.h - w - kerf;
        if (rh > EPS) freeRects.push({ x: r.x, y: y + w + kerf, w: r.w, h: rh });
      }
      if (r.w - l > EPS) {
        cuts.push({ phase: 3, orientation: 'V', positionMm: x + l, fromMm: y, toMm: y + w });
        const rw = r.w - l - kerf;
        if (rw > EPS) freeRects.push({ x: x + l + kerf, y: r.y, w: rw, h: w });
      }
    }

    pieces.push({
      ref: p.ref,
      name: p.name,
      code: p.code,
      copy: p.copy,
      xMm: x,
      yMm: y,
      lengthMm: l,
      widthMm: w,
      rotated,
      ...bandsFor(p, rotated),
    });
    placedRefs.add(p.ref);
  }

  return { pieces, cuts, freeRects, strategy: primaryFirst === 'V' ? 'best-fit-v' : 'best-fit-h' };
}

/** Strip packing: tiras horizontales; semilla = pieza más alta que quepa */
function packSheetStrip(demand: UnrolledPiece[], usable: FreeRect, cfg: CutPlanConfig): SheetOutcome {
  const pieces: CutPlacedPiece[] = [];
  const cuts: PendingCut[] = [];
  const freeRects: FreeRect[] = [];
  const placedRefs = new Set<string>();
  const kerf = cfg.sawKerfMm;
  const left = usable.x;
  const top = usable.y;
  const right = usable.x + usable.w;
  const bottom = usable.y + usable.h;
  let currentY = top;

  while (bottom - currentY > EPS) {
    const remainH = bottom - currentY;
    // Semilla: mayor altura que quepa en lo restante; empate lo resuelve el orden FFD
    let seed: { p: UnrolledPiece; o: Orientation } | null = null;
    for (const p of demand) {
      if (placedRefs.has(p.ref)) continue;
      const os = fitsOrientations(p, usable.w, remainH, cfg);
      for (const o of os) {
        if (!seed || o.w > seed.o.w + EPS) seed = { p, o };
      }
    }
    if (!seed) break;

    const stripH = seed.o.w;
    // La tira se separa del resto antes de despedazarla (op. real de sierra)
    if (remainH - stripH > EPS) {
      cuts.push({ phase: 2, orientation: 'H', positionMm: currentY + stripH, fromMm: left, toMm: right });
    }

    const place = (p: UnrolledPiece, o: Orientation, x: number) => {
      pieces.push({
        ref: p.ref,
        name: p.name,
        code: p.code,
        copy: p.copy,
        xMm: x,
        yMm: currentY,
        lengthMm: o.l,
        widthMm: o.w,
        rotated: o.rotated,
        ...bandsFor(p, o.rotated),
      });
      placedRefs.add(p.ref);
      if (right - (x + o.l) > EPS) {
        cuts.push({ phase: 3, orientation: 'V', positionMm: x + o.l, fromMm: currentY, toMm: currentY + stripH });
      }
      if (stripH - o.w > EPS) {
        cuts.push({ phase: 2, orientation: 'H', positionMm: currentY + o.w, fromMm: x, toMm: x + o.l });
      }
    };

    place(seed.p, seed.o, left);
    let x = left + seed.o.l + kerf;

    for (const p of demand) {
      if (placedRefs.has(p.ref)) continue;
      const remW = right - x;
      if (remW <= EPS) break;
      const os = fitsOrientations(p, remW, stripH, cfg);
      if (!os.length) continue;
      place(p, os[0], x);
      x += os[0].l + kerf;
    }

    // Retazo al final de la tira (solo si alcanza el umbral)
    const endRemW = right - x;
    if (endRemW > EPS) freeRects.push({ x, y: currentY, w: endRemW, h: stripH });

    currentY += stripH + kerf;
  }

  // Retazo bajo la última tira
  const bottomRemH = bottom - currentY;
  if (bottomRemH > EPS) freeRects.push({ x: left, y: currentY, w: usable.w, h: bottomRemH });

  return { pieces, cuts, freeRects, strategy: 'strip' };
}

function trimCuts(sheetL: number, sheetW: number, trim: CutTrimMargins): PendingCut[] {
  const cuts: PendingCut[] = [];
  if (trim.leftMm > 0) cuts.push({ phase: 1, orientation: 'V', positionMm: trim.leftMm, fromMm: 0, toMm: sheetW });
  if (trim.rightMm > 0) cuts.push({ phase: 1, orientation: 'V', positionMm: sheetL - trim.rightMm, fromMm: 0, toMm: sheetW });
  if (trim.topMm > 0) cuts.push({ phase: 1, orientation: 'H', positionMm: trim.topMm, fromMm: 0, toMm: sheetL });
  if (trim.bottomMm > 0) cuts.push({ phase: 1, orientation: 'H', positionMm: sheetW - trim.bottomMm, fromMm: 0, toMm: sheetL });
  return cuts;
}

function tooBigDetail(p: UnrolledPiece, usable: FreeRect, sheetL: number): string {
  const usefulL = Math.round(usable.w);
  const usefulW = Math.round(usable.h);
  const pieceW = Math.round(p.width);
  if (p.width <= usable.w + EPS && p.length <= usable.h + EPS) {
    // Cabría girada: con veta eso la deja cruzada, así que lo usual es que largo y ancho estén al revés
    if (p.grain) {
      return `Con veta el largo va sobre el lado largo de la hoja y el ancho (${pieceW} mm) excede el lado corto (${usefulW} mm). Si la veta corre por el lado de ${pieceW} mm, invierte largo y ancho.`;
    }
    return 'Solo cabe girada 90°; activa "Girar piezas sin veta".';
  }
  // Excede el largo útil pero no la hoja cruda: el refilado en las puntas es lo que la deja fuera
  if (p.length > usable.w + EPS && p.length <= sheetL + EPS && p.width <= usable.h + EPS) {
    return `Mide ${Math.round(p.length)} mm de largo y la hoja ${Math.round(sheetL)} mm: solo cabe sin refilado en las puntas (largo útil ${usefulL} mm).`;
  }
  return `Zona útil ${usefulL} × ${usefulW} mm.`;
}

function isUsefulRemnant(r: FreeRect, cfg: CutPlanConfig): boolean {
  const lo = Math.min(cfg.minRemnantWidthMm, cfg.minRemnantLengthMm);
  const hi = Math.max(cfg.minRemnantWidthMm, cfg.minRemnantLengthMm);
  return Math.min(r.w, r.h) >= lo - EPS && Math.max(r.w, r.h) >= hi - EPS;
}

/** Empaqueta la demanda hoja por hoja; null si alguna pieza se queda sin lugar */
function packAll(
  demand: UnrolledPiece[],
  usable: FreeRect,
  cfg: CutPlanConfig,
  strategy: CutStrategyId
): SheetOutcome[] | null {
  const pending = [...demand];
  const sheets: SheetOutcome[] = [];
  while (pending.length) {
    const outcome =
      strategy === 'strip' ? packSheetStrip(pending, usable, cfg) : packSheetGuillotine(pending, usable, cfg, strategy === 'best-fit-v' ? 'V' : 'H');
    if (!outcome.pieces.length) return null;
    const placedSet = new Set(outcome.pieces.map((p) => p.ref));
    for (let i = pending.length - 1; i >= 0; i--) {
      if (placedSet.has(pending[i].ref)) pending.splice(i, 1);
    }
    sheets.push(outcome);
  }
  return sheets;
}

function sheetModel(
  outcome: SheetOutcome,
  index: number,
  materialId: string,
  materialName: string,
  sheetL: number,
  sheetW: number,
  cfg: CutPlanConfig
): CutSheet {
  const netArea = outcome.pieces.reduce((a, p) => a + p.lengthMm * p.widthMm, 0);
  const remnantArea = outcome.freeRects
    .filter((r) => isUsefulRemnant(r, cfg))
    .reduce((a, r) => a + r.w * r.h, 0);
  const grossArea = sheetL * sheetW;
  const wasteArea = grossArea - netArea - remnantArea;
  const cutLines: CutLine[] = [...trimCuts(sheetL, sheetW, cfg.trim), ...outcome.cuts].map((c, i) => ({ ...c, order: i + 1 }));
  return {
    index,
    materialId,
    materialName,
    sheetLengthMm: sheetL,
    sheetWidthMm: sheetW,
    trim: cfg.trim,
    pieces: outcome.pieces,
    cutLines,
    remnants: outcome.freeRects
      .filter((r) => isUsefulRemnant(r, cfg))
      .map((r) => ({ xMm: r.x, yMm: r.y, lengthMm: r.w, widthMm: r.h })),
    passes: cutLines.length,
    netAreaM2: netArea / 1e6,
    grossAreaM2: grossArea / 1e6,
    usableRemnantAreaM2: remnantArea / 1e6,
    wasteAreaM2: wasteArea / 1e6,
    wastePercent: grossArea > 0 ? (wasteArea / grossArea) * 100 : 0,
    yieldPercent: grossArea > 0 ? (netArea / grossArea) * 100 : 0,
  };
}

/* ---------- Punto de entrada ---------- */

/**
 * Optimiza el despiece por material: desenrolla cantidades, corre 3
 * estrategias por material y elige menos hojas → más retazo útil.
 * Las piezas sin material, materiales sin medidas de hoja y piezas que
 * no caben se reportan en `issues` sin romper el resto del plan.
 */
export function optimizeCutPlan(rows: CutInputRow[], configInput: Partial<CutPlanConfig> = {}): CutPlanResult {
  const cfg = normalizeCutPlanConfig(configInput);

  // Desenrollado y descuento de canto en crudo
  const unrolled: UnrolledPiece[] = [];
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri];
    const qty = Math.max(0, Math.round(row.qty || 0));
    const t = cfg.deductEdgeBand ? cfg.edgeBandThicknessMm : 0;
    const rawL = Math.max(1, (row.length || 0) - (row.bandA1 ? t : 0) - (row.bandA2 ? t : 0));
    const rawW = Math.max(1, (row.width || 0) - (row.bandL1 ? t : 0) - (row.bandL2 ? t : 0));
    for (let c = 1; c <= qty; c++) {
      unrolled.push({
        ref: `${ri}-${c}`,
        name: row.name,
        code: row.code ?? null,
        copy: c,
        length: rawL,
        width: rawW,
        grain: !!row.grain,
        bandL1: !!row.bandL1,
        bandL2: !!row.bandL2,
        bandA1: !!row.bandA1,
        bandA2: !!row.bandA2,
        area: rawL * rawW,
      });
    }
  }

  const issues = new Map<string, CutPlanIssue>();
  const addIssue = (issue: Omit<CutPlanIssue, 'pieceNames'>, pieceName: string) => {
    // El motivo va en la llave: piezas del mismo material se separan por qué no entraron
    const key = `${issue.materialId ?? ''}|${issue.kind}|${issue.detail ?? ''}`;
    const existing = issues.get(key);
    if (existing) {
      if (!existing.pieceNames.includes(pieceName)) existing.pieceNames.push(pieceName);
    } else {
      issues.set(key, { ...issue, pieceNames: [pieceName] });
    }
  };

  // Agrupa por material; separa piezas sin material o sin hoja medible
  const byMaterial = new Map<string, { material: CutMaterialLike; pieces: UnrolledPiece[]; rows: CutInputRow[] }>();
  for (const p of unrolled) {
    const ri = Number(p.ref.split('-')[0]);
    const row = rows[ri];
    if (!row?.materialId || !row.material) {
      addIssue({ materialId: null, materialName: row?.materialId ?? 'Sin material', kind: 'NO_MATERIAL' }, p.name);
      continue;
    }
    if (!byMaterial.has(row.materialId)) byMaterial.set(row.materialId, { material: row.material, pieces: [], rows: [] });
    const group = byMaterial.get(row.materialId)!;
    const sheetL = group.material.sheetLength ?? 0;
    const sheetW = group.material.sheetWidth ?? 0;
    if (sheetL <= 0 || sheetW <= 0) {
      addIssue({ materialId: row.materialId, materialName: group.material.name, kind: 'NO_SHEET_DIMS' }, p.name);
      continue;
    }
    group.pieces.push(p);
    if (!group.rows.includes(row)) group.rows.push(row);
  }

  const sheets: CutSheet[] = [];
  const stats: CutMaterialStat[] = [];

  for (const [materialId, group] of byMaterial) {
    // La hoja se acuesta con el lado largo sobre X (eje de la veta), venga como venga del catálogo
    const sheetL = Math.max(group.material.sheetLength ?? 0, group.material.sheetWidth ?? 0);
    const sheetW = Math.min(group.material.sheetLength ?? 0, group.material.sheetWidth ?? 0);
    const usable: FreeRect = {
      x: cfg.trim.leftMm,
      y: cfg.trim.topMm,
      w: sheetL - cfg.trim.leftMm - cfg.trim.rightMm,
      h: sheetW - cfg.trim.topMm - cfg.trim.bottomMm,
    };
    if (usable.w <= 0 || usable.h <= 0) {
      const names = group.pieces.map((p) => p.name);
      addIssue(
        { materialId, materialName: group.material.name, kind: 'NO_SHEET_DIMS', detail: 'El refilado consume toda la hoja' },
        names[0] ?? ''
      );
      continue;
    }

    // Pre-chequeo: piezas que no caben en la hoja útil se excluyen con aviso (medidas terminadas + motivo)
    const fittable: UnrolledPiece[] = [];
    for (const p of group.pieces) {
      if (fitsOrientations(p, usable.w, usable.h, cfg).length) {
        fittable.push(p);
      } else {
        const row = rows[Number(p.ref.split('-')[0])];
        const qty = Math.max(0, Math.round(row.qty || 0));
        addIssue(
          { materialId, materialName: group.material.name, kind: 'PIECE_TOO_BIG', detail: tooBigDetail(p, usable, sheetL) },
          `${p.name} ${Math.round(row.length)}×${Math.round(row.width)}${qty > 1 ? ` ×${qty}` : ''}`
        );
      }
    }
    if (!fittable.length) continue;

    // First-fit decreasing por área, luego lado largo
    fittable.sort(
      (a, b) => b.area - a.area || b.length - a.length || b.width - a.width || a.name.localeCompare(b.name) || a.copy - b.copy
    );

    const candidates: (SheetOutcome[] | null)[] = [
      packAll(fittable, usable, cfg, 'best-fit-v'),
      packAll(fittable, usable, cfg, 'best-fit-h'),
      packAll(fittable, usable, cfg, 'strip'),
    ];
    const valid = candidates.filter((c): c is SheetOutcome[] => !!c);
    if (!valid.length) continue;

    const remnantAreaOf = (outcomes: SheetOutcome[]) =>
      outcomes.reduce(
        (a, o) => a + o.freeRects.filter((r) => isUsefulRemnant(r, cfg)).reduce((b, r) => b + r.w * r.h, 0),
        0
      );
    valid.sort((a, b) => a.length - b.length || remnantAreaOf(b) - remnantAreaOf(a));
    const winner = valid[0];

    const baseIndex = sheets.filter((s) => s.materialId === materialId).length;
    winner.forEach((outcome, i) => {
      sheets.push(sheetModel(outcome, baseIndex + i + 1, materialId, group.material.name, sheetL, sheetW, cfg));
    });

    const matSheets = winner.length;
    const matPieces = fittable.length;
    const matNet = sheets.filter((s) => s.materialId === materialId).reduce((a, s) => a + s.netAreaM2, 0);
    const matGross = matSheets * ((sheetL * sheetW) / 1e6);
    const matRemnant = sheets.filter((s) => s.materialId === materialId).reduce((a, s) => a + s.usableRemnantAreaM2, 0);
    const matWaste = matGross - matNet - matRemnant;
    // Solo la cintilla de las piezas que sí se colocan: la que no cabe en la hoja no se corta en este plan
    const edgeBandMl = fittable.reduce((a, p) => a + pieceBandMl({ ...rows[Number(p.ref.split('-')[0])], qty: 1 }), 0);
    const unitSheetCost = group.material.sheetCost ?? 0;
    stats.push({
      materialId,
      materialName: group.material.name,
      sheets: matSheets,
      piecesCount: matPieces,
      passes: sheets.filter((s) => s.materialId === materialId).reduce((a, s) => a + s.passes, 0),
      netAreaM2: matNet,
      grossAreaM2: matGross,
      usableRemnantAreaM2: matRemnant,
      wasteAreaM2: matWaste,
      wastePercent: matGross > 0 ? (matWaste / matGross) * 100 : 0,
      yieldPercent: matGross > 0 ? (matNet / matGross) * 100 : 0,
      edgeBandMl,
      unitSheetCost,
      sheetsTotal: matSheets * unitSheetCost,
    });
  }

  const totals: CutPlanTotals = stats.reduce(
    (acc, s) => ({
      sheets: acc.sheets + s.sheets,
      pieces: acc.pieces + s.piecesCount,
      passes: acc.passes + s.passes,
      netAreaM2: acc.netAreaM2 + s.netAreaM2,
      grossAreaM2: acc.grossAreaM2 + s.grossAreaM2,
      usableRemnantAreaM2: acc.usableRemnantAreaM2 + s.usableRemnantAreaM2,
      wasteAreaM2: acc.wasteAreaM2 + s.wasteAreaM2,
      wastePercent: 0,
      yieldPercent: 0,
    }),
    { sheets: 0, pieces: 0, passes: 0, netAreaM2: 0, grossAreaM2: 0, usableRemnantAreaM2: 0, wasteAreaM2: 0, wastePercent: 0, yieldPercent: 0 }
  );
  totals.wastePercent = totals.grossAreaM2 > 0 ? (totals.wasteAreaM2 / totals.grossAreaM2) * 100 : 0;
  totals.yieldPercent = totals.grossAreaM2 > 0 ? (totals.netAreaM2 / totals.grossAreaM2) * 100 : 0;

  return { sheets, stats, totals, issues: [...issues.values()] };
}
