/* Helpers de servidor: consultas y cálculo de cotizaciones */
import { db } from '@/lib/db';
import { computeQuoteTotals, effectiveCostPerM2, frozenQuotePrices, type FrozenQuotePrices, type FurnitureLike, type MaterialLike, type Finish, type FinishProfileLike } from '@/lib/pricing';
import { computeMaquilaTotals, frozenMaterialCosts, planFromPieces, withFrozenCosts, type FrozenMaterialCosts, type MaquilaLineLike, type MaquilaPieceLike } from '@/lib/maquila-pricing';
import { buildItemSnapshot, type ItemSnapshot } from '@/lib/server/quotation-snapshot';
import type { Prisma } from '@prisma/client';
import { nextSequentialFolio, type FolioSource } from '@/lib/server/folios';
import type { CutPlanConfigInput } from '@/lib/types';
import { normalizeDiscountPercent, resolveDiscountApprovalOnSave } from '@/lib/discount-rules';
import { round2 } from '@/lib/num';

export const furnitureInclude = {
  pieces: { orderBy: { order: 'asc' as const }, include: { material: true } },
  hardwareItems: { include: { hardware: true } },
};

export const maquilaLineInclude = { material: true };

export const quotationInclude = {
  // La copia del despiece es pesada y solo la usa producción: no viaja en las listas
  items: { orderBy: { id: 'asc' as const }, omit: { snapshotJson: true } },
  maquilaLines: { orderBy: [{ order: 'asc' as const }, { id: 'asc' as const }], include: maquilaLineInclude },
  maquilaPieces: { orderBy: [{ order: 'asc' as const }, { id: 'asc' as const }], include: { material: true } },
  countertopMaterial: true,
  client: { select: { id: true, name: true, company: true, phone: true, email: true, stage: true } },
};

export async function getSettings() {
  let s = await db.settings.findUnique({ where: { id: 'default' } });
  if (!s) {
    s = await db.settings.create({ data: { id: 'default' } });
  }
  return s;
}

export async function getMaderadoMaterial(): Promise<MaterialLike | null> {
  const s = await getSettings();
  if (!s.maderadoMaterialId) return null;
  const m = await db.material.findUnique({ where: { id: s.maderadoMaterialId } });
  return m;
}

/** Perfil de acabado con materiales incluidos; fallback a Blanco/Maderado históricos */
export async function getFinishProfile(id: string | null | undefined): Promise<FinishProfileLike | null> {
  const pid = id ?? 'BLANCO';
  const p = await db.finishProfile.findUnique({
    where: { id: pid },
    include: { bodyMaterial: true, frontMaterial: true },
  });
  if (p) {
    return {
      id: p.id,
      name: p.name,
      usePieceMaterials: p.usePieceMaterials,
      bodyMaterial: p.bodyMaterial,
      frontMaterial: p.frontMaterial,
      active: p.active,
    };
  }
  if (pid === 'BLANCO') return { id: 'BLANCO', name: 'Blanco', usePieceMaterials: true };
  if (pid === 'MADERADO') {
    const mad = await getMaderadoMaterial();
    return { id: 'MADERADO', name: 'Maderado', usePieceMaterials: false, bodyMaterial: mad, frontMaterial: mad };
  }
  return null;
}

export function toFurnitureLike(
  f: Prisma.FurnitureGetPayload<{ include: typeof furnitureInclude }>
): FurnitureLike {
  return {
    id: f.id,
    code: f.code,
    name: f.name,
    category: f.category,
    width: f.width,
    height: f.height,
    depth: f.depth,
    appliesCountertop: f.appliesCountertop,
    countertopWidthM: f.countertopWidthM,
    pieces: f.pieces,
    hardwareItems: f.hardwareItems,
  };
}

export interface MaquilaPieceCreateInput {
  name: string;
  qty: number;
  length: number;
  width: number;
  materialId: string | null;
  grain?: boolean;
  bandL1?: boolean;
  bandL2?: boolean;
  bandA1?: boolean;
  bandA2?: boolean;
  notes?: string | null;
}

export interface MaquilaLineCreateInput {
  materialId: string;
  sheetsQty: number;
  edgeBandMl: number;
  notes?: string | null;
}

