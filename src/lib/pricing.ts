/* ============================================================
 * Motor de precios — lógica compartida cliente/servidor
 * Costo de pieza = (m² × costo tablero) + (ML cinta × costo cinta)
 * Costo de mueble = Σ piezas + Σ herrajes
 * Precio = (costo + mano de obra/unidad × unidades) × factor de venta
 * ============================================================ */

import { round2 } from './num';

/** Identificador de acabado: 'BLANCO'/'MADERADO' históricos o id de un FinishProfile */
export type Finish = string;

/** Perfil de acabado: define materiales de cuerpo y frentes (los ids BLANCO/MADERADO son históricos) */
export interface FinishProfileLike {
  id: string;
  name: string;
  /** true (Blanco histórico): cada pieza usa su propio material del despiece */
  usePieceMaterials: boolean;
  bodyMaterial?: MaterialLike | null;
  frontMaterial?: MaterialLike | null;
  active?: boolean;
}

export interface MaterialLike {
  id: string;
  name: string;
  type: string; // TABLERO | CUBIERTA
  costPerM2: number | null;
  costPerMl: number | null;
  edgeBandCostMl: number | null;
  /** Costo de la hoja completa (maquila vende tableros a este costo) */
  sheetCost?: number | null;
  sheetWidth?: number | null;
  sheetLength?: number | null;
  isMaderado?: boolean;
  active?: boolean;
}

export interface PieceLike {
  id?: string;
  name: string;
  code?: string | null;
  qty: number;
  length: number; // mm
  width: number; // mm
  materialId?: string | null;
  material?: MaterialLike | null;
  /** Es pieza de frente: usa el material del frente del perfil de acabado */
  isFront?: boolean;
  grain: boolean;
  bandLong1: boolean;
  bandLong2: boolean;
  bandShort1: boolean;
  bandShort2: boolean;
  order?: number;
}

export interface HardwareItemLike {
  qty: number;
  hardware?: { id: string; name: string; unit: string; unitCost: number } | null;
  hardwareId?: string;
}

export interface FurnitureLike {
  id: string;
  code: string;
  name: string;
  category: string;
  width: number;
  height: number;
  depth: number;
  imageUrl?: string | null;
  appliesCountertop: boolean;
  countertopWidthM: number;
  pieces: PieceLike[];
  hardwareItems: HardwareItemLike[];
}

export interface SettingsLike {
  /** Días sin interacción para considerar estancado a un cliente (CRM) */
  stalledThresholdDays?: number;
  /** Merma (multiplicador ≥1) para costo/m² calculado desde hoja */
  wasteFactorStandard?: number;
  wasteFactorMaderado?: number;
  /** Tarifario de maquila */
  cutCostPerPass?: number;
  edgeBandServiceCostMl?: number;
  /** Plazos de entrega estimada (días) */
  deliveryDaysCocina?: number;
  deliveryDaysMaquila?: number;
  saleFactor: number;
  ivaRate: number;
  distributorDiscount: number;
  laborPerUnit: number;
  countertopMultipleM: number;
  countertopFactor: number;
  currency?: string;
}

/** Costo/m² efectivo de un tablero: hoja ÷ m² de hoja × merma; sin hoja usa el costo capturado */
export function effectiveCostPerM2(
  m: Pick<MaterialLike, 'costPerM2'> & {
    sheetCost?: number | null;
    sheetWidth?: number | null;
    sheetLength?: number | null;
    isMaderado?: boolean;
  },
  wasteFactorStandard = 1,
  wasteFactorMaderado = 1
): number {
  const { sheetCost, sheetWidth, sheetLength } = m;
  if (sheetCost && sheetWidth && sheetLength) {
    const m2 = (sheetWidth / 1000) * (sheetLength / 1000);
    if (m2 > 0) {
      const merma = m.isMaderado ? wasteFactorMaderado : wasteFactorStandard;
      return (sheetCost / m2) * merma;
    }
  }
  return m.costPerM2 ?? 0;
}

/** Área en m² de una pieza (total, incluyendo cantidad) */
export function pieceAreaM2(p: PieceLike): number {
  return (p.qty * p.length * p.width) / 1e6;
}

/** Metros lineales de cintilla de una pieza (incluye cantidad) */
export function pieceEdgeMl(p: PieceLike): number {
  const ml =
    (p.bandLong1 ? p.length : 0) +
    (p.bandLong2 ? p.length : 0) +
    (p.bandShort1 ? p.width : 0) +
    (p.bandShort2 ? p.width : 0);
  return (p.qty * ml) / 1000;
}

/** Material efectivo de una pieza según el perfil de acabado */
export function pieceMaterialFor(p: PieceLike, profile: FinishProfileLike | null): MaterialLike | null {
  if (!profile || profile.usePieceMaterials) return p.material ?? null;
  if (p.isFront) return profile.frontMaterial ?? null;
  return profile.bodyMaterial ?? null;
}

/** Costo de una pieza con su material efectivo */
export function pieceCost(p: PieceLike, mat: MaterialLike | null): number {
  if (!mat) return 0;
  const m2 = pieceAreaM2(p);
  const ml = pieceEdgeMl(p);
  const matCost = (mat.costPerM2 || 0) * m2;
  const bandCost = (mat.edgeBandCostMl || 0) * ml;
  return matCost + bandCost;
}

export interface FurnitureCostResult {
  boardsCost: number;
  bandCost: number;
  hardwareCost: number;
  total: number;
  totalM2: number;
  totalMl: number;
}

