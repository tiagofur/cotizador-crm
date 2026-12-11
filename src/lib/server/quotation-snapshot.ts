/* Copia del despiece de cada partida de cocina. Se guarda al cotizar (QuotationItem.snapshotJson)
   para que producción —Excel, plan de corte y lista de herrajes— use lo que se vendió y no el
   catálogo de hoy: corregir un mueble después de vender ya no cambia lo que corta el taller.
   Los documentos anteriores a la copia (snapshotJson null) siguen leyendo el catálogo vivo. */
import { db } from '@/lib/db';
import { pieceMaterialFor, type FinishProfileLike, type PieceLike } from '@/lib/pricing';
import { furnitureInclude, getFinishProfile } from '@/lib/server/queries';
import type { Prisma } from '@prisma/client';

export interface SnapshotMaterial {
  id: string;
  name: string;
  type: string;
  sheetWidth: number | null;
  sheetLength: number | null;
  sheetCost: number | null;
  isMaderado: boolean;
}

export interface SnapshotPiece {
  name: string;
  code: string | null;
  qty: number;
  length: number;
  width: number;
  isFront: boolean;
  grain: boolean;
  bandLong1: boolean;
  bandLong2: boolean;
  bandShort1: boolean;
  bandShort2: boolean;
  /** Material ya resuelto con el acabado del documento (cuerpo/frente) */
  material: SnapshotMaterial | null;
}

export interface SnapshotHardware {
  hardwareId: string;
  name: string;
  unit: string;
  unitCost: number;
  qty: number;
}

export interface ItemSnapshot {
  version: 1;
  finish: string;
  takenAt: string;
  furniture: { id: string; code: string; name: string };
  pieces: SnapshotPiece[];
  hardware: SnapshotHardware[];
}

type FurnitureFull = Prisma.FurnitureGetPayload<{ include: typeof furnitureInclude }>;

const toSnapshotMaterial = (
  m: { id: string; name: string; type?: string; sheetWidth?: number | null; sheetLength?: number | null; sheetCost?: number | null; isMaderado?: boolean } | null
): SnapshotMaterial | null =>
  m
    ? {
        id: m.id,
        name: m.name,
        type: m.type ?? 'TABLERO',
        sheetWidth: m.sheetWidth ?? null,
        sheetLength: m.sheetLength ?? null,
        sheetCost: m.sheetCost ?? null,
        isMaderado: !!m.isMaderado,
      }
    : null;

/** Copia de un mueble del catálogo con los materiales resueltos para el acabado */
export function buildItemSnapshot(f: FurnitureFull, finish: string, profile: FinishProfileLike | null): ItemSnapshot {
  return {
    version: 1,
    finish,
    takenAt: new Date().toISOString(),
    furniture: { id: f.id, code: f.code, name: f.name },
    pieces: f.pieces.map((p) => ({
      name: p.name,
      code: p.code,
      qty: p.qty,
      length: p.length,
      width: p.width,
      isFront: p.isFront,
      grain: p.grain,
      bandLong1: p.bandLong1,
      bandLong2: p.bandLong2,
      bandShort1: p.bandShort1,
      bandShort2: p.bandShort2,
      material: toSnapshotMaterial(pieceMaterialFor(p as unknown as PieceLike, profile) as SnapshotMaterial | null),
    })),
    hardware: f.hardwareItems.map((h) => ({
      hardwareId: h.hardwareId,
      name: h.hardware?.name ?? 'Herraje',
      unit: h.hardware?.unit ?? 'Pieza',
      unitCost: h.hardware?.unitCost ?? 0,
      qty: h.qty,
    })),
  };
}

export function parseItemSnapshot(json: string | null | undefined): ItemSnapshot | null {
  if (!json) return null;
  try {
    const s = JSON.parse(json) as ItemSnapshot;
    return s && s.version === 1 && Array.isArray(s.pieces) && Array.isArray(s.hardware) ? s : null;
  } catch {
    return null;
  }
}

/** Despiece de producción de las partidas de un documento: la copia guardada de cada partida
 *  o, si no la tiene (documento viejo), el catálogo vivo con el acabado del documento.
 *  `fromCatalog` cuenta las partidas que todavía dependen del catálogo. */
export async function productionDespiece(
  quotation: { finish: string },
  items: { furnitureId: string | null; qty: number; code: string; name: string; snapshotJson: string | null }[]
): Promise<{ lines: { qty: number; snapshot: ItemSnapshot }[]; fromCatalog: number }> {
  const missing = items.filter((it) => !parseItemSnapshot(it.snapshotJson) && it.furnitureId);
  let live = new Map<string, ItemSnapshot>();
  if (missing.length) {
    const profile = await getFinishProfile(quotation.finish);
    const furniture = await db.furniture.findMany({
      where: { id: { in: [...new Set(missing.map((m) => m.furnitureId as string))] } },
      include: furnitureInclude,
    });
    live = new Map(furniture.map((f) => [f.id, buildItemSnapshot(f, quotation.finish, profile)]));
  }
  const lines: { qty: number; snapshot: ItemSnapshot }[] = [];
  let fromCatalog = 0;
  for (const it of items) {
    const saved = parseItemSnapshot(it.snapshotJson);
    if (saved) {
      lines.push({ qty: it.qty, snapshot: saved });
      continue;
    }
    const fallback = it.furnitureId ? live.get(it.furnitureId) : undefined;
    if (fallback) {
      fromCatalog++;
      lines.push({ qty: it.qty, snapshot: fallback });
    }
  }
  return { lines, fromCatalog };
}