export interface QuotationCreateInput {
  clientId?: string | null;
  clientName: string;
  title?: string | null;
  clientPhone?: string | null;
  clientEmail?: string | null;
  notes?: string | null;
  kind?: 'MUEBLE' | 'MAQUILA';
  finish: Finish;
  countertopMaterialId?: string | null;
  countertopMlOverride?: number | null;
  applyDistributor: boolean;
  /** Descuento distribuidor efectivo (0-1); default: el de Configuración */
  distributorDiscount?: number;
  /** Descuento comercial general (0..0.9); distinto al precio distribuidor */
  discountPercent?: number;
  factor?: number;
  laborPerUnit?: number;
  items: { furnitureId: string; qty: number }[];
  /** Maquila: líneas de material, pasadas de corte y overrides de tarifario */
  maquilaLines?: MaquilaLineCreateInput[];
  /** Maquila por despiece: piezas del cliente; el servidor estima hojas/cortes y deriva las líneas */
  maquilaPieces?: MaquilaPieceCreateInput[];
  /** true cuando cutQty capturado es el real (tienda); omítelo para estimar desde el despiece */
  cutsAreReal?: boolean;
  /** false cuando la tienda ya fijó las hojas reales tras optimizar (solo modo despiece) */
  sheetsEstimated?: boolean;
  /** Configuración usada al optimizar en Maquila para persistir el CutPlan como APLICADO */
  cutPlanConfig?: CutPlanConfigInput | null;
  cutQty?: number;
  cutCostPerPass?: number;
  edgeBandServiceCostMl?: number;
  /** Portal: crea el documento como SOLICITUD (pre-cotización) en vez de BORRADOR */
  source?: 'TIENDA' | 'PORTAL' | 'DISTRIBUIDOR';
  /** Portal: los cortes vienen estimados (Σ hojas × avgCutsPerSheet), no capturados */
  cutsEstimated?: boolean;
  /** Fecha estimada de entrega ('yyyy-MM-dd' o ISO); al crear se aplica el plazo por tipo si se omite */
  estimatedDeliveryAt?: string | null;
  /** true = venta directa de muebles con instalación a cargo de la fábrica */
  includesInstallation?: boolean;
  revisionNote?: string | null;
  /** Al editar: 'keep' conserva los precios guardados de lo que ya estaba (las partidas nuevas
   *  toman el catálogo de hoy); 'current' recotiza todo con el catálogo de hoy. Default 'current'. */
  pricing?: 'keep' | 'current';
}

/** Fuentes de folios usados: arrancan el contador del año y sirven de red de seguridad. */
const quotationFolioSource: FolioSource = {
  usedInYear: async (head) => (await db.quotation.findMany({ where: { folio: { startsWith: head } }, select: { folio: true } })).map((r) => r.folio),
  taken: async (folio) => !!(await db.quotation.findUnique({ where: { folio }, select: { id: true } })),
};
const orderCodeSource: FolioSource = {
  usedInYear: async (head) => (await db.quotation.findMany({ where: { orderCode: { startsWith: head } }, select: { orderCode: true } })).map((r) => r.orderCode),
  taken: async (orderCode) => !!(await db.quotation.findUnique({ where: { orderCode }, select: { id: true } })),
};

/** Folio consecutivo atómico COT-AAAA-NNNN (año de México; no se reutiliza al borrar). */
export async function nextFolio(): Promise<string> {
  return nextSequentialFolio('COT', quotationFolioSource);
}

/** Folio consecutivo de maquila: MAQ-AAAA-NNNN (secuencia independiente) */
export async function nextMaquilaFolio(): Promise<string> {
  return nextSequentialFolio('MAQ', quotationFolioSource);
}

/** Material con costo/m² efectivo (hoja ÷ m² × merma) para cálculo server-side */
function withEffectiveCost<M extends { type?: string; costPerM2: number | null; sheetCost?: number | null; sheetWidth?: number | null; sheetLength?: number | null; isMaderado?: boolean }>(
  m: M,
  wasteStandard: number,
  wasteMaderado: number
): M {
  if ((m.type ?? 'TABLERO') !== 'TABLERO') return m;
  return { ...m, costPerM2: effectiveCostPerM2(m, wasteStandard, wasteMaderado) };
}

/** Código consecutivo de pedido: PED-YYYY-NNNN */

