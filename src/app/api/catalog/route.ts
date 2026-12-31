import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { furnitureInclude, getSettings } from '@/lib/server/queries';
import { sanitizeNums } from '@/lib/num';
import { effectiveCostPerM2 } from '@/lib/pricing';

const SETTINGS_NUM_KEYS = ['saleFactor', 'ivaRate', 'distributorDiscount', 'maxTiendaDiscountPercent', 'laborPerUnit', 'countertopMultipleM', 'countertopFactor', 'wasteFactorStandard', 'wasteFactorMaderado', 'cutCostPerPass', 'edgeBandServiceCostMl', 'avgCutsPerSheet', 'deliveryDaysCocina', 'deliveryDaysMaquila'];
const MATERIAL_NUM_KEYS = ['costPerM2', 'costPerMl', 'edgeBandCostMl', 'sheetWidth', 'sheetLength', 'sheetCost'];
const HARDWARE_NUM_KEYS = ['unitCost'];
const PIECE_NUM_KEYS = ['length', 'width'];
const FURNITURE_NUM_KEYS = ['width', 'height', 'depth', 'depthDeduction', 'countertopWidthM'];

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const [furniture, lines, materials, hardware, finishProfiles, settingsRaw] = await Promise.all([
    db.furniture.findMany({ include: furnitureInclude, orderBy: { order: 'asc' } }),
    db.furnitureLine.findMany({ orderBy: [{ order: 'asc' }, { name: 'asc' }] }),
    db.material.findMany({ orderBy: [{ type: 'asc' }, { name: 'asc' }] }),
    db.hardware.findMany({ orderBy: [{ active: 'desc' }, { name: 'asc' }] }),
    db.finishProfile.findMany({ include: { bodyMaterial: true, frontMaterial: true }, orderBy: { order: 'asc' } }),
    getSettings(),
  ]);

  const settings = sanitizeNums(settingsRaw as unknown as Record<string, unknown>, SETTINGS_NUM_KEYS);
  const materialsClean = materials.map((raw) => {
    const m = sanitizeNums(raw as unknown as Record<string, unknown>, MATERIAL_NUM_KEYS, 4);
    if (m.type !== 'TABLERO') return m;
    const base = m.costPerM2;
    const derived = effectiveCostPerM2(
      m as unknown as Parameters<typeof effectiveCostPerM2>[0],
      Number(settings.wasteFactorStandard ?? 1),
      Number(settings.wasteFactorMaderado ?? 1)
    );
    return { ...m, costPerM2: derived, baseCostPerM2: base };
  });
  // Piezas y acabados llevan el MISMO material derivado (costo/m² desde la hoja y la merma vigente)
  // que usa el servidor al guardar; con el costo/m² capturado, la pantalla mostraba otro precio
  const materialById = new Map(materialsClean.map((m) => [m.id as string, m]));
  const derivedMaterial = <M extends { id: string } | null>(m: M) => (m ? (materialById.get(m.id) ?? m) : m);
  const hardwareClean = hardware.map((h) => sanitizeNums(h as unknown as Record<string, unknown>, HARDWARE_NUM_KEYS, 4));
  const furnitureClean = furniture.map((f) => ({
    ...sanitizeNums(f as unknown as Record<string, unknown>, FURNITURE_NUM_KEYS),
    pieces: f.pieces.map((p) => ({
      ...sanitizeNums(p as unknown as Record<string, unknown>, PIECE_NUM_KEYS),
      material: derivedMaterial(p.material),
    })),
    hardwareItems: f.hardwareItems.map((hi) => ({
      ...hi,
      hardware: sanitizeNums(hi.hardware as unknown as Record<string, unknown>, HARDWARE_NUM_KEYS, 4),
    })),
  }));

  return NextResponse.json({
    furniture: furnitureClean,
    lines,
    materials: materialsClean,
    hardware: hardwareClean,
    finishProfiles: finishProfiles.map((fp) => ({
      ...fp,
      bodyMaterial: derivedMaterial(fp.bodyMaterial),
      frontMaterial: derivedMaterial(fp.frontMaterial),
    })),
    settings,
  });
}
