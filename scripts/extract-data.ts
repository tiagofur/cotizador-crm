/* Extract & audit all 54 kitchen modules from Cotizador_Muebles_Dinamico.xlsx into prisma/seed-data.json */
import * as XLSX from 'xlsx';
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_THICKNESS_MM,
  normalizeFormula,
  parseMaterialThicknessMm,
  resolvePieceDimensions,
} from '../src/lib/piece-formulas';

const DEFAULT_SRC = '/Users/tiagofur/Documents/stonitalia/cocinas-std/Cotizador_Muebles_Dinamico.xlsx';
const SRC = process.argv[2] || DEFAULT_SRC;
const OUT = path.resolve(__dirname, '../prisma/seed-data.json');

const wb = XLSX.readFile(SRC, { cellDates: false, cellFormula: true, sheetStubs: true });
const S = {
  cubiertas: '🧱 Cubiertas',
  medidas: '📐 Medidas Muebles',
  despiece: '📋 Explosión y Despiece',
  config: '⚙️ Configuración Costos',
  equivalencia: '🔁 Equivalencia Códigos',
};

const num = (v: unknown): number =>
  typeof v === 'number'
    ? v
    : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))
      ? Number(v)
      : 0;
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());

function cellVal(ws: XLSX.WorkSheet, row1: number, col1: number): unknown {
  const addr = XLSX.utils.encode_cell({ r: row1 - 1, c: col1 - 1 });
  return ws[addr]?.v ?? null;
}

function cellFormula(ws: XLSX.WorkSheet, row1: number, col1: number): string | null {
  const addr = XLSX.utils.encode_cell({ r: row1 - 1, c: col1 - 1 });
  const f = ws[addr]?.f;
  return typeof f === 'string' && f.trim() !== '' ? f.trim() : null;
}

function sheetRows(ws: XLSX.WorkSheet): { maxRow: number; maxCol: number } {
  const ref = ws['!ref'];
  if (!ref) return { maxRow: 0, maxCol: 0 };
  const range = XLSX.utils.decode_range(ref);
  return { maxRow: range.e.r + 1, maxCol: range.e.c + 1 };
}

/** Traduce una fórmula de celda Excel en `Explosión y Despiece` a nuestra sintaxis paramétrica. */
function translateExcelFormula(rawFormula: string | null, row1: number): string | null {
  if (!rawFormula) return null;
  let expr = rawFormula.trim();
  if (expr.startsWith('=')) expr = expr.slice(1).trim();
  // Mapear columnas de la fila: W -> E (espesor), X -> X (ancho), Y -> Y (alto), Z -> Z (fondo piezas)
  const re = new RegExp(`\\$?([WXYZ])\\$?${row1}\\b`, 'g');
  expr = expr.replace(re, (_, col: string) => (col === 'W' ? 'E' : col));
  return normalizeFormula(expr);
}

/** Normalización de códigos con typos / altura corregida. */
const CODE_FIX_MAP: Record<string, string> = {
  'G1P-4079': 'B1P-4079',
  'B3C4079': 'B3C-4079',
  'BCP-7072': 'BCP-7079',
  'BCP-8072': 'BCP-8079',
  'BCP-9072': 'BCP-9079',
};

function fixCode(raw: string): string {
  const c = raw.trim();
  return CODE_FIX_MAP[c] ?? c;
}

function categoryForCode(code: string): string {
  if (/^(AEC|A1P|A2P|ABA|ANI|AMI)-/.test(code)) return 'Alacena';
  if (/^(BT1P|BT2P)-/.test(code)) return 'Gabinete Tarja';
  if (/^(BEC|B1P|BCP|B2P|B3C|BMI|B1C|BNI|BNT)-/.test(code)) return 'Gabinete';
  if (/^(D1P|D2P|HOR|DNI)-/.test(code)) return 'Despensa';
  if (/^PAN-/.test(code)) return 'Panel';
  if (/^ZOC-/.test(code)) return 'Zoclo';
  return 'Otro';
}

