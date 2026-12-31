import { db } from '@/lib/db';
import { round2 } from '@/lib/num';
import { recordAudit } from '@/lib/server/audit';
import { getCutPlanStatus } from '@/lib/server/cut-plans';
import { productionDespiece } from '@/lib/server/quotation-snapshot';
import {
  PURCHASE_ITEM_KINDS,
  computeConsumptionSummary,
  type ConsumptionLineDTO,
  type OrderConsumptionDTO,
  type PurchaseItemKind,
  type TheoreticalConsumptionItemDTO,
} from '@/lib/purchases';

export interface ConsumptionActor {
  id: string;
  name: string;
  role: string;
}

const cleanStr = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const cleanNonNeg = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * Computes theoretical material/hardware requirements for a quotation or order
 * using its applied/fresh CutPlan or frozen snapshot. NEVER mutates Quotation.
 */
export async function computeTheoreticalConsumption(
  quotationId: string
): Promise<TheoreticalConsumptionItemDTO[]> {
  const q = await db.quotation.findUnique({
    where: { id: quotationId },
    include: {
      items: { orderBy: { id: 'asc' } },
      maquilaLines: { include: { material: true }, orderBy: { order: 'asc' } },
      countertopMaterial: true,
    },
  });
  if (!q) return [];

  const result: TheoreticalConsumptionItemDTO[] = [];

  if (q.kind === 'MAQUILA') {
    for (const ln of q.maquilaLines) {
      if (ln.sheetsQty > 0) {
        result.push({
          kind: 'TABLERO',
          materialId: ln.materialId,
          hardwareId: null,
          description: ln.material.name,
          unit: 'Hoja',
          theoreticalQty: ln.sheetsQty,
          unitCost: round2(ln.unitSheetCost || ln.material.sheetCost || 0),
        });
      }
      if (ln.edgeBandMl > 0) {
        result.push({
          kind: 'CINTILLA',
          materialId: ln.materialId,
          hardwareId: null,
          description: ln.material.edgeBandName
            ? `Cintilla · ${ln.material.edgeBandName}`
            : `Cintilla · ${ln.material.name}`,
          unit: 'ml',
          theoreticalQty: round2(ln.edgeBandMl),
          unitCost: round2(ln.unitBandCostMl || ln.material.edgeBandCostMl || 0),
        });
      }
    }
    return result;
  }

  // MUEBLE: prefer current non-stale CutPlan, else compute theoretical estimate from snapshot
  const cutStatus = await getCutPlanStatus(quotationId);
  if (cutStatus.plan && !cutStatus.stale && cutStatus.plan.result.stats.length > 0) {
    const matIds = cutStatus.plan.result.stats.map((s) => s.materialId).filter(Boolean);
    const materials = await db.material.findMany({ where: { id: { in: matIds } } });
    const matMap = new Map(materials.map((m) => [m.id, m]));

    for (const s of cutStatus.plan.result.stats) {
      const mat = matMap.get(s.materialId);
      if (s.sheets > 0) {
        result.push({
          kind: 'TABLERO',
          materialId: s.materialId || null,
          hardwareId: null,
          description: mat?.name ?? s.materialName,
          unit: 'Hoja',
          theoreticalQty: s.sheets,
          unitCost: round2(mat?.sheetCost ?? 0),
        });
      }
      if (s.edgeBandMl > 0) {
        result.push({
          kind: 'CINTILLA',
          materialId: s.materialId || null,
          hardwareId: null,
          description: mat?.edgeBandName
            ? `Cintilla · ${mat.edgeBandName}`
            : `Cintilla · ${mat?.name ?? s.materialName}`,
          unit: 'ml',
          theoreticalQty: round2(s.edgeBandMl),
          unitCost: round2(mat?.edgeBandCostMl ?? 0),
        });
      }
    }
  } else if (q.items.length > 0) {
    const { lines } = await productionDespiece(q, q.items);
    const boardAgg = new Map<
      string,
      {
        name: string;
        edgeName: string | null;
        areaM2: number;
        sheetAreaM2: number;
        sheetCost: number;
        edgeMl: number;
        edgeCost: number;
      }
    >();

    for (const { qty: mult, snapshot } of lines) {
      for (const p of snapshot.pieces) {
        const mat = p.material;
        if (!mat || (mat.type ?? 'TABLERO') !== 'TABLERO') continue;
        const count = p.qty * mult;
        if (count <= 0) continue;
        const pieceAreaM2 = ((p.length * p.width) / 1_000_000) * count;
        const sheetAreaM2 =
          mat.sheetLength && mat.sheetWidth ? (mat.sheetLength * mat.sheetWidth) / 1_000_000 : 2.9768;
        const edgeMlPerPiece =
          ((p.bandLong1 ? p.length : 0) +
            (p.bandLong2 ? p.length : 0) +
            (p.bandShort1 ? p.width : 0) +
            (p.bandShort2 ? p.width : 0)) /
          1000;

        const prev = boardAgg.get(mat.id) ?? {
          name: mat.name,
          edgeName: null,
          areaM2: 0,
          sheetAreaM2,
          sheetCost: mat.sheetCost ?? 0,
          edgeMl: 0,
          edgeCost: 0,
        };
        prev.areaM2 += pieceAreaM2;
        prev.edgeMl += edgeMlPerPiece * count;
        boardAgg.set(mat.id, prev);
      }
    }

    const snapMatIds = Array.from(boardAgg.keys());
    const liveMats = snapMatIds.length
      ? await db.material.findMany({
          where: { id: { in: snapMatIds } },
          select: { id: true, edgeBandName: true, edgeBandCostMl: true, sheetCost: true },
        })
      : [];
    const liveMatMap = new Map(liveMats.map((m) => [m.id, m]));

    for (const [materialId, agg] of boardAgg.entries()) {
      const live = liveMatMap.get(materialId);
      const sheets = Math.max(1, Math.ceil(agg.areaM2 / Math.max(0.1, agg.sheetAreaM2)));
      result.push({
        kind: 'TABLERO',
        materialId,
        hardwareId: null,
        description: agg.name,
        unit: 'Hoja',
        theoreticalQty: sheets,
        unitCost: round2(agg.sheetCost || live?.sheetCost || 0),
      });
      if (agg.edgeMl > 0.01) {
        result.push({
          kind: 'CINTILLA',
          materialId,
          hardwareId: null,
          description: live?.edgeBandName ? `Cintilla · ${live.edgeBandName}` : `Cintilla · ${agg.name}`,
          unit: 'ml',
          theoreticalQty: round2(agg.edgeMl),
          unitCost: round2(live?.edgeBandCostMl ?? 0),
        });
      }
    }
  }

  if (q.countertopMaterial && q.countertopMl > 0) {
    result.push({
      kind: 'CUBIERTA',
      materialId: q.countertopMaterialId,
      hardwareId: null,
      description: q.countertopMaterial.name,
      unit: 'ml',
      theoreticalQty: round2(q.countertopMl),
      unitCost: round2(q.countertopMaterial.costPerMl ?? 0),
    });
  }

  if (cutStatus.hardware.length > 0) {
    const hwIds = cutStatus.hardware.map((h) => h.hardwareId);
    const hwRows = await db.hardware.findMany({ where: { id: { in: hwIds } } });
    const hwMap = new Map(hwRows.map((h) => [h.id, h]));

    for (const h of cutStatus.hardware) {
      const hw = hwMap.get(h.hardwareId);
      result.push({
        kind: 'HERRAJE',
        materialId: null,
        hardwareId: h.hardwareId,
        description: h.name,
        unit: h.unit || 'Pieza',
        theoreticalQty: h.qty,
        unitCost: round2(hw?.unitCost ?? 0),
      });
    }
  }

  return result;
}

