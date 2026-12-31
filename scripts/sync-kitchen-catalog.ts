/* Sincroniza el catálogo de Cocinas de db/custom.db desde prisma/seed-data.json
 * - Actualiza Settings (saleFactor 7.5, merma 1.08), materiales (thickness 15.5mm), FinishProfiles y herrajes.
 * - Actualiza en su lugar (preservando IDs para FKs de QuotationItem) los muebles que coinciden por código o equivalencia.
 * - Crea los muebles nuevos y elimina únicamente los muebles de la línea Cocinas que no estén en la tabla nueva.
 * - No toca otras líneas (Closets, Lavamanos, etc.) ni cotizaciones/clientes existentes. */
import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

const prisma = new PrismaClient();

interface SeedData {
  settings: {
    saleFactor: number;
    ivaRate: number;
    distributorDiscount: number;
    laborPerUnit: number;
    countertopMultipleM: number;
    countertopFactor: number;
    wasteFactorStandard: number;
    wasteFactorMaderado: number;
    currency: string;
    companyName: string;
  };
  materials: Array<{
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
  }>;
  hardware: Array<{
    name: string;
    unit: string;
    unitCost: number;
    active: boolean;
    notes: string | null;
  }>;
  codeEquivalence: Record<string, string>;
  furniture: Array<{
    order: number;
    code: string;
    name: string;
    category: string;
    width: number;
    height: number;
    depth: number;
    depthDeduction: number;
    appliesCountertop: boolean;
    countertopWidthM: number;
    imageUrl: string | null;
    notes: string | null;
    pieces: Array<{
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
    }>;
    hardware: Array<{ name: string; qty: number }>;
  }>;
}