const IMAGE_RULES: Array<[RegExp, string]> = [
  [/^AEC-/, '/uploads/furniture/ala-rin.png'],
  [/^A1P-/, '/uploads/furniture/ala-1pu.png'],
  [/^A2P-/, '/uploads/furniture/ala-2pu.png'],
  [/^ABA-/, '/uploads/furniture/ala-bas.png'],
  [/^ANI-/, '/uploads/furniture/ala-nic.png'],
  [/^AMI-/, '/uploads/furniture/ala-mic.png'],
  [/^BEC-/, '/uploads/furniture/gab-rin.png'],
  [/^B1P-/, '/uploads/furniture/gab-1pu.png'],
  [/^BCP-(40|50|60)/, '/uploads/furniture/gab-1pu.png'],
  [/^BCP-(70|80|90)/, '/uploads/furniture/gab-2pu.png'],
  [/^B2P-/, '/uploads/furniture/gab-2pu.png'],
  [/^B3C-/, '/uploads/furniture/gab-3ca.png'],
  [/^B1C-/, '/uploads/furniture/gab-3ca.png'],
  [/^BMI-/, '/uploads/furniture/gab-nic.png'],
  [/^BNI-/, '/uploads/furniture/gab-nic.png'],
  [/^BNT-/, '/uploads/furniture/gab-nic.png'],
  [/^BT1P-/, '/uploads/furniture/tar.png'],
  [/^BT2P-/, '/uploads/furniture/tar.png'],
  [/^HOR-/, '/uploads/furniture/des-hor.png'],
  [/^DNI-/, '/uploads/furniture/des-nic.png'],
  [/^D1P-/, '/uploads/furniture/des-1pu.png'],
  [/^D2P-/, '/uploads/furniture/des-2pu.png'],
  [/^PAN-/, '/uploads/furniture/panel.png'],
  [/^ZOC-/, '/uploads/furniture/zoclo.png'],
];

function imageForCode(code: string): string | null {
  const rule = IMAGE_RULES.find(([re]) => re.test(code));
  return rule ? rule[1] : null;
}

/* ---------- 1. Materials & hardware from Configuración Costos ---------- */
const cfgWs = wb.Sheets[S.config];
const cfgDim = sheetRows(cfgWs);

const sheetInfo: Record<string, { w: number; l: number; cost: number; m2WithWaste: number }> = {};
const cintillas: Record<string, { cost: number; type: string }> = {};
const thicknessMap: Record<string, string> = {};

const WASTE = 1.08;

for (let r = 1; r <= cfgDim.maxRow; r++) {
  const sName = str(cellVal(cfgWs, r, 9));
  const sw = num(cellVal(cfgWs, r, 10));
  const sl = num(cellVal(cfgWs, r, 11));
  const sc = num(cellVal(cfgWs, r, 13));
  if (sName && sw > 0 && sl > 0 && sc > 0) {
    const m2 = (sw / 1000) * (sl / 1000);
    sheetInfo[sName] = { w: sw, l: sl, cost: sc, m2WithWaste: (sc / m2) * WASTE };
  }
  const cName = str(cellVal(cfgWs, r, 5));
  if (cName && num(cellVal(cfgWs, r, 6)) > 0) {
    cintillas[cName] = { cost: num(cellVal(cfgWs, r, 6)), type: str(cellVal(cfgWs, r, 7)) };
  }
  // P{r} puede ser fórmula (p. ej. "A5"); resolver si referencia A{row}
  const pFormula = cellFormula(cfgWs, r, 16);
  let tName = str(cellVal(cfgWs, r, 16));
  if ((!tName || tName === '0') && pFormula) {
    const m = pFormula.trim().match(/^=?\$?A\$?(\d+)$/i);
    if (m) tName = str(cellVal(cfgWs, Number(m[1]), 1));
  }
  const tVal = num(cellVal(cfgWs, r, 17));
  if (tName && tVal > 0) {
    thicknessMap[tName] = `${tVal}mm`;
  }
}

