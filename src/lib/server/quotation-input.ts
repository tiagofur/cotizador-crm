/* Validación de la entrada de cotizaciones de la app interna (POST y PUT /api/quotations).
   El portal de distribuidores tiene la suya (parseProjectInput); aquí se cubre lo que captura
   la tienda: cantidades, muebles, acabado, cubierta, factor/mano de obra y el despiece de maquila.
   Devuelve el primer problema en español para mostrarlo tal cual, o null si todo es válido. */
import { db } from '@/lib/db';
import type { QuotationCreateInput } from '@/lib/server/queries';

const MAX_ITEMS = 200;
const MAX_ITEM_QTY = 999;
const MAX_PIECES = 2000;
const MAX_PIECE_QTY = 9999;

/** Documento existente al editar: lo que ya trae se sigue aceptando aunque se haya retirado del catálogo */
export interface ExistingQuotationRefs {
  kind: string;
  finish: string;
  furnitureIds: string[];
  materialIds: string[];
  countertopMaterialId: string | null;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v);

/** Valor opcional: undefined/null pasan; si viene, debe ser número dentro del rango */
function optionalNumberProblem(v: unknown, min: number, max: number, label: string): string | null {
  if (v === undefined || v === null) return null;
  if (!isNum(v) || v < min || v > max) return `${label} debe ir de ${min} a ${max.toLocaleString('es-MX')}`;
  return null;
}

export async function quotationInputProblem(
  input: QuotationCreateInput,
  existing: ExistingQuotationRefs | null = null
): Promise<string | null> {
  if (typeof input !== 'object' || input === null) return 'Datos de cotización inválidos';
  if (typeof input.clientName !== 'string' || !input.clientName.trim()) return 'El nombre del cliente es obligatorio';
  if (input.clientName.trim().length > 200) return 'El nombre del cliente es demasiado largo';

  if (input.pricing !== undefined && input.pricing !== 'keep' && input.pricing !== 'current') {
    return 'Modo de precios inválido';
  }

  const kind = existing?.kind ?? input.kind ?? 'MUEBLE';
  if (kind !== 'MUEBLE' && kind !== 'MAQUILA') return 'Tipo de documento inválido';
  if (existing && input.kind && input.kind !== existing.kind) return 'No se puede cambiar el tipo de un documento';

  return kind === 'MAQUILA' ? maquilaProblem(input, existing) : muebleProblem(input, existing);
}

async function muebleProblem(input: QuotationCreateInput, existing: ExistingQuotationRefs | null): Promise<string | null> {
  const items = input.items;
  if (!Array.isArray(items) || items.length === 0) return 'Agrega al menos un mueble a la cotización';
  if (items.length > MAX_ITEMS) return `Una cotización admite hasta ${MAX_ITEMS} partidas`;
  for (const it of items) {
    if (!it || typeof it.furnitureId !== 'string') return 'Hay una partida sin mueble';
    if (!isInt(it.qty) || it.qty < 1 || it.qty > MAX_ITEM_QTY) {
      return `La cantidad de cada mueble debe ser un número entero de 1 a ${MAX_ITEM_QTY}`;
    }
  }

  const ids = [...new Set(items.map((i) => i.furnitureId))];
  const found = await db.furniture.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, active: true } });
  const byId = new Map(found.map((f) => [f.id, f]));
  const kept = new Set(existing?.furnitureIds ?? []);
  for (const id of ids) {
    const f = byId.get(id);
    if (!f) return 'Hay un mueble que ya no existe en el catálogo';
    // Un mueble retirado se conserva en los documentos que ya lo tenían, pero no se agrega a otros
    if (!f.active && !kept.has(id)) return `El mueble ${f.code} está retirado del catálogo`;
  }

  if (typeof input.finish !== 'string' || !input.finish) return 'Elige un acabado';
  if (!(existing && existing.finish === input.finish)) {
    const profile = await db.finishProfile.findUnique({ where: { id: input.finish }, select: { active: true } });
    const historic = input.finish === 'BLANCO' || input.finish === 'MADERADO';
    if (profile ? !profile.active : !historic) return 'El acabado elegido no existe o ya no está vigente';
  }

  if (input.countertopMaterialId) {
    const ct = await db.material.findUnique({
      where: { id: input.countertopMaterialId },
      select: { type: true, active: true },
    });
    if (!ct || ct.type !== 'CUBIERTA') return 'La cubierta elegida no existe';
    if (!ct.active && existing?.countertopMaterialId !== input.countertopMaterialId) {
      return 'La cubierta elegida ya no está disponible';
    }
  }

  if (input.countertopMlOverride !== undefined && input.countertopMlOverride !== null) {
    const v = input.countertopMlOverride;
    if (!isNum(v) || v < 0 || v > 1000) return 'Los metros de cubierta deben ir de 0 a 1,000';
  }
  // Mismos rangos que acepta Configuración para sus valores base
  return (
    optionalNumberProblem(input.factor, 0.01, 100, 'El factor de venta') ??
    optionalNumberProblem(input.laborPerUnit, 0, 1_000_000, 'La mano de obra por unidad') ??
    optionalNumberProblem(input.distributorDiscount, 0, 1, 'El descuento de distribuidor (en decimal)')
  );
}