export async function getOrderConsumption(
  quotationId: string,
  showCosts: boolean
): Promise<OrderConsumptionDTO | { error: string; status: number }> {
  const q = await db.quotation.findUnique({
    where: { id: quotationId },
    select: { id: true, folio: true, orderCode: true, kind: true, status: true },
  });
  if (!q) return { error: 'Documento no encontrado', status: 404 };

  const [theoreticalRaw, savedRows] = await Promise.all([
    computeTheoreticalConsumption(quotationId),
    db.consumptionLine.findMany({
      where: { quotationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);

  const theoretical: TheoreticalConsumptionItemDTO[] = theoreticalRaw.map((t) => ({
    ...t,
    unitCost: showCosts ? t.unitCost : 0,
  }));

  const lines: ConsumptionLineDTO[] = savedRows.map((r) => ({
    id: r.id,
    quotationId: r.quotationId,
    kind: r.kind as PurchaseItemKind,
    materialId: r.materialId,
    hardwareId: r.hardwareId,
    description: r.description,
    unit: r.unit,
    theoreticalQty: r.theoreticalQty,
    actualQty: r.actualQty,
    unitCost: showCosts ? r.unitCost : 0,
    notes: r.notes,
    recordedByName: r.recordedByName,
    updatedAt: r.updatedAt.toISOString(),
  }));

  const summary = computeConsumptionSummary(savedRows, showCosts);

  return {
    quotationId: q.id,
    orderCode: q.orderCode,
    folio: q.folio,
    kind: q.kind,
    status: q.status,
    theoretical,
    lines,
    summary,
  };
}

export async function saveOrderConsumption(
  quotationId: string,
  body: Record<string, unknown>,
  actor: ConsumptionActor
): Promise<OrderConsumptionDTO | { error: string; status: number }> {
  const q = await db.quotation.findUnique({
    where: { id: quotationId },
    select: { id: true, folio: true, orderCode: true, status: true },
  });
  if (!q) return { error: 'Documento no encontrado', status: 404 };
  if (!q.orderCode) {
    return { error: 'El consumo real solo se registra en pedidos convertidos', status: 400 };
  }
  if (q.status === 'CANCELADA') {
    return { error: 'No se puede registrar consumo en un pedido cancelado', status: 409 };
  }

  if (!Array.isArray(body.lines)) {
    return { error: 'Envía el arreglo lines con el consumo real', status: 400 };
  }

  const materialIds = new Set<string>();
  const hardwareIds = new Set<string>();
  for (const raw of body.lines) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const matId = cleanStr(o.materialId, 80);
    const hwId = cleanStr(o.hardwareId, 80);
    if (matId) materialIds.add(matId);
    if (hwId) hardwareIds.add(hwId);
  }

  const [materials, hardware, existingLines] = await Promise.all([
    materialIds.size
      ? db.material.findMany({ where: { id: { in: Array.from(materialIds) } } })
      : Promise.resolve([] as Awaited<ReturnType<typeof db.material.findMany>>),
    hardwareIds.size
      ? db.hardware.findMany({ where: { id: { in: Array.from(hardwareIds) } } })
      : Promise.resolve([] as Awaited<ReturnType<typeof db.hardware.findMany>>),
    db.consumptionLine.findMany({ where: { quotationId } }),
  ]);

  const matMap = new Map(materials.map((m) => [m.id, m]));
  const hwMap = new Map(hardware.map((h) => [h.id, h]));
  const prevCostByKey = new Map<string, number>();
  for (const el of existingLines) {
    prevCostByKey.set(`${el.kind}|${el.materialId ?? ''}|${el.hardwareId ?? ''}|${el.description}`, el.unitCost);
  }

  const isAdmin = actor.role === 'ADMIN';
  const toCreate: {
    quotationId: string;
    kind: string;
    materialId: string | null;
    hardwareId: string | null;
    description: string;
    unit: string;
    theoreticalQty: number;
    actualQty: number;
    unitCost: number;
    notes: string | null;
    recordedById: string;
    recordedByName: string;
  }[] = [];

  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i];
    if (!raw || typeof raw !== 'object') {
      return { error: `Línea de consumo ${i + 1} inválida`, status: 400 };
    }
    const o = raw as Record<string, unknown>;
    const rawKind = cleanStr(o.kind, 30) ?? 'TABLERO';
    if (!(PURCHASE_ITEM_KINDS as readonly string[]).includes(rawKind)) {
      return { error: `Tipo inválido en línea ${i + 1}`, status: 400 };
    }
    const description = cleanStr(o.description, 200);
    if (!description) {
      return { error: `Falta descripción en línea ${i + 1}`, status: 400 };
    }
    const theoreticalQty = cleanNonNeg(o.theoreticalQty) ?? 0;
    const actualQty = cleanNonNeg(o.actualQty);
    if (actualQty === null) {
      return { error: `Cantidad real inválida en línea ${i + 1}`, status: 400 };
    }

    const materialId = cleanStr(o.materialId, 80);
    const hardwareId = cleanStr(o.hardwareId, 80);
    const validMatId = materialId && matMap.has(materialId) ? materialId : null;
    const validHwId = hardwareId && hwMap.has(hardwareId) ? hardwareId : null;

    // Resolve cost server-side so TIENDA cannot erase unit costs
    let unitCost = 0;
    const providedCost = isAdmin ? cleanNonNeg(o.unitCost) : null;
    if (providedCost !== null && providedCost > 0) {
      unitCost = round2(providedCost);
    } else if (validMatId) {
      const m = matMap.get(validMatId)!;
      if (rawKind === 'CINTILLA') unitCost = round2(m.edgeBandCostMl ?? 0);
      else if (rawKind === 'CUBIERTA') unitCost = round2(m.costPerMl ?? 0);
      else unitCost = round2(m.sheetCost ?? 0);
    } else if (validHwId) {
      const h = hwMap.get(validHwId)!;
      unitCost = round2(h.unitCost);
    } else {
      unitCost = prevCostByKey.get(`${rawKind}|${validMatId ?? ''}|${validHwId ?? ''}|${description}`) ?? 0;
    }

    toCreate.push({
      quotationId,
      kind: rawKind,
      materialId: validMatId,
      hardwareId: validHwId,
      description,
      unit: cleanStr(o.unit, 40) ?? 'Pieza',
      theoreticalQty,
      actualQty,
      unitCost,
      notes: cleanStr(o.notes, 400),
      recordedById: actor.id,
      recordedByName: actor.name,
    });
  }

  // Strictly only modifies ConsumptionLine — Quotation stays frozen!
  await db.$transaction([
    db.consumptionLine.deleteMany({ where: { quotationId } }),
    ...(toCreate.length > 0 ? [db.consumptionLine.createMany({ data: toCreate })] : []),
  ]);

  await recordAudit({
    user: actor,
    action: 'CONSUMPTION_RECORDED',
    entity: 'Quotation',
    entityId: quotationId,
    summary: `Consumo real en taller registrado en ${q.orderCode} (${toCreate.length} línea(s))`,
  });

  return getOrderConsumption(quotationId, isAdmin);
}