interface MaterialSeed {
  name: string;
  type: string;
  costPerM2: number | null;
  costPerMl?: number | null;
  edgeBandCostMl: number | null;
  edgeBandName: string | null;
  sheetWidth: number | null;
  sheetLength: number | null;
  sheetCost: number | null;
  thickness: string | null;
  notes: string | null;
  isMaderado: boolean;
  active: boolean;
}

const materials: MaterialSeed[] = [];
const CUBIERTA_NAMES = new Set(['GRANITO', 'MELAMINA', 'SIN CUBIERTA']);

for (let r = 5; r <= 7; r++) {
  const name = str(cellVal(cfgWs, r, 1));
  if (!name || CUBIERTA_NAMES.has(name)) continue;
  const si = sheetInfo[`${name} MDF 15mm`] || sheetInfo[name] || null;
  const rawCost = num(cellVal(cfgWs, r, 2));
  const cost = rawCost > 0 ? rawCost : (si ? si.m2WithWaste : 0);
  if (cost <= 0) continue;
  const ci = cintillas[name] || null;
  materials.push({
    name,
    type: 'TABLERO',
    costPerM2: Math.round(cost * 10000) / 10000,
    edgeBandCostMl: ci ? ci.cost : null,
    edgeBandName: ci ? ci.type : null,
    sheetWidth: si ? si.w : null,
    sheetLength: si ? si.l : null,
    sheetCost: si ? si.cost : null,
    thickness: thicknessMap[name] || '15.5mm',
    notes: str(cellVal(cfgWs, r, 3)) || null,
    isMaderado: name === 'VESTO NOUGAT',
    active: true,
  });
}

// Extra board sheets (Blanco Hidrofugo / Lamina Merino)
for (const [name, si] of Object.entries(sheetInfo)) {
  if (materials.some((m) => name.startsWith(m.name))) continue;
  const cost = si.cost / ((si.w * si.l) / 1_000_000);
  materials.push({
    name: name.replace(' MDF 15mm', '').replace(' 16mm', ''),
    type: 'TABLERO',
    costPerM2: Math.round(cost * 100) / 100,
    edgeBandCostMl: null,
    edgeBandName: null,
    sheetWidth: si.w,
    sheetLength: si.l,
    sheetCost: si.cost,
    thickness: name.includes('16') ? '16mm' : '15mm',
    notes: 'Tablero para cubiertas de melamina (combinado con lámina)',
    isMaderado: false,
    active: true,
  });
}

// Calcular MELAMINA cubierta por ML desde la fórmula de N11: (N7+N8)*L11 + (J11/1000*2 + K11/1000*2 + 0.4)*F7
const hidro = sheetInfo['BLANCO HIDROFUGO 16mm'];
const merino = sheetInfo['LAMINA MERINO'];
const cubJ = num(cellVal(cfgWs, 11, 10)) || 2400;
const cubK = num(cellVal(cfgWs, 11, 11)) || 600;
const cubL = num(cellVal(cfgWs, 11, 12)) || 0.6;
const cubEdgeCost = cintillas['CUBIERTAS MELAMINA']?.cost ?? 20;
const melaminaMlCost =
  hidro && merino
    ? Math.round(((hidro.m2WithWaste + merino.m2WithWaste) * cubL + ((cubJ / 1000) * 2 + (cubK / 1000) * 2 + 0.4) * cubEdgeCost) * 100) / 100
    : 0;