/** Actualiza una cotización. Pedidos (orderCode) crean una revisión del estado anterior. */
export async function updateQuotationFromInput(
  id: string,
  input: QuotationCreateInput & { revisionNote?: string | null },
  actor?: { name: string; role: string } | null
) {
  const existing = await db.quotation.findUnique({ where: { id }, include: { items: { orderBy: { id: 'asc' } }, maquilaLines: { include: maquilaLineInclude } } });
  if (!existing) throw new Error('Cotización no encontrada');

  const kind = (existing.kind as 'MUEBLE' | 'MAQUILA') ?? 'MUEBLE';
  const esPedido = !!existing.orderCode;
  // Proyecto de distribuidor: la fábrica lo ajusta mientras está Por aprobar y el distribuidor lo
  // corrige cuando la fábrica lo rechaza; nunca vuelve a borrador una vez enviada la venta
  const editables = esPedido
    ? ['PRODUCCION', 'TERMINADO']
    : existing.source === 'DISTRIBUIDOR'
      ? ['BORRADOR', 'ENVIADA', 'POR_APROBAR', 'RECHAZADA']
      : ['SOLICITUD', 'BORRADOR', 'ENVIADA', 'ACEPTADA'];
  if (!editables.includes(existing.status)) {
    throw new Error(
      esPedido
        ? 'Un pedido cancelado o entregado no se puede editar'
        : `Una cotización ${existing.status === 'RECHAZADA' ? 'rechazada' : 'cancelada'} no se puede editar`
    );
  }

  const esMaquila = kind === 'MAQUILA';
  const keep = input.pricing === 'keep';
  const settingsForDiscount = await getSettings();
  const effectiveDiscountPct = input.applyDistributor
    ? 0
    : input.discountPercent !== undefined
      ? normalizeDiscountPercent(input.discountPercent)
      : normalizeDiscountPercent(existing.discountPercent);
  const approval = resolveDiscountApprovalOnSave({
    role: actor?.role,
    source: existing.source,
    discountPercent: effectiveDiscountPct,
    maxTiendaDiscountPercent: settingsForDiscount.maxTiendaDiscountPercent ?? 0.1,
    actorName: actor?.name,
    isOrder: esPedido,
    prev: {
      discountPercent: existing.discountPercent,
      discountApproval: existing.discountApproval,
      discountApprovalRequestedBy: existing.discountApprovalRequestedBy,
      discountApprovalBy: existing.discountApprovalBy,
      discountApprovalAt: existing.discountApprovalAt,
      discountApprovalNote: existing.discountApprovalNote,
    },
  });

  const ops: Prisma.PrismaPromise<unknown>[] = [];

  // Pedido: snapshot del estado actual como revisión antes de sobrescribir
  if (esPedido) {
    ops.push(
      db.quotationRevision.create({
        data: {
          quotationId: id,
          rev: existing.rev,
          status: existing.status,
          itemsJson: JSON.stringify(
            esMaquila
              ? existing.maquilaLines.map((ln) => ({
                  material: ln.material.name,
                  sheetsQty: ln.sheetsQty,
                  edgeBandMl: ln.edgeBandMl,
                  unitSheetCost: ln.unitSheetCost,
                  unitBandCostMl: ln.unitBandCostMl,
                  notes: ln.notes,
                }))
              : existing.items.map((it) => ({
                  code: it.code,
                  name: it.name,
                  qty: it.qty,
                  width: it.width,
                  height: it.height,
                  depth: it.depth,
                  unitCost: it.unitCost,
                  unitPrice: it.unitPrice,
                }))
          ),
          furnitureSale: existing.furnitureSale,
          totalWithIva: existing.totalWithIva,
          distributorTotal: existing.distributorTotal,
          ...(esMaquila ? { materialsTotal: existing.materialsTotal, servicesTotal: existing.servicesTotal } : {}),
          note: input.revisionNote?.trim() || (esMaquila ? 'Edición del pedido de maquila' : 'Edición del pedido'),
        },
      })
    );
  }

  if (esMaquila) {
    const { cutRate, bandRate, totals, matMap, derivedLines, byPieces, cutsEstimated, sheetsEstimated } =
      await computeMaquilaQuotation(input, keep ? frozenMaterialCosts(existing.maquilaLines) : null);
    ops.push(
      db.quotation.update({
        where: { id },
        data: {
          clientId: input.clientId ?? null,
          clientName: input.clientName,
          clientPhone: input.clientPhone ?? null,
          clientEmail: input.clientEmail ?? null,
          title: input.title?.trim() || null,
          notes: input.notes ?? null,
          cutQty: totals.cutQty,
          // La tienda captura pasadas reales; el despiece/portal deja estimados
          cutsEstimated,
          sheetsEstimated,
          cutUnitCost: cutRate,
          edgeBandMl: totals.edgeBandMlTotal,
          edgeBandUnitCost: bandRate,
          materialsTotal: totals.materialsTotal,
          servicesTotal: totals.servicesTotal,
          discountPercent: effectiveDiscountPct,
          discountApproval: approval.discountApproval,
          discountApprovalRequestedBy: approval.discountApprovalRequestedBy,
          discountApprovalBy: approval.discountApprovalBy,
          discountApprovalAt: approval.discountApprovalAt,
          discountApprovalNote: approval.discountApprovalNote,
          ...(approval.forceDraft ? { status: 'BORRADOR' } : {}),
          ivaAmount: effectiveDiscountPct > 0
            ? round2((totals.materialsTotal + totals.servicesTotal) * (1 - effectiveDiscountPct) * settingsForDiscount.ivaRate)
            : totals.ivaAmount,
          totalWithIva: effectiveDiscountPct > 0
            ? round2((totals.materialsTotal + totals.servicesTotal) * (1 - effectiveDiscountPct) * (1 + settingsForDiscount.ivaRate))
            : totals.totalWithIva,
          ...(input.estimatedDeliveryAt !== undefined
            ? { estimatedDeliveryAt: parseDeliveryDate(input.estimatedDeliveryAt) }
            : {}),
          ...(input.includesInstallation !== undefined && existing.source !== 'DISTRIBUIDOR'
            ? input.includesInstallation
              ? { includesInstallation: true }
              : {
                  includesInstallation: false,
                  installationScheduledAt: null,
                  installationCompletedAt: null,
                  installerName: null,
                  installationNotes: null,
                }
            : {}),
          ...(esPedido ? { rev: existing.rev + 1 } : {}),
          maquilaLines: {
            deleteMany: {},
            create: derivedLines.map((ln, i) => ({
              materialId: ln.materialId,
              sheetsQty: Math.max(0, Math.round(ln.sheetsQty || 0)),
              edgeBandMl: Math.max(0, ln.edgeBandMl || 0),
              unitSheetCost: matMap.get(ln.materialId)?.sheetCost ?? 0,
              unitBandCostMl: matMap.get(ln.materialId)?.edgeBandCostMl ?? 0,
              notes: ln.notes?.trim() || null,
              order: i,
            })),
          },
          // El despiece solo se reemplaza cuando el input trae piezas;
          // editar en modo tableros (hojas reales tras optimizar) lo conserva como registro
          ...(byPieces
            ? {
                maquilaPieces: {
                  deleteMany: {},
                  create: input.maquilaPieces!.map((p, i) => ({
                    name: p.name.trim() || `Pieza ${i + 1}`,
                    qty: Math.max(1, Math.round(p.qty || 1)),
                    length: Math.max(0, p.length || 0),
                    width: Math.max(0, p.width || 0),
                    materialId: p.materialId,
                    grain: !!p.grain,
                    bandL1: !!p.bandL1,
                    bandL2: !!p.bandL2,
                    bandA1: !!p.bandA1,
                    bandA2: !!p.bandA2,
                    notes: p.notes?.trim() || null,
                    order: i,
                  })),
                },
              }
            : {}),
        },
        include: quotationInclude,
      })
    );
  } else {
    const frozen = keep ? frozenQuotePrices(existing, input.finish) : null;
    const { factor, labor, distributorDiscount, totals, snapshots } = await computeQuotation(input, frozen);
    // Partida que conserva su precio: conserva también su copia de despiece (si la tenía)
    const savedSnapshot = new Map(existing.items.filter((it) => it.furnitureId).map((it) => [it.furnitureId as string, it.snapshotJson]));
    const snapshotJsonFor = (furnitureId: string) => {
      const saved = frozen?.byFurniture.has(furnitureId) ? savedSnapshot.get(furnitureId) : null;
      return saved ?? JSON.stringify(snapshots.get(furnitureId));
    };
    ops.push(
      db.quotation.update({
        where: { id },
        data: {
          clientId: input.clientId ?? null,
          clientName: input.clientName,
          clientPhone: input.clientPhone ?? null,
          clientEmail: input.clientEmail ?? null,
          title: input.title?.trim() || null,
          notes: input.notes ?? null,
          finish: input.finish,
          countertopMaterialId: input.countertopMaterialId ?? null,
          countertopMlOverride: input.countertopMlOverride ?? null,
          applyDistributor: input.applyDistributor,
          factorSnapshot: factor,
          laborSnapshot: labor,
          distributorSnapshot: distributorDiscount,
          discountPercent: effectiveDiscountPct,
          discountApproval: approval.discountApproval,
          discountApprovalRequestedBy: approval.discountApprovalRequestedBy,
          discountApprovalBy: approval.discountApprovalBy,
          discountApprovalAt: approval.discountApprovalAt,
          discountApprovalNote: approval.discountApprovalNote,
          ...(approval.forceDraft ? { status: 'BORRADOR' } : {}),
          furnitureCost: totals.furnitureCost,
          furnitureSale: totals.furnitureSale,
          countertopMl: totals.countertopMlBillable,
          countertopCost: totals.countertopCost,
          countertopSale: totals.countertopSale,
          ivaAmount: totals.ivaAmount,
          totalWithIva: totals.totalWithIva,
          distributorFurniture: totals.distributorFurniture,
          distributorCountertop: totals.distributorCountertop,
          distributorIva: totals.distributorIva,
          distributorTotal: totals.distributorTotal,
          ...(input.estimatedDeliveryAt !== undefined
            ? { estimatedDeliveryAt: parseDeliveryDate(input.estimatedDeliveryAt) }
            : {}),
          ...(input.includesInstallation !== undefined && existing.source !== 'DISTRIBUIDOR'
            ? input.includesInstallation
              ? { includesInstallation: true }
              : {
                  includesInstallation: false,
                  installationScheduledAt: null,
                  installationCompletedAt: null,
                  installerName: null,
                  installationNotes: null,
                }
            : {}),
          ...(esPedido ? { rev: existing.rev + 1 } : {}),
          items: {
            deleteMany: {},
            create: totals.perItem.map((it) => ({
              furnitureId: it.furniture.id,
              qty: it.qty,
              code: it.furniture.code,
              name: it.furniture.name,
              width: it.furniture.width,
              height: it.furniture.height,
              depth: it.furniture.depth,
              unitCost: it.unitCost,
              unitPrice: it.unitPrice,
              snapshotJson: snapshotJsonFor(it.furniture.id),
            })),
          },
        },
        include: quotationInclude,
      })
    );
  }

  const results = await db.$transaction(ops);
  return results[results.length - 1];
}

