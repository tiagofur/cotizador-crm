import { db } from '@/lib/db';
import {
  evaluateFormula,
  normalizeFormula,
  parseMaterialThicknessMm,
} from '@/lib/piece-formulas';
import type { PieceInput } from '@/lib/types';

export interface ResolvedPieceData {
  name: string;
  code: string | null;
  qty: number;
  length: number;
  width: number;
  lengthFormula: string | null;
  widthFormula: string | null;
  materialId: string | null;
  isFront: boolean;
  grain: boolean;
  bandLong1: boolean;
  bandLong2: boolean;
  bandShort1: boolean;
  bandShort2: boolean;
  order: number;
}

/**
 * Valida y evalúa fórmulas paramétricas de las piezas de un mueble contra
 * las dimensiones del mueble y el espesor del material asignado.
 */
export async function resolvePiecesForSave(params: {
  width: number;
  height: number;
  depth: number;
  depthDeduction: number;
  pieces: PieceInput[];
}): Promise<{ ok: true; data: ResolvedPieceData[] } | { ok: false; error: string }> {
  const { width, height, depth, depthDeduction, pieces } = params;
  const materialIds = Array.from(
    new Set(pieces.map((p) => p.materialId).filter((id): id is string => !!id))
  );
  const materials = materialIds.length
    ? await db.material.findMany({
        where: { id: { in: materialIds } },
        select: { id: true, thickness: true },
      })
    : [];
  const thicknessByMatId = new Map(
    materials.map((m) => [m.id, parseMaterialThicknessMm(m.thickness)])
  );

  const data: ResolvedPieceData[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const name = p.name?.trim() || 'Pieza';
    const thicknessMm = p.materialId
      ? thicknessByMatId.get(p.materialId) ?? parseMaterialThicknessMm(null)
      : parseMaterialThicknessMm(null);
    const ctx = { width, height, depth, depthDeduction, thicknessMm };

    const lengthFormula = normalizeFormula(p.lengthFormula);
    const widthFormula = normalizeFormula(p.widthFormula);
    let length = Number(p.length) || 0;
    let widthVal = Number(p.width) || 0;

    if (lengthFormula) {
      const r = evaluateFormula(lengthFormula, ctx);
      if (!r.ok) {
        return { ok: false, error: `Fórmula inválida en "${name}" (largo): ${r.error}` };
      }
      length = r.value;
    }

    if (widthFormula) {
      const r = evaluateFormula(widthFormula, ctx);
      if (!r.ok) {
        return { ok: false, error: `Fórmula inválida en "${name}" (ancho): ${r.error}` };
      }
      widthVal = r.value;
    }

    data.push({
      name,
      code: p.code ?? null,
      qty: Math.max(1, Number(p.qty) || 1),
      length,
      width: widthVal,
      lengthFormula,
      widthFormula,
      materialId: p.materialId || null,
      isFront: !!p.isFront,
      grain: !!p.grain,
      bandLong1: !!p.bandLong1,
      bandLong2: !!p.bandLong2,
      bandShort1: !!p.bandShort1,
      bandShort2: !!p.bandShort2,
      order: i,
    });
  }

  return { ok: true, data };
}