// Cubiertas
for (let r = 23; r <= 25; r++) {
  const name = str(cellVal(cfgWs, r, 1));
  if (!CUBIERTA_NAMES.has(name)) continue;
  let notes = str(cellVal(cfgWs, r, 3));
  const extra = [str(cellVal(cfgWs, r, 5)), str(cellVal(cfgWs, r, 7)), str(cellVal(cfgWs, r, 8))]
    .filter(Boolean)
    .join(' | ');
  if (extra) notes = (notes ? `${notes}. ` : '') + extra;
  const rawMl = num(cellVal(cfgWs, r, 2));
  const costPerMl = name === 'MELAMINA' && rawMl <= 0 ? melaminaMlCost : rawMl;
  materials.push({
    name,
    type: 'CUBIERTA',
    costPerM2: null,
    costPerMl,
    edgeBandCostMl: null,
    edgeBandName: null,
    sheetWidth: null,
    sheetLength: null,
    sheetCost: null,
    thickness: null,
    notes: notes || null,
    isMaderado: false,
    active: true,
  });
}

// Hardware ACTIVOS (rows 11..20)
const hardware: Array<{
  name: string;
  unitCost: number;
  unit: string;
  active: boolean;
  notes: string | null;
}> = [];
const seenHw = new Set<string>();
for (let r = 11; r <= 20; r++) {
  const name = str(cellVal(cfgWs, r, 1));
  const cost = num(cellVal(cfgWs, r, 2));
  if (!name || cost <= 0 || seenHw.has(name)) continue;
  hardware.push({
    name,
    unitCost: cost,
    unit: str(cellVal(cfgWs, r, 3)) || 'Pieza',
    active: true,
    notes: null,
  });
  seenHw.add(name);
}

// Reference hardware (rows 29..51)
for (let r = 29; r <= cfgDim.maxRow; r++) {
  const name = str(cellVal(cfgWs, r, 1));
  const cost = num(cellVal(cfgWs, r, 2));
  if (!name || cost <= 0 || seenHw.has(name)) continue;
  const normalizedName = name === 'taquete par abisagra' ? 'Taquete para bisagra' : name;
  if (seenHw.has(normalizedName)) continue;
  hardware.push({
    name: normalizedName,
    unitCost: cost,
    unit: str(cellVal(cfgWs, r, 3)) || 'Pieza',
    active: false,
    notes: 'Referencia proveedor (no activo)',
  });
  seenHw.add(normalizedName);
}

/* ---------- 2. Medidas Muebles (54 modules) ---------- */
interface ModuleMeta {
  order: number;
  rawCode: string;
  code: string;
  tipo: string;
  name: string;
  width: number;
  height: number;
  depth: number;
  depthDeduction: number;
}

const medWs = wb.Sheets[S.medidas];
const modulesMeta: ModuleMeta[] = [];
for (let r = 5; r <= 58; r++) {
  const rawCode = str(cellVal(medWs, r, 1));
  if (!rawCode) continue;
  const code = fixCode(rawCode);
  const tipo = str(cellVal(medWs, r, 2));
  const width = num(cellVal(medWs, r, 3));
  let height = num(cellVal(medWs, r, 4));
  const depth = num(cellVal(medWs, r, 5));
  let name = str(cellVal(medWs, r, 6));
  const depthDeduction = Math.max(0, num(cellVal(medWs, r, 11)));

  // Correction #1: BCP-7072/8072/9072 -> BCP-7079/8079/9079 height 790mm
  if (/^BCP-(70|80|90)79$/.test(code)) {
    height = 790;
    name = `Gabinete 2 Puertas 1 Cajón ${width} x 790 x ${depth} mm`;
  } else if (!name || name === '0') {
    // Reconstruir fórmula de columna F: TRIM(tipo) & " " & Ancho & " x " & Alto & (Fondo ? " x " & Fondo : "") & " mm"
    name = `${tipo} ${width} x ${height}${depth > 0 ? ` x ${depth}` : ''} mm`;
  }

  modulesMeta.push({
    order: modulesMeta.length,
    rawCode,
    code,
    tipo,
    name,
    width,
    height,
    depth,
    depthDeduction,
  });
}

if (modulesMeta.length !== 54) {
  throw new Error(`Se esperaban 54 módulos en "${S.medidas}", se encontraron ${modulesMeta.length}`);
}