export async function nextOrderCode(): Promise<string> {
  return nextSequentialFolio('PED', orderCodeSource);
}

/** true si el error es la violación de una restricción unique de Prisma */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'P2002';
}

/** Dos usuarios pueden competir por el mismo folio: reintenta con el siguiente número.
 *  Solo reintenta violaciones de unique, y el reintento es seguro porque el documento se crea
 *  en una sola escritura (la bitácora del CRM se registra hasta después). */
async function withUniqueRetry<T>(create: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await create();
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      lastError = e;
    }
  }
  throw lastError;
}

/** Cálculo compartido entre crear y actualizar cotizaciones.
 *  Exportado para el portal de distribuidores: mismo motor, nunca precios calculados fuera de él. */
export async function computeQuotation(input: QuotationCreateInput, frozen: FrozenQuotePrices | null = null) {
  const settings = await getSettings();
  const factor = input.factor ?? settings.saleFactor;
  const labor = input.laborPerUnit ?? settings.laborPerUnit;
  const profileRaw = await getFinishProfile(input.finish);
  const wS = settings.wasteFactorStandard ?? 1;
  const wM = settings.wasteFactorMaderado ?? 1;
  const profile = profileRaw && !profileRaw.usePieceMaterials
    ? {
        ...profileRaw,
        bodyMaterial: profileRaw.bodyMaterial ? withEffectiveCost(profileRaw.bodyMaterial, wS, wM) : null,
        frontMaterial: profileRaw.frontMaterial ? withEffectiveCost(profileRaw.frontMaterial, wS, wM) : null,
      }
    : profileRaw;

  const furnitures = await db.furniture.findMany({
    where: { id: { in: input.items.map((i) => i.furnitureId) } },
    include: furnitureInclude,
  });
  const furnitureMap = new Map(
    furnitures.map((f) => [
      f.id,
      toFurnitureLike({
        ...f,
        pieces: f.pieces.map((p) => ({
          ...p,
          material: p.material ? withEffectiveCost(p.material, wS, wM) : p.material,
        })),
      }),
    ])
  );

  // Un mueble que no existe nunca se descarta en silencio: dejaría una cotización incompleta o en $0
  const itemsForCalc = input.items.map((i) => {
    const furniture = furnitureMap.get(i.furnitureId);
    if (!furniture) throw new Error('Hay un mueble que ya no existe en el catálogo');
    return { furniture, qty: i.qty, frozen: frozen?.byFurniture.get(i.furnitureId) ?? null };
  });
  // Copia del despiece con el acabado del documento, para producción
  const snapshots = new Map<string, ItemSnapshot>(
    furnitures.map((f) => [f.id, buildItemSnapshot(f, input.finish, profileRaw)])
  );

  let countertop: MaterialLike | null = null;
  if (input.countertopMaterialId) {
    countertop = await db.material.findUnique({ where: { id: input.countertopMaterialId } });
  }

  const distributorDiscount = input.distributorDiscount ?? settings.distributorDiscount;
  const discountPercent = input.applyDistributor ? 0 : normalizeDiscountPercent(input.discountPercent);

  const totals = computeQuoteTotals({
    items: itemsForCalc,
    profile,
    countertop,
    countertopMlOverride: input.countertopMlOverride ?? null,
    factor,
    laborPerUnit: labor,
    ivaRate: settings.ivaRate,
    distributorDiscount,
    discountPercent,
    countertopFactor: settings.countertopFactor,
    countertopMultipleM: settings.countertopMultipleM,
    frozenCountertop: frozen?.countertop ?? null,
  });

  return { factor, labor, distributorDiscount, totals, snapshots };
}