async function maquilaProblem(input: QuotationCreateInput, existing: ExistingQuotationRefs | null): Promise<string | null> {
  const pieces = input.maquilaPieces ?? [];
  const lines = input.maquilaLines ?? [];
  if (!Array.isArray(pieces) || !Array.isArray(lines)) return 'Datos de maquila inválidos';
  if (!pieces.length && !lines.length) return 'Agrega piezas del despiece o al menos un material a la maquila';
  if (pieces.length > MAX_PIECES) return `Un despiece admite hasta ${MAX_PIECES} filas`;

  const materialIds = [
    ...new Set([...pieces.map((p) => p?.materialId), ...lines.map((l) => l?.materialId)].filter((x): x is string => typeof x === 'string' && !!x)),
  ];
  const materials = await db.material.findMany({ where: { id: { in: materialIds } } });
  const matById = new Map(materials.map((m) => [m.id, m]));
  const kept = new Set(existing?.materialIds ?? []);

  /** Material utilizable para maquila: tablero vigente o ya presente en el documento */
  const materialProblem = (id: string | null | undefined, where: string): string | null => {
    if (!id) return `${where}: elige el material`;
    const m = matById.get(id);
    if (!m) return `${where}: el material ya no existe`;
    if (m.type !== 'TABLERO') return `${where}: «${m.name}» no es un tablero`;
    if (!m.active && !kept.has(id)) return `${where}: «${m.name}» ya no está disponible`;
    return null;
  };
  /** La maquila vende hojas completas: sin precio de hoja se cobrarían en $0 */
  const sheetPriceProblem = (id: string, where: string): string | null => {
    const m = matById.get(id)!;
    return m.sheetCost && m.sheetCost > 0 ? null : `${where}: «${m.name}» no tiene precio de hoja capturado`;
  };

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const label = `Pieza ${i + 1}${p?.name?.trim() ? ` («${p.name.trim()}»)` : ''}`;
    if (!p || typeof p !== 'object') return `${label}: datos inválidos`;
    if (!isInt(p.qty) || p.qty < 1 || p.qty > MAX_PIECE_QTY) return `${label}: la cantidad debe ser un entero de 1 a ${MAX_PIECE_QTY}`;
    if (!isNum(p.length) || p.length <= 0 || !isNum(p.width) || p.width <= 0) return `${label}: captura largo y ancho en mm`;
    const problem = materialProblem(p.materialId, label) ?? sheetPriceProblem(p.materialId!, label);
    if (problem) return problem;
    const m = matById.get(p.materialId!)!;
    if (!m.sheetWidth || !m.sheetLength) return `${label}: «${m.name}» no tiene medidas de hoja capturadas`;
    // Debe caber en la hoja: con veta el largo va sobre el lado largo; sin veta puede girar
    const sheetL = Math.max(m.sheetLength!, m.sheetWidth!);
    const sheetW = Math.min(m.sheetLength!, m.sheetWidth!);
    const fits = p.grain
      ? p.length <= sheetL && p.width <= sheetW
      : Math.max(p.length, p.width) <= sheetL && Math.min(p.length, p.width) <= sheetW;
    if (!fits) {
      return `${label}: ${p.length} × ${p.width} mm no cabe en la hoja de «${m.name}» (${sheetL} × ${sheetW} mm)${p.grain ? ' con la veta a lo largo' : ''}`;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const label = `Material ${i + 1}`;
    if (!l || typeof l !== 'object') return `${label}: datos inválidos`;
    const problem = materialProblem(l.materialId, label);
    if (problem) return problem;
    if (isNum(l.sheetsQty) && l.sheetsQty > 0) {
      const price = sheetPriceProblem(l.materialId, label);
      if (price) return price;
    }
    if (!isInt(l.sheetsQty) || l.sheetsQty < 0 || l.sheetsQty > MAX_PIECE_QTY) return `${label}: las hojas deben ser un entero de 0 a ${MAX_PIECE_QTY}`;
    if (!isNum(l.edgeBandMl) || l.edgeBandMl < 0 || l.edgeBandMl > 100_000) return `${label}: los metros de cintilla deben ir de 0 a 100,000`;
  }

  if (input.cutQty !== undefined && input.cutQty !== null && (!isInt(input.cutQty) || input.cutQty < 0 || input.cutQty > 100_000)) {
    return 'Las pasadas de sierra deben ser un entero de 0 a 100,000';
  }
  return (
    optionalNumberProblem(input.cutCostPerPass, 0, 10_000, 'La tarifa de corte por pasada') ??
    optionalNumberProblem(input.edgeBandServiceCostMl, 0, 10_000, 'La tarifa de encintado por metro')
  );
}

/** Referencias del documento que se edita, para aceptar lo que ya trae aunque se haya retirado */
export async function existingRefs(id: string): Promise<ExistingQuotationRefs | null> {
  const q = await db.quotation.findUnique({
    where: { id },
    select: {
      kind: true,
      finish: true,
      countertopMaterialId: true,
      items: { select: { furnitureId: true } },
      maquilaLines: { select: { materialId: true } },
      maquilaPieces: { select: { materialId: true } },
    },
  });
  if (!q) return null;
  return {
    kind: q.kind,
    finish: q.finish,
    countertopMaterialId: q.countertopMaterialId,
    furnitureIds: q.items.map((i) => i.furnitureId).filter((x): x is string => !!x),
    materialIds: [...q.maquilaLines.map((l) => l.materialId), ...q.maquilaPieces.map((p) => p.materialId)].filter(
      (x): x is string => !!x
    ),
  };
}