/* ---------- 3. Cubiertas info ---------- */
// En Excel: Cubiertas!C = IF(LEFT(tipo,8)="Gabinete","SÍ","NO"), D = IF(aplica, width/1000, 0)
const cubInfo: Record<string, { aplica: boolean; ancho: number }> = {};
for (const m of modulesMeta) {
  const aplica = m.tipo.startsWith('Gabinete');
  cubInfo[m.code] = {
    aplica,
    ancho: aplica ? Math.round((m.width / 1000) * 1000) / 1000 : 0,
  };
}

/* ---------- 4. Equivalencia Códigos (old DB code -> new corrected code) ---------- */
const eqWs = wb.Sheets[S.equivalencia];
const eqDim = sheetRows(eqWs);
const codeEquivalence: Record<string, string> = {};
for (let r = 5; r <= eqDim.maxRow; r++) {
  const oldCode = str(cellVal(eqWs, r, 1));
  let rawNewCode = str(cellVal(eqWs, r, 2));
  if (!rawNewCode || rawNewCode === '0') {
    const f = cellFormula(eqWs, r, 2);
    const ref = f?.match(/'[^']*Medidas Muebles'!\$?A\$?(\d+)/i);
    if (ref) rawNewCode = str(cellVal(medWs, Number(ref[1]), 1));
  }
  if (!oldCode || !rawNewCode) continue;
  codeEquivalence[oldCode] = fixCode(rawNewCode);
}

/* ---------- 5. Explosión y Despiece ---------- */
interface PieceSeed {
  name: string;
  code: string | null;
  qty: number;
  length: number;
  width: number;
  lengthFormula: string | null;
  widthFormula: string | null;
  materialName: string;
  isFront: boolean;
  grain: boolean;
  bandLong1: boolean;
  bandLong2: boolean;
  bandShort1: boolean;
  bandShort2: boolean;
  order: number;
}

const despWs = wb.Sheets[S.despiece];
const despDim = sheetRows(despWs);
const parsed: Record<string, { pieces: PieceSeed[]; hardware: Map<string, number> }> = {};

for (let r = 2; r <= despDim.maxRow; r++) {
  const rawCode = str(cellVal(despWs, r, 11));
  if (!rawCode || rawCode === 'Codigo') continue;
  const code = fixCode(rawCode);
  if (!parsed[code]) parsed[code] = { pieces: [], hardware: new Map() };

  const qty = Math.round(num(cellVal(despWs, r, 1)));
  const desc = str(cellVal(despWs, r, 4));
  const matName = str(cellVal(despWs, r, 5));

  if (matName === 'HERRAJE') {
    // Drop 0-qty hardware entries
    if (qty > 0) {
      parsed[code].hardware.set(desc, (parsed[code].hardware.get(desc) || 0) + qty);
    }
    continue;
  }

  parsed[code].pieces.push({
    name: desc,
    code: str(cellVal(despWs, r, 12)) || null,
    qty: Math.max(1, qty),
    length: num(cellVal(despWs, r, 2)),
    width: num(cellVal(despWs, r, 3)),
    lengthFormula: translateExcelFormula(cellFormula(despWs, r, 2), r),
    widthFormula: translateExcelFormula(cellFormula(despWs, r, 3), r),
    materialName: matName,
    isFront: matName === 'VESTO NOUGAT',
    grain: num(cellVal(despWs, r, 6)) === 1,
    bandLong1: num(cellVal(despWs, r, 7)) === 1,
    bandLong2: num(cellVal(despWs, r, 8)) === 1,
    bandShort1: num(cellVal(despWs, r, 9)) === 1,
    bandShort2: num(cellVal(despWs, r, 10)) === 1,
    order: parsed[code].pieces.length,
  });
}