/** Cálculo compartido de una cotización de maquila (valida materiales y aplica tarifario).
 *  Dos modos: despiece (maquilaPieces → se estiman hojas/cortes y se derivan las líneas)
 *  o venta directa de tableros (maquilaLines capturadas a mano). */
async function computeMaquilaQuotation(input: QuotationCreateInput, frozen: FrozenMaterialCosts | null = null) {
  const settings = await getSettings();
  const cutRate = input.cutCostPerPass ?? settings.cutCostPerPass;
  const bandRate = input.edgeBandServiceCostMl ?? settings.edgeBandServiceCostMl;

  const byPieces = !!input.maquilaPieces?.length;
  // Si además del despiece vienen líneas de material ya capturadas, se respetan (al duplicar un
  // documento se copian sus hojas reales); solo con las piezas se estiman a partir de ellas
  const keepLines = byPieces && !!input.maquilaLines?.length;
  const wanted = byPieces && !keepLines
    ? Array.from(new Set(input.maquilaPieces!.map((p) => p.materialId).filter((x): x is string => !!x)))
    : (input.maquilaLines ?? []).map((l) => l.materialId);
  if (!wanted.length) throw new Error('Agrega al menos un material a la cotización de maquila');
  // Con precios guardados, cada material que el documento ya tenía conserva su costo de hoja y cintilla
  const materials = await db.material.findMany({ where: { id: { in: wanted } } });
  const matMap = new Map(materials.map((m) => [m.id, withFrozenCosts(m, frozen)]));

  let derivedLines: MaquilaLineCreateInput[];
  let estimatedCuts: number | null = null;

  if (byPieces && !keepLines) {
    const pieceLikes: MaquilaPieceLike[] = input.maquilaPieces!.map((p) => ({
      name: p.name,
      qty: p.qty,
      length: p.length,
      width: p.width,
      materialId: p.materialId,
      grain: p.grain,
      bandL1: p.bandL1,
      bandL2: p.bandL2,
      bandA1: p.bandA1,
      bandA2: p.bandA2,
      material: p.materialId ? matMap.get(p.materialId) ?? null : null,
    }));
    const plan = planFromPieces(pieceLikes, {
      wasteFactorStandard: settings.wasteFactorStandard ?? 1,
      wasteFactorMaderado: settings.wasteFactorMaderado ?? 1,
      avgCutsPerSheet: settings.avgCutsPerSheet ?? 0,
    });
    derivedLines = plan.perMaterial.map((m) => ({
      materialId: m.materialId,
      sheetsQty: m.sheetsQty,
      edgeBandMl: m.edgeBandMl,
      notes: `Despiece: ${m.piecesCount} pieza(s) · ${m.areaM2.toFixed(2)} m²${m.sheetsQty > 0 ? ' · hojas estimadas' : ''}`,
    }));
    estimatedCuts = plan.estimatedCuts;
  } else {
    for (const l of input.maquilaLines ?? []) {
      if (!matMap.has(l.materialId)) throw new Error('Una de las líneas tiene un material inexistente');
    }
    derivedLines = input.maquilaLines ?? [];
  }

  const lines: MaquilaLineLike[] = derivedLines.map((l) => ({
    materialId: l.materialId,
    sheetsQty: l.sheetsQty,
    edgeBandMl: l.edgeBandMl,
    material: matMap.get(l.materialId) ?? null,
  }));

  // Cortes: real si la tienda lo capturó; estimado desde el despiece si no
  const cutQty = input.cutQty ?? estimatedCuts ?? 0;
  const totals = computeMaquilaTotals({
    lines,
    cutQty,
    cutCostPerPass: cutRate,
    edgeBandServiceCostMl: bandRate,
    ivaRate: settings.ivaRate,
  });
  return {
    cutRate,
    bandRate,
    totals,
    matMap,
    derivedLines,
    byPieces,
    cutsEstimated: byPieces && !input.cutsAreReal,
    sheetsEstimated: byPieces && input.sheetsEstimated !== false,
  };
}