async function main() {
  const seedPath = path.resolve(__dirname, '../prisma/seed-data.json');
  const data: SeedData = JSON.parse(fs.readFileSync(seedPath, 'utf-8'));

  // Mapa inverso: newCode -> [oldCodes...]
  const oldCodesByNew = new Map<string, string[]>();
  for (const [oldCode, newCode] of Object.entries(data.codeEquivalence || {})) {
    const list = oldCodesByNew.get(newCode) ?? [];
    list.push(oldCode);
    oldCodesByNew.set(newCode, list);
  }

  const newCodeSet = new Set(data.furniture.map((f) => f.code));

  const summary = await prisma.$transaction(
    async (tx) => {
      // 1. Materiales
      const matMap = new Map<string, string>();
      for (const m of data.materials) {
        const upserted = await tx.material.upsert({
          where: { name: m.name },
          update: {
            type: m.type,
            costPerM2: m.type === 'TABLERO' ? m.costPerM2 : null,
            costPerMl: m.type === 'CUBIERTA' ? (m.costPerMl ?? 0) : null,
            edgeBandCostMl: m.edgeBandCostMl,
            edgeBandName: m.edgeBandName,
            sheetWidth: m.sheetWidth,
            sheetLength: m.sheetLength,
            sheetCost: m.sheetCost,
            thickness: m.thickness,
            notes: m.notes,
            isMaderado: m.isMaderado,
            active: m.active,
          },
          create: {
            name: m.name,
            type: m.type,
            costPerM2: m.type === 'TABLERO' ? m.costPerM2 : null,
            costPerMl: m.type === 'CUBIERTA' ? (m.costPerMl ?? 0) : null,
            edgeBandCostMl: m.edgeBandCostMl,
            edgeBandName: m.edgeBandName,
            sheetWidth: m.sheetWidth,
            sheetLength: m.sheetLength,
            sheetCost: m.sheetCost,
            thickness: m.thickness,
            notes: m.notes,
            isMaderado: m.isMaderado,
            active: m.active,
          },
        });
        matMap.set(m.name, upserted.id);
      }

      // 2. Herrajes
      const hwMap = new Map<string, string>();
      for (const h of data.hardware) {
        const existingHw = await tx.hardware.findUnique({ where: { name: h.name } });
        if (existingHw) {
          const updated = await tx.hardware.update({
            where: { id: existingHw.id },
            data: {
              unit: h.unit,
              unitCost: h.unitCost,
              notes: h.notes ?? existingHw.notes,
            },
          });
          hwMap.set(h.name, updated.id);
        } else {
          const created = await tx.hardware.create({
            data: {
              name: h.name,
              unit: h.unit,
              unitCost: h.unitCost,
              active: h.active,
              notes: h.notes,
            },
          });
          hwMap.set(h.name, created.id);
        }
      }

      // 3. Settings + FinishProfiles
      const maderadoMat = data.materials.find((m) => m.isMaderado);
      const maderadoId = maderadoMat ? matMap.get(maderadoMat.name) ?? null : null;
      await tx.settings.upsert({
        where: { id: 'default' },
        update: {
          saleFactor: data.settings.saleFactor,
          wasteFactorStandard: data.settings.wasteFactorStandard,
          wasteFactorMaderado: data.settings.wasteFactorMaderado,
          ivaRate: data.settings.ivaRate,
          distributorDiscount: data.settings.distributorDiscount,
          laborPerUnit: data.settings.laborPerUnit,
          countertopMultipleM: data.settings.countertopMultipleM,
          countertopFactor: data.settings.countertopFactor,
          ...(maderadoId ? { maderadoMaterialId: maderadoId } : {}),
        },
        create: {
          id: 'default',
          companyName: data.settings.companyName,
          saleFactor: data.settings.saleFactor,
          wasteFactorStandard: data.settings.wasteFactorStandard,
          wasteFactorMaderado: data.settings.wasteFactorMaderado,
          ivaRate: data.settings.ivaRate,
          distributorDiscount: data.settings.distributorDiscount,
          laborPerUnit: data.settings.laborPerUnit,
          countertopMultipleM: data.settings.countertopMultipleM,
          countertopFactor: data.settings.countertopFactor,
          currency: data.settings.currency,
          maderadoMaterialId: maderadoId,
        },
      });

      await tx.finishProfile.upsert({
        where: { id: 'BLANCO' },
        update: { name: 'Blanco', usePieceMaterials: true, active: true, order: 0 },
        create: { id: 'BLANCO', name: 'Blanco', usePieceMaterials: true, active: true, order: 0 },
      });
      await tx.finishProfile.upsert({
        where: { id: 'MADERADO' },
        update: {
          name: 'Maderado',
          usePieceMaterials: false,
          bodyMaterialId: maderadoId,
          frontMaterialId: maderadoId,
          active: true,
          order: 1,
        },
        create: {
          id: 'MADERADO',
          name: 'Maderado',
          usePieceMaterials: false,
          bodyMaterialId: maderadoId,
          frontMaterialId: maderadoId,
          active: true,
          order: 1,
        },
      });

      // 4. Línea Cocinas
      const cocinas = await tx.furnitureLine.upsert({
        where: { name: 'Cocinas' },
        update: { active: true },
        create: { name: 'Cocinas', order: 0, active: true },
      });

      // 5. Cargar muebles existentes de Cocinas (solo esta línea será reemplazada)
      const existingCocinas = await tx.furniture.findMany({
        where: { lineId: cocinas.id },
        select: { id: true, code: true },
      });
      const existingByCode = new Map(existingCocinas.map((f) => [f.code, f]));
      const touchedIds = new Set<string>();

      let updatedCount = 0;
      let createdCount = 0;

      // Primero liberar códigos viejos solo si hay colisión potencial con otro registro (renombrar temporalmente)
      // En nuestro mapeo los códigos viejos (ALA-*, GAB-*, TAR-*, DES-*, PAN-ALA-*, ZOC-24015) no colisionan con los nuevos,
      // salvo si ya hubiera un registro previo con el nuevo código.
      for (const f of data.furniture) {
        const directMatch = existingByCode.get(f.code);
        const oldCandidates = (oldCodesByNew.get(f.code) ?? [])
          .map((oldC) => existingByCode.get(oldC))
          .filter((x): x is { id: string; code: string } => !!x && !touchedIds.has(x.id));
        const match = directMatch ?? oldCandidates[0] ?? null;

        const pieceCreates = f.pieces.map((p, idx) => ({
          name: p.name,
          code: p.code,
          qty: p.qty,
          length: p.length,
          width: p.width,
          lengthFormula: p.lengthFormula,
          widthFormula: p.widthFormula,
          materialId: matMap.get(p.materialName) ?? null,
          isFront: p.isFront,
          grain: p.grain,
          bandLong1: p.bandLong1,
          bandLong2: p.bandLong2,
          bandShort1: p.bandShort1,
          bandShort2: p.bandShort2,
          order: idx,
        }));

        const hwCreates = f.hardware
          .filter((h) => h.qty > 0 && hwMap.has(h.name))
          .map((h) => ({ hardwareId: hwMap.get(h.name)!, qty: h.qty }));

        if (match) {
          touchedIds.add(match.id);
          await tx.piece.deleteMany({ where: { furnitureId: match.id } });
          await tx.furnitureHardware.deleteMany({ where: { furnitureId: match.id } });
          await tx.furniture.update({
            where: { id: match.id },
            data: {
              code: f.code,
              name: f.name,
              category: f.category,
              lineId: cocinas.id,
              width: f.width,
              height: f.height,
              depth: f.depth,
              depthDeduction: f.depthDeduction,
              appliesCountertop: f.appliesCountertop,
              countertopWidthM: f.countertopWidthM,
              imageUrl: f.imageUrl,
              notes: f.notes,
              order: f.order,
              active: true,
              pieces: { create: pieceCreates },
              hardwareItems: { create: hwCreates },
            },
          });
          updatedCount++;
        } else {
          const created = await tx.furniture.create({
            data: {
              code: f.code,
              name: f.name,
              category: f.category,
              lineId: cocinas.id,
              width: f.width,
              height: f.height,
              depth: f.depth,
              depthDeduction: f.depthDeduction,
              appliesCountertop: f.appliesCountertop,
              countertopWidthM: f.countertopWidthM,
              imageUrl: f.imageUrl,
              notes: f.notes,
              order: f.order,
              active: true,
              pieces: { create: pieceCreates },
              hardwareItems: { create: hwCreates },
            },
          });
          touchedIds.add(created.id);
          createdCount++;
        }
      }

      // 6. Eliminar muebles de Cocinas que ya no están en la tabla nueva
      const toRemove = existingCocinas.filter(
        (f) => !touchedIds.has(f.id) && !newCodeSet.has(f.code)
      );
      const removedCodes: string[] = [];
      for (const rem of toRemove) {
        // Si alguna cotización antigua referenciara este ID, soltar la FK sin borrar la partida
        await tx.quotationItem.updateMany({
          where: { furnitureId: rem.id },
          data: { furnitureId: null },
        });
        await tx.furniture.delete({ where: { id: rem.id } });
        removedCodes.push(rem.code);
      }

      const finalCocinasCount = await tx.furniture.count({ where: { lineId: cocinas.id } });
      const totalPieces = await tx.piece.count({
        where: { furniture: { lineId: cocinas.id } },
      });
      const formulaPieces = await tx.piece.count({
        where: {
          furniture: { lineId: cocinas.id },
          OR: [{ lengthFormula: { not: null } }, { widthFormula: { not: null } }],
        },
      });

      return {
        updatedCount,
        createdCount,
        removedCodes,
        finalCocinasCount,
        totalPieces,
        formulaPieces,
      };
    },
    { timeout: 30000 }
  );

  console.log('Sincronización de Cocinas completada:', JSON.stringify(summary, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