/* ---------- 6. Apply ALL audited carpentry/formula/hardware corrections ---------- */
function applyCorrections(meta: ModuleMeta, pieces: PieceSeed[], hw: Map<string, number>) {
  const { code } = meta;

  // AEC-6569, AEC-8569
  if (code === 'AEC-6569' || code === 'AEC-8569') {
    for (const p of pieces) {
      if (p.name === 'Tapa Ciega') {
        p.lengthFormula = 'Y - 2*E';
        p.widthFormula = 'D - 1';
      }
    }
  }

  // A2P-7069, A2P-8069, A2P-9069
  if (/^A2P-/.test(code)) {
    for (const p of pieces) {
      if (p.name === 'Puerta Der Alacena' || p.name === 'Puerta Izq Alacena') {
        p.lengthFormula = 'Y - 3';
        p.widthFormula = '(X - 6) / 2';
      }
    }
  }

  // ANI-3069
  if (code === 'ANI-3069') {
    meta.depthDeduction = 0;
    for (const p of pieces) {
      if (p.name === 'Lateral Derecho' || p.name === 'Lateral Izquierdo') {
        p.lengthFormula = 'Y';
        p.widthFormula = 'Z';
      } else if (p.name === 'Base Alacena' || p.name === 'Techo Alacena') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = 'Z';
      } else if (p.name === 'Entrepano Alacena') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = 'Z - 30';
      }
    }
  }

  // AMI-5035, AMI-6035
  if (/^AMI-/.test(code)) {
    meta.depthDeduction = 0;
    for (const p of pieces) {
      if (p.name === 'Lateral Derecho' || p.name === 'Lateral Izquierdo') {
        p.lengthFormula = 'Y';
        p.widthFormula = 'Z';
      } else if (p.name === 'Techo Alacena') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = 'Z';
      } else if (p.name === 'Base Alacena') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = 'Z + 60';
      }
    }
  }

  // BEC-10579
  if (code === 'BEC-10579') {
    for (const p of pieces) {
      if (p.name === 'Respaldo Gabinete') {
        p.lengthFormula = 'Y - 2*E';
        p.widthFormula = 'X - 50 - 2*E';
      } else if (p.name === 'Piso Gabinete') {
        p.lengthFormula = 'X - 50 - 2*E';
        p.widthFormula = 'Z';
      } else if (p.name === 'Manguete Techo Frontal' || p.name === 'Manguete Techo Posterior') {
        p.lengthFormula = 'X - 50 - 2*E';
        p.widthFormula = null;
        p.width = 120;
      } else if (p.name === 'Entrepano Gabinete') {
        p.lengthFormula = 'X - 50 - 2*E';
        p.widthFormula = 'Z - 90';
      } else if (p.name === 'Puerta Der Gabinete') {
        p.lengthFormula = 'Y - 3';
        p.widthFormula = 'X - 643';
      }
    }
    if (!hw.has('Bisagra Cierre Lento')) {
      hw.set('Bisagra Cierre Lento', 2);
    }
  }

  // BCP-4079/5079/6079 & BCP-7079/8079/9079
  if (/^BCP-/.test(code)) {
    const isTwoDoor = /^BCP-(70|80|90)79$/.test(code);
    for (const p of pieces) {
      if (p.name === 'Lateral Derecho' || p.name === 'Lateral Izquierdo') {
        p.lengthFormula = 'Y';
        p.widthFormula = 'Z';
      } else if (p.name === 'Piso Gabinete') {
        p.lengthFormula = 'Z';
        p.widthFormula = 'X - 2*E';
      } else if (p.name === 'Lateral Derecho Cajón' || p.name === 'Lateral Izquierdo Cajón') {
        p.lengthFormula = 'Z - 80';
        p.widthFormula = null;
        p.width = 100;
      } else if (p.name === 'Fondo Cajón' || p.name === 'Frente Cajón') {
        p.lengthFormula = 'X - 88';
        p.widthFormula = null;
        p.width = 100;
      } else if (p.name === 'Puerta Gabinete') {
        p.lengthFormula = 'Y - 183';
        p.widthFormula = isTwoDoor ? 'X / 2 - 4' : 'X - 4';
      }
    }
    if (isTwoDoor) {
      hw.set('Bisagra Cierre Lento', 4);
      hw.set('Jaladera Acero Inox', 3);
    }
  }

  // B3C-4079, B3C-5079, B3C-6079
  if (/^B3C-/.test(code)) {
    for (const p of pieces) {
      if (p.name === 'Frente Inferior Alta') {
        p.lengthFormula = 'X - 4';
        p.widthFormula = 'Y - 364';
      } else if (p.name === 'Frente Central Baja' || p.name === 'Frente Superior Baja') {
        p.lengthFormula = 'X - 4';
        p.widthFormula = null;
        p.width = 176;
      }
    }
  }

  // BNI-2079, BNT-2079
  if (code === 'BNI-2079' || code === 'BNT-2079') {
    meta.depthDeduction = 0;
    for (const p of pieces) {
      if (p.name === 'Manguete Techo Frontal' || p.name === 'Manguete Techo Posterior') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = null;
        p.width = 120;
      }
    }
  }

  // BT1P-6079
  if (code === 'BT1P-6079') {
    for (const p of pieces) {
      if (p.name === 'Puerta Gabinete') {
        p.lengthFormula = 'Y - 3';
        p.widthFormula = 'X - 3';
      }
    }
  }

  // D2P-80121
  if (code === 'D2P-80121') {
    meta.depthDeduction = 0;
    for (const p of pieces) {
      if (p.name === 'Entrepano Despensa') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = 'Z - 90';
      } else if (p.name === 'Puerta Der Despensa' || p.name === 'Puerta Izq Despensa') {
        p.lengthFormula = 'Y - 4';
        p.widthFormula = '(X - 8) / 2';
      }
    }
  }

  // HOR-60121, HOR-80121
  if (code === 'HOR-60121' || code === 'HOR-80121') {
    meta.depthDeduction = 20;
    let doorCount = 0;
    for (const p of pieces) {
      if (p.name === 'Costado Derecho' || p.name === 'Costado Izquierdo') {
        p.lengthFormula = 'Y';
        p.widthFormula = 'Z';
      } else if (p.name === 'Base Despensa' || p.name === 'Techo Despensa' || p.name === 'Entrepano') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = 'Z';
      } else if (p.name === 'Respaldo Despensa') {
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = null;
        p.width = 369;
      } else if (p.name === 'Pieza' || p.name === 'Manguete') {
        p.name = 'Manguete';
        p.lengthFormula = 'X - 2*E';
        p.widthFormula = null;
        p.width = 120;
      } else if (p.name.startsWith('Puerta Alacena')) {
        doorCount++;
        p.name = doorCount === 1 ? 'Puerta Alacena Der' : 'Puerta Alacena Izq';
        p.lengthFormula = null;
        p.length = 396;
        p.widthFormula = '(X - 6) / 2';
      }
    }
    if (code === 'HOR-60121' && !hw.has('Soporte de Entrepaño')) {
      hw.set('Soporte de Entrepaño', 4);
    }
  }
}