/** Convierte 'yyyy-MM-dd' o ISO a Date; null si viene vacío o inválido. Una fecha sin hora se
 *  guarda a mediodía UTC (no a medianoche): así cae en el mismo día del calendario cualquiera
 *  que sea la zona horaria del servidor y del navegador. */
export function parseDeliveryDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const only = new Date(`${v}T12:00:00Z`);
    // Fechas imposibles (p. ej. 30 de febrero) ruedan al mes siguiente en vez de fallar
    return Number.isNaN(only.getTime()) || only.toISOString().slice(0, 10) !== v ? null : only;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Fecha estimada de entrega al crear: override manual o plazo por tipo (maquila/cocina) */
async function deliveryDateFor(
  kind: 'MUEBLE' | 'MAQUILA',
  override: string | null | undefined
): Promise<Date | null> {
  const parsed = parseDeliveryDate(override);
  if (parsed) return parsed;
  const settings = await getSettings();
  const days = kind === 'MAQUILA' ? settings.deliveryDaysMaquila : settings.deliveryDaysCocina;
  return new Date(Date.now() + Math.max(0, days ?? 0) * 86400000);
}

export async function createQuotationFromInput(
  input: QuotationCreateInput,
  actor?: { name: string; role: string } | null
) {
  return withUniqueRetry(() => createQuotationFromInputOnce(input, actor));
}

async function createQuotationFromInputOnce(
  input: QuotationCreateInput,
  actor?: { name: string; role: string } | null
) {
  if ((input.kind ?? 'MUEBLE') === 'MAQUILA') return createMaquilaFromInput(input, actor);

  const { factor, labor, distributorDiscount, totals, snapshots } = await computeQuotation(input);
  const estimatedDeliveryAt = await deliveryDateFor('MUEBLE', input.estimatedDeliveryAt);
  const settingsForDiscount = await getSettings();
  const effectiveDiscountPct = input.applyDistributor ? 0 : normalizeDiscountPercent(input.discountPercent);
  const resolvedSource = input.source === 'PORTAL' ? 'PORTAL' : input.source === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'TIENDA';
  const approval = resolveDiscountApprovalOnSave({
    role: actor?.role,
    source: resolvedSource,
    discountPercent: effectiveDiscountPct,
    maxTiendaDiscountPercent: settingsForDiscount.maxTiendaDiscountPercent ?? 0.1,
    actorName: actor?.name,
    isOrder: false,
  });

  const folio = await nextFolio();
  const esPortal = input.source === 'PORTAL';
  const quotation = await db.quotation.create({
    data: {
      clientId: input.clientId ?? null,
      folio,
      kind: 'MUEBLE',
      source: resolvedSource,
      clientName: input.clientName,
      clientPhone: input.clientPhone ?? null,
      clientEmail: input.clientEmail ?? null,
      title: input.title?.trim() || null,
      notes: input.notes ?? null,
      finish: input.finish,
      countertopMaterialId: input.countertopMaterialId ?? null,
      countertopMlOverride: input.countertopMlOverride ?? null,
      applyDistributor: input.applyDistributor,
      factorSnapshot: factor,
      laborSnapshot: labor,
      distributorSnapshot: distributorDiscount,
      discountPercent: effectiveDiscountPct,
      discountApproval: approval.discountApproval,
      discountApprovalRequestedBy: approval.discountApprovalRequestedBy,
      discountApprovalBy: approval.discountApprovalBy,
      discountApprovalAt: approval.discountApprovalAt,
      discountApprovalNote: approval.discountApprovalNote,
      status: esPortal ? 'SOLICITUD' : 'BORRADOR',
      rev: 1,
      estimatedDeliveryAt,
      includesInstallation: Boolean(input.includesInstallation),
      furnitureCost: totals.furnitureCost,
      furnitureSale: totals.furnitureSale,
      countertopMl: totals.countertopMlBillable,
      countertopCost: totals.countertopCost,
      countertopSale: totals.countertopSale,
      ivaAmount: totals.ivaAmount,
      totalWithIva: totals.totalWithIva,
      distributorFurniture: totals.distributorFurniture,
      distributorCountertop: totals.distributorCountertop,
      distributorIva: totals.distributorIva,
      distributorTotal: totals.distributorTotal,
      items: {
        create: totals.perItem.map((it) => ({
          furnitureId: it.furniture.id,
          qty: it.qty,
          code: it.furniture.code,
          name: it.furniture.name,
          width: it.furniture.width,
          height: it.furniture.height,
          depth: it.furniture.depth,
          unitCost: it.unitCost,
          unitPrice: it.unitPrice,
          snapshotJson: JSON.stringify(snapshots.get(it.furniture.id)),
        })),
      },
    },
    include: quotationInclude,
  });

  await logQuotationInteraction(quotation, input.items.length);
  return quotation;
}