/** Desglose de costo de un mueble con un perfil de acabado */
export function furnitureCostBreakdown(f: FurnitureLike, profile: FinishProfileLike | null): FurnitureCostResult {
  let boards = 0;
  let band = 0;
  let totalM2 = 0;
  let totalMl = 0;
  for (const p of f.pieces) {
    const mat = pieceMaterialFor(p, profile);
    boards += pieceCost(p, mat) - (mat ? (mat.edgeBandCostMl || 0) * pieceEdgeMl(p) : 0);
    band += mat ? (mat.edgeBandCostMl || 0) * pieceEdgeMl(p) : 0;
    totalM2 += pieceAreaM2(p);
    totalMl += pieceEdgeMl(p);
  }
  let hardware = 0;
  for (const hi of f.hardwareItems) {
    hardware += hi.qty * (hi.hardware?.unitCost || 0);
  }
  return { boardsCost: boards, bandCost: band, hardwareCost: hardware, total: boards + band + hardware, totalM2, totalMl };
}

export function furnitureCost(f: FurnitureLike, profile: FinishProfileLike | null): number {
  return furnitureCostBreakdown(f, profile).total;
}

export function furniturePrice(
  f: FurnitureLike,
  profile: FinishProfileLike | null,
  settings: SettingsLike
): number {
  return furnitureCost(f, profile) * settings.saleFactor;
}

export interface QuoteItemInput {
  furniture: FurnitureLike;
  qty: number;
}

export interface QuoteTotalsInput {
  items: QuoteItemInput[];
  profile: FinishProfileLike | null;
  countertop?: MaterialLike | null;
  countertopMlOverride?: number | null;
  factor: number;
  laborPerUnit: number;
  ivaRate: number;
  distributorDiscount: number;
  countertopFactor: number;
  countertopMultipleM: number;
}

export interface QuoteTotals {
  totalUnits: number;
  furnitureCost: number;
  laborTotal: number;
  furnitureSale: number;
  countertopMl: number;
  countertopMlBillable: number;
  countertopCost: number;
  countertopSale: number;
  subtotalSale: number;
  ivaAmount: number;
  totalWithIva: number;
  distributorFurniture: number;
  distributorCountertop: number;
  distributorIva: number;
  distributorTotal: number;
  perItem: { furniture: FurnitureLike; qty: number; unitCost: number; unitPrice: number; total: number }[];
}

/** Redondeo hacia arriba a múltiplos (para cubiertas) */
export function roundUpTo(value: number, multiple: number): number {
  if (multiple <= 0) return value;
  return Math.ceil(value / multiple - 1e-9) * multiple;
}

/** Cálculo completo de una cotización */
export function computeQuoteTotals(input: QuoteTotalsInput): QuoteTotals {
  const {
    items, profile, countertop, countertopMlOverride, factor, laborPerUnit,
    ivaRate, distributorDiscount, countertopFactor, countertopMultipleM,
  } = input;

  // Importes a centavos en cada paso: el precio unitario se redondea, cada partida es
  // unitario × cantidad y los totales son la suma de lo que el cliente ve en el documento.
  // Así las partidas del PDF suman exactamente el subtotal, y el IVA se calcula sobre ese subtotal.
  let furnitureCostRaw = 0;
  let furnitureSale = 0;
  let totalUnits = 0;
  let countertopMlReal = 0;
  const perItem = items.map((it) => {
    const rawCost = furnitureCost(it.furniture, profile);
    const unitCost = round2(rawCost);
    const unitPrice = round2((rawCost + laborPerUnit) * factor);
    const total = round2(unitPrice * it.qty);
    furnitureCostRaw += rawCost * it.qty;
    furnitureSale += total;
    totalUnits += it.qty;
    if (it.furniture.appliesCountertop) {
      countertopMlReal += it.furniture.countertopWidthM * it.qty;
    }
    return { furniture: it.furniture, qty: it.qty, unitCost, unitPrice, total };
  });

  const furnitureCostTotal = round2(furnitureCostRaw);
  const laborTotal = round2(laborPerUnit * totalUnits);
  furnitureSale = round2(furnitureSale);

  const isCubierta = countertop && countertop.type === 'CUBIERTA' && (countertop.costPerMl || 0) > 0;
  const countertopMl = countertopMlOverride != null && countertopMlOverride > 0 ? countertopMlOverride : countertopMlReal;
  const countertopMlBillable = isCubierta ? roundUpTo(countertopMl, countertopMultipleM) : 0;
  const countertopCostRaw = isCubierta ? countertopMlBillable * (countertop.costPerMl || 0) : 0;
  const countertopCost = round2(countertopCostRaw);
  const countertopSale = round2(countertopCostRaw * countertopFactor);

  const subtotalSale = round2(furnitureSale + countertopSale);
  const ivaAmount = round2(subtotalSale * ivaRate);
  const totalWithIva = round2(subtotalSale + ivaAmount);

  const distributorFurniture = round2(furnitureSale * (1 - distributorDiscount));
  const distributorCountertop = round2(countertopSale * (1 - distributorDiscount));
  const distributorSubtotal = round2(distributorFurniture + distributorCountertop);
  const distributorIva = round2(distributorSubtotal * ivaRate);
  const distributorTotal = round2(distributorSubtotal + distributorIva);

  return {
    totalUnits,
    furnitureCost: furnitureCostTotal,
    laborTotal,
    furnitureSale,
    countertopMl,
    countertopMlBillable,
    countertopCost,
    countertopSale,
    subtotalSale,
    ivaAmount,
    totalWithIva,
    distributorFurniture,
    distributorCountertop,
    distributorIva,
    distributorTotal,
    perItem,
  };
}