/* ---------- 7. Build & verify final furniture list ---------- */
const matThickness = new Map(
  materials.map((m) => [m.name, parseMaterialThicknessMm(m.thickness, DEFAULT_THICKNESS_MM)])
);

const furniture = modulesMeta.map((meta) => {
  const entry = parsed[meta.code];
  if (!entry) {
    throw new Error(`No se encontró despiece para el módulo ${meta.code}`);
  }
  const pieces = entry.pieces.map((p) => ({ ...p }));
  const hw = new Map(entry.hardware);

  applyCorrections(meta, pieces, hw);

  // Re-evaluate all formulas and validate strictly
  const validatedPieces = pieces.map((p, idx) => {
    const thicknessMm = matThickness.get(p.materialName) ?? DEFAULT_THICKNESS_MM;
    const ctx = {
      width: meta.width,
      height: meta.height,
      depth: meta.depth,
      depthDeduction: meta.depthDeduction,
      thicknessMm,
    };
    const resolved = resolvePieceDimensions(p, ctx);
    if (resolved.lengthError) {
      throw new Error(`Error fórmula largo en ${meta.code} / ${p.name}: ${resolved.lengthError}`);
    }
    if (resolved.widthError) {
      throw new Error(`Error fórmula ancho en ${meta.code} / ${p.name}: ${resolved.widthError}`);
    }
    if (resolved.length <= 0 || resolved.width <= 0) {
      throw new Error(
        `Medida inválida en ${meta.code} / ${p.name}: ${resolved.length} x ${resolved.width}`
      );
    }
    return {
      ...p,
      length: resolved.length,
      width: resolved.width,
      order: idx,
    };
  });

  const info = cubInfo[meta.code] || { aplica: false, ancho: 0 };
  const hwList = [...hw.entries()]
    .filter(([, q]) => q > 0)
    .map(([name, qty]) => ({ name, qty }));

  return {
    order: meta.order,
    code: meta.code,
    name: meta.name,
    category: categoryForCode(meta.code),
    width: meta.width,
    height: meta.height,
    depth: meta.depth,
    depthDeduction: meta.depthDeduction,
    appliesCountertop: info.aplica,
    countertopWidthM: info.ancho,
    imageUrl: imageForCode(meta.code),
    notes: null,
    pieces: validatedPieces,
    hardware: hwList,
  };
});