/** Crea una cotización de maquila: folio MAQ-, líneas de material con snapshot de costos */
async function createMaquilaFromInput(
  input: QuotationCreateInput,
  actor?: { name: string; role: string } | null
) {
  const settingsForDiscount = await getSettings();
  // Solicitud del portal (venta directa) sin pasadas capturadas: se estiman con el promedio por hoja
  if (input.source === 'PORTAL' && input.cutQty === undefined && input.cutsEstimated && !input.maquilaPieces?.length) {
    const settings = settingsForDiscount;
    const totalSheets = (input.maquilaLines ?? []).reduce((acc, l) => acc + Math.max(0, Math.round(l.sheetsQty || 0)), 0);
    input = { ...input, cutQty: Math.round(totalSheets * (settings.avgCutsPerSheet || 0)) };
  }

  const { cutRate, bandRate, totals, matMap, derivedLines, byPieces, cutsEstimated, sheetsEstimated } =
    await computeMaquilaQuotation(input);
  const estimatedDeliveryAt = await deliveryDateFor('MAQUILA', input.estimatedDeliveryAt);
  const effectiveDiscountPct = normalizeDiscountPercent(input.discountPercent);
  const resolvedSource = input.source === 'PORTAL' ? 'PORTAL' : 'TIENDA';
  const approval = resolveDiscountApprovalOnSave({
    role: actor?.role,
    source: resolvedSource,
    discountPercent: effectiveDiscountPct,
    maxTiendaDiscountPercent: settingsForDiscount.maxTiendaDiscountPercent ?? 0.1,
    actorName: actor?.name,
    isOrder: false,
  });

  const folio = await nextMaquilaFolio();
  const quotation = await db.quotation.create({
    data: {
      clientId: input.clientId ?? null,
      folio,
      kind: 'MAQUILA',
      source: resolvedSource,
      clientName: input.clientName,
      clientPhone: input.clientPhone ?? null,
      clientEmail: input.clientEmail ?? null,
      title: input.title?.trim() || null,
      notes: input.notes ?? null,
      status: input.source === 'PORTAL' ? 'SOLICITUD' : 'BORRADOR',
      rev: 1,
      cutsEstimated,
      sheetsEstimated,
      estimatedDeliveryAt,
      cutQty: totals.cutQty,
      cutUnitCost: cutRate,
      edgeBandMl: totals.edgeBandMlTotal,
      edgeBandUnitCost: bandRate,
      materialsTotal: totals.materialsTotal,
      servicesTotal: totals.servicesTotal,
      discountPercent: effectiveDiscountPct,
      discountApproval: approval.discountApproval,
      discountApprovalRequestedBy: approval.discountApprovalRequestedBy,
      discountApprovalBy: approval.discountApprovalBy,
      discountApprovalAt: approval.discountApprovalAt,
      discountApprovalNote: approval.discountApprovalNote,
      ivaAmount: effectiveDiscountPct > 0
        ? round2((totals.materialsTotal + totals.servicesTotal) * (1 - effectiveDiscountPct) * settingsForDiscount.ivaRate)
        : totals.ivaAmount,
      totalWithIva: effectiveDiscountPct > 0
        ? round2((totals.materialsTotal + totals.servicesTotal) * (1 - effectiveDiscountPct) * (1 + settingsForDiscount.ivaRate))
        : totals.totalWithIva,
      maquilaLines: {
        create: derivedLines.map((ln, i) => ({
          materialId: ln.materialId,
          sheetsQty: Math.max(0, Math.round(ln.sheetsQty || 0)),
          edgeBandMl: Math.max(0, ln.edgeBandMl || 0),
          unitSheetCost: matMap.get(ln.materialId)?.sheetCost ?? 0,
          unitBandCostMl: matMap.get(ln.materialId)?.edgeBandCostMl ?? 0,
          notes: ln.notes?.trim() || null,
          order: i,
        })),
      },
      ...(byPieces
        ? {
            maquilaPieces: {
              create: input.maquilaPieces!.map((p, i) => ({
                name: p.name.trim() || `Pieza ${i + 1}`,
                qty: Math.max(1, Math.round(p.qty || 1)),
                length: Math.max(0, p.length || 0),
                width: Math.max(0, p.width || 0),
                materialId: p.materialId,
                grain: !!p.grain,
                bandL1: !!p.bandL1,
                bandL2: !!p.bandL2,
                bandA1: !!p.bandA1,
                bandA2: !!p.bandA2,
                notes: p.notes?.trim() || null,
                order: i,
              })),
            },
          }
        : {}),
    },
    include: quotationInclude,
  });

  await logQuotationInteraction(quotation, input.maquilaLines?.length ?? 0);
  return quotation;
}

/** CRM: registra la cotización como interacción del cliente vinculado */
export async function logQuotationInteraction(
  quotation: { id: string; folio: string; clientId: string | null; totalWithIva: number; status: string; source?: string },
  partCount: number
) {
  if (!quotation.clientId) return;
  // Los proyectos del distribuidor se registran en su CRM al venderse, no en cada guardado
  if (quotation.source === 'DISTRIBUIDOR') return;
  const client = await db.client.findUnique({ where: { id: quotation.clientId } });
  if (!client) return;
  const esSolicitud = quotation.status === 'SOLICITUD';
  // Un borrador se guarda pero no se envía: no cuenta como cotización enviada al cliente
  const esBorrador = quotation.status === 'BORRADOR';
  // Etapas que avanzan a COTIZADO al enviar una cotización (sin degradar NEGOCIACION/GANADO/PERDIDO)
  const promotesToQuoted = !esBorrador && ['NUEVO', 'PROSPECTANDO', 'CONTACTADO'].includes(client.stage);
  const partes = `${partCount} partida${partCount === 1 ? '' : 's'}`;
  await db.$transaction([
    db.interaction.create({
      data: {
        clientId: client.id,
        type: 'COTIZACION',
        subject: esSolicitud
          ? `Solicitud ${quotation.folio} (portal)`
          : esBorrador
            ? `Borrador ${quotation.folio}`
            : `Cotización ${quotation.folio}`,
        content: esSolicitud
          ? `Pre-cotización ${quotation.folio} solicitada desde el portal por ~${quotation.totalWithIva.toFixed(2)} MXN (${partes}); pendiente de confirmar en tienda.`
          : esBorrador
            ? `Borrador ${quotation.folio} guardado por ${quotation.totalWithIva.toFixed(2)} MXN (${partes}); aún no se envía al cliente.`
            : `Se envió la cotización ${quotation.folio} por ${quotation.totalWithIva.toFixed(2)} MXN (${partes}).`,
      },
    }),
    db.client.update({
      where: { id: client.id },
      data: {
        lastContactAt: new Date(),
        ...(promotesToQuoted ? { stage: 'COTIZADO' } : {}),
      },
    }),
  ]);
}

/** Auditoría: detecta problemas de datos para minimizar errores */
export async function getAuditAlerts() {
  const alerts: { level: 'error' | 'warning'; message: string; detail?: string }[] = [];

  const [materials, hardware, furniture, settings] = await Promise.all([
    db.material.findMany(),
    db.hardware.findMany(),
    db.furniture.findMany({ include: { pieces: true, hardwareItems: true } }),
    getSettings(),
  ]);

  for (const m of materials) {
    if (!m.active) continue;
    if (m.type === 'TABLERO' && (!m.costPerM2 || m.costPerM2 <= 0)) {
      alerts.push({ level: 'error', message: `Material "${m.name}" activo sin precio de m²` });
    }
    if (m.type === 'CUBIERTA' && m.name !== 'SIN CUBIERTA' && (!m.costPerMl || m.costPerMl <= 0)) {
      alerts.push({ level: 'warning', message: `Cubierta "${m.name}" activa sin costo por ML` });
    }
  }
  for (const h of hardware) {
    if (h.active && (!h.unitCost || h.unitCost <= 0)) {
      alerts.push({ level: 'error', message: `Herraje "${h.name}" activo sin costo unitario` });
    }
  }
  const pieces = await db.piece.findMany();
  const matIds = new Set(materials.map((m) => m.id));
  for (const p of pieces) {
    if (!p.materialId || !matIds.has(p.materialId)) {
      const f = furniture.find((x) => x.id === p.furnitureId);
      alerts.push({ level: 'error', message: `Pieza "${p.name}" sin material en ${f?.code ?? 'mueble desconocido'}` });
    }
  }
  for (const f of furniture) {
    if (f.pieces.length === 0) {
      alerts.push({ level: 'warning', message: `${f.code} no tiene piezas en su despiece` });
    }
    if (f.appliesCountertop && f.countertopWidthM <= 0) {
      alerts.push({ level: 'warning', message: `${f.code} aplica cubierta pero su ancho es 0` });
    }
  }
  if (!settings.maderadoMaterialId) {
    alerts.push({ level: 'error', message: 'No hay material maderado configurado (acabado MADERADO no funcionará)' });
  }
  // Acabados sin material de cuerpo o de frentes: sus piezas se cotizan con costo de tablero 0
  const profiles = await db.finishProfile.findMany({ where: { active: true } });
  for (const p of profiles) {
    if (p.usePieceMaterials) continue;
    const missing = [!p.bodyMaterialId && 'cuerpo', !p.frontMaterialId && 'frentes'].filter(Boolean);
    if (missing.length) {
      alerts.push({
        level: 'error',
        message: `Acabado "${p.name}" sin material de ${missing.join(' ni de ')}`,
        detail: 'Los muebles cotizados con ese acabado salen sin costo de tablero',
      });
    }
  }
  return alerts;
}