/* ---------- 8. Settings + demoItems ---------- */
const settings = {
  companyName: 'Cotizador de Muebles',
  saleFactor: 7.5,
  ivaRate: 0.16,
  distributorDiscount: 0.35,
  laborPerUnit: 0,
  countertopMultipleM: 1.2,
  countertopFactor: 4,
  wasteFactorStandard: 1.08,
  wasteFactorMaderado: 1.08,
  currency: 'MXN',
};

const demoItems = [
  { code: 'AEC-6569', qty: 1 },
  { code: 'A1P-6069', qty: 1 },
  { code: 'A2P-8069', qty: 1 },
  { code: 'ABA-6035', qty: 1 },
  { code: 'ABA-7035', qty: 1 },
  { code: 'ANI-3069', qty: 1 },
  { code: 'BEC-10579', qty: 1 },
  { code: 'B1P-6079', qty: 1 },
  { code: 'B3C-4079', qty: 1 },
  { code: 'BT2P-8079', qty: 1 },
];

const totalPieces = furniture.reduce((acc, f) => acc + f.pieces.length, 0);
const formulaPieces = furniture.reduce(
  (acc, f) => acc + f.pieces.filter((p) => p.lengthFormula || p.widthFormula).length,
  0
);
const missingImages = furniture.filter((f) => !f.imageUrl).map((f) => f.code);
if (missingImages.length > 0) {
  throw new Error(`Módulos sin imagen asignada: ${missingImages.join(', ')}`);
}

// Verify all hardware names referenced exist in hardware table
const hwNames = new Set(hardware.map((h) => h.name));
for (const f of furniture) {
  for (const h of f.hardware) {
    if (!hwNames.has(h.name)) {
      throw new Error(`Herraje no encontrado en configuración: "${h.name}" (módulo ${f.code})`);
    }
  }
}

const data = {
  settings,
  materials,
  hardware,
  codeEquivalence,
  furniture,
  demoItems,
};

fs.writeFileSync(OUT, JSON.stringify(data, null, 2));
console.log(`Fuente: ${SRC}`);
console.log(`Escrito: ${OUT}`);
console.log(
  `materials=${materials.length} hardware=${hardware.length} furniture=${furniture.length} pieces=${totalPieces} formulaPieces=${formulaPieces} equivalences=${Object.keys(codeEquivalence).length}`
);
