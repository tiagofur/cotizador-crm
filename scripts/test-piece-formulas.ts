/* Verificación determinística del motor de fórmulas paramétricas y del catálogo Cocinas (54 módulos) */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import {
  DEFAULT_THICKNESS_MM,
  evaluateFormula,
  normalizeFormula,
  parseMaterialThicknessMm,
  resolvePieceDimensions,
} from '../src/lib/piece-formulas';
import { effectiveCostPerM2, furnitureCost, furniturePrice, type FurnitureLike } from '../src/lib/pricing';

const prisma = new PrismaClient();

const ctxBase = { width: 600, height: 790, depth: 600, depthDeduction: 20, thicknessMm: 15.5 };

// 1. Parser edge cases
console.log('1) Probando parser de fórmulas...');
assert.equal(parseMaterialThicknessMm('15.5mm'), 15.5);
assert.equal(parseMaterialThicknessMm('16 mm'), 16);
assert.equal(parseMaterialThicknessMm('18,5mm'), 18.5);
assert.equal(parseMaterialThicknessMm(null), DEFAULT_THICKNESS_MM);
assert.equal(parseMaterialThicknessMm(''), DEFAULT_THICKNESS_MM);
assert.equal(parseMaterialThicknessMm('invalido'), DEFAULT_THICKNESS_MM);

assert.equal(normalizeFormula('  = X - 2*E  '), 'X - 2*E');
assert.equal(normalizeFormula('   '), null);
assert.equal(normalizeFormula(null), null);

const eq = (expr: string, expected: number, ctx = ctxBase) => {
  const r = evaluateFormula(expr, ctx);
  assert.equal(r.ok, true, `Esperaba ok para "${expr}", obtuve: ${!r.ok ? r.error : ''}`);
  if (r.ok) assert.ok(Math.abs(r.value - expected) < 0.01, `"${expr}" => ${r.value}, esperaba ${expected}`);
};
eq('X - 2*E', 569);
eq('ancho - 2 * espesor', 569);
eq('Y - 2*E', 759);
eq('alto - 3', 787);
eq('Z', 580);
eq('fondo_p - 90', 490);
eq('D - 1', 599);
eq('fondo - 1', 599);
eq('(X - 6) / 2', 297);
eq('X / 2 - 4', 296);
eq('((Y - 3) + 3) / 2', 395);
eq('X - (-10)', 610);
eq('=X - 2.5*E', 561.3);
eq('Z', 0 + 100, { ...ctxBase, depth: 100, depthDeduction: 0 });

const fail = (expr: string, ctx = ctxBase) => {
  const r = evaluateFormula(expr, ctx);
  assert.equal(r.ok, false, `Esperaba error para "${expr}", obtuve ok=${r.ok ? r.value : ''}`);
};
fail('');
fail('   ');
fail('X / 0');
fail('X / (10 - 10)');
fail('FOO + 1');
fail('(X + 10');
fail('X + )');
fail('X - 9999');
fail('0');
fail('1.2.3 + X');
fail('X ** 2');
fail('alert(1)');
console.log('   OK parser');

async function main() {
  // 2. Validar prisma/seed-data.json
  console.log('2) Probando seed-data.json...');
  const seed = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../prisma/seed-data.json'), 'utf-8'));
  assert.equal(seed.furniture.length, 54, 'seed-data debe tener 54 muebles');
  assert.equal(seed.settings.saleFactor, 7.5);
  assert.equal(seed.settings.wasteFactorStandard, 1.08);
  assert.equal(seed.settings.wasteFactorMaderado, 1.08);

  const seedMatThick = new Map<string, number>(
    seed.materials.map((m: { name: string; thickness: string | null }) => [m.name, parseMaterialThicknessMm(m.thickness)])
  );
  for (const f of seed.furniture) {
    assert.ok(f.imageUrl, `${f.code} sin imageUrl`);
    for (const h of f.hardware) {
      assert.ok(h.qty > 0, `${f.code} tiene herraje con qty <= 0: ${h.name}`);
    }
    for (const p of f.pieces) {
      const ctx = {
        width: f.width,
        height: f.height,
        depth: f.depth,
        depthDeduction: f.depthDeduction ?? 0,
        thicknessMm: seedMatThick.get(p.materialName) ?? DEFAULT_THICKNESS_MM,
      };
      const res = resolvePieceDimensions(p, ctx);
      assert.equal(res.lengthError, undefined, `seed ${f.code}/${p.name} lengthError: ${res.lengthError}`);
      assert.equal(res.widthError, undefined, `seed ${f.code}/${p.name} widthError: ${res.widthError}`);
      assert.ok(Math.abs(res.length - p.length) <= 0.1, `seed ${f.code}/${p.name} length mismatch`);
      assert.ok(Math.abs(res.width - p.width) <= 0.1, `seed ${f.code}/${p.name} width mismatch`);
    }
  }
  console.log('   OK seed-data.json');

  // 3. Validar db/custom.db
  console.log('3) Probando db/custom.db...');
  const settings = await prisma.settings.findUniqueOrThrow({ where: { id: 'default' } });
  assert.equal(settings.saleFactor, 7.5);
  assert.equal(settings.wasteFactorStandard, 1.08);
  assert.equal(settings.wasteFactorMaderado, 1.08);

  const arauco = await prisma.material.findUniqueOrThrow({ where: { name: 'ARAUCO BLANCO' } });
  const vesto = await prisma.material.findUniqueOrThrow({ where: { name: 'VESTO NOUGAT' } });
  assert.equal(arauco.thickness, '15.5mm');
  assert.equal(vesto.thickness, '15.5mm');
  const araucoEff = effectiveCostPerM2(arauco, settings.wasteFactorStandard, settings.wasteFactorMaderado);
  const vestoEff = effectiveCostPerM2(vesto, settings.wasteFactorStandard, settings.wasteFactorMaderado);
  assert.ok(Math.abs(araucoEff - 239.8426) < 0.01, `ARAUCO eff cost=${araucoEff}`);
  assert.ok(Math.abs(vestoEff - 332.8525) < 0.01, `VESTO eff cost=${vestoEff}`);

  const cocinas = await prisma.furnitureLine.findUniqueOrThrow({ where: { name: 'Cocinas' } });
  const dbFurniture = await prisma.furniture.findMany({
    where: { lineId: cocinas.id },
    include: {
      pieces: { include: { material: true }, orderBy: { order: 'asc' } },
      hardwareItems: { include: { hardware: true } },
    },
  });
  assert.equal(dbFurniture.length, 54, `Esperaba 54 muebles en Cocinas, encontré ${dbFurniture.length}`);

  const byCode = new Map(dbFurniture.map((f) => [f.code, f]));
  for (const f of dbFurniture) {
    assert.ok(f.imageUrl, `DB ${f.code} sin imageUrl`);
    assert.equal(f.active, true, `DB ${f.code} debe estar activo`);
    for (const hi of f.hardwareItems) {
      assert.ok(hi.qty > 0, `DB ${f.code} herraje qty<=0: ${hi.hardware.name}`);
    }
    for (const p of f.pieces) {
      const ctx = {
        width: f.width,
        height: f.height,
        depth: f.depth,
        depthDeduction: f.depthDeduction,
        thicknessMm: parseMaterialThicknessMm(p.material?.thickness),
      };
      const res = resolvePieceDimensions(p, ctx);
      assert.equal(res.lengthError, undefined, `DB ${f.code}/${p.name} lengthError: ${res.lengthError}`);
      assert.equal(res.widthError, undefined, `DB ${f.code}/${p.name} widthError: ${res.widthError}`);
      assert.ok(Math.abs(res.length - p.length) <= 0.1, `DB ${f.code}/${p.name} length mismatch`);
      assert.ok(Math.abs(res.width - p.width) <= 0.1, `DB ${f.code}/${p.name} width mismatch`);
    }
  }

  // Asegurar que los 3 eliminados ya no existen y los códigos corregidos sí
  for (const gone of ['DES-HOR-3CA-6021058', 'DES-HOR-3CA-7021058', 'PAN-DES-21061', 'G1P-4079', 'B3C4079', 'BCP-7072', 'BCP-8072', 'BCP-9072']) {
    assert.equal(byCode.has(gone), false, `El código ${gone} no debería existir en Cocinas`);
  }
  for (const present of ['B1P-4079', 'B3C-4079', 'BCP-7079', 'BCP-8079', 'BCP-9079']) {
    assert.equal(byCode.has(present), true, `Falta el código corregido ${present}`);
  }

  // Aserciones específicas de correcciones
  const bt1p = byCode.get('BT1P-6079')!;
  const bt1pDoor = bt1p.pieces.find((p) => p.name === 'Puerta Gabinete')!;
  assert.equal(bt1pDoor.length, 787);
  assert.equal(bt1pDoor.width, 597);

  const hor80 = byCode.get('HOR-80121')!;
  const hor80Base = hor80.pieces.find((p) => p.name === 'Base Despensa')!;
  const hor80Door = hor80.pieces.find((p) => p.name === 'Puerta Alacena Der')!;
  assert.equal(hor80Base.length, 769);
  assert.equal(hor80Door.width, 397);

  const hor60 = byCode.get('HOR-60121')!;
  assert.ok(hor60.pieces.some((p) => p.name === 'Manguete'));
  assert.ok(hor60.hardwareItems.some((h) => h.hardware.name === 'Soporte de Entrepaño' && h.qty === 4));

  const bcp40 = byCode.get('BCP-4079')!;
  assert.equal(bcp40.pieces.find((p) => p.name === 'Puerta Gabinete')!.length, 607);
  assert.equal(bcp40.pieces.find((p) => p.name === 'Lateral Derecho Cajón')!.width, 100);
  assert.equal(bcp40.pieces.find((p) => p.name === 'Lateral Derecho')!.width, 580);

  const bcp70 = byCode.get('BCP-7079')!;
  assert.equal(bcp70.height, 790);
  assert.equal(bcp70.pieces.find((p) => p.name === 'Puerta Gabinete')!.length, 607);
  assert.equal(bcp70.pieces.find((p) => p.name === 'Puerta Gabinete')!.width, 346);
  assert.equal(bcp70.hardwareItems.find((h) => h.hardware.name === 'Bisagra Cierre Lento')!.qty, 4);
  assert.equal(bcp70.hardwareItems.find((h) => h.hardware.name === 'Jaladera Acero Inox')!.qty, 3);

  const b3c40 = byCode.get('B3C-4079')!;
  const fInf = b3c40.pieces.find((p) => p.name === 'Frente Inferior Alta')!.width;
  const fCen = b3c40.pieces.find((p) => p.name === 'Frente Central Baja')!.width;
  const fSup = b3c40.pieces.find((p) => p.name === 'Frente Superior Baja')!.width;
  assert.equal(fInf, 426);
  assert.equal(fInf + fCen + fSup, 778);

  const ani = byCode.get('ANI-3069')!;
  assert.equal(ani.depthDeduction, 0);
  assert.equal(ani.pieces.find((p) => p.name === 'Lateral Derecho')!.width, 350);
  assert.equal(ani.pieces.find((p) => p.name === 'Entrepano Alacena')!.width, 320);

  const ami = byCode.get('AMI-5035')!;
  assert.equal(ami.depthDeduction, 0);
  assert.equal(ami.pieces.find((p) => p.name === 'Lateral Derecho')!.width, 350);
  assert.equal(ami.pieces.find((p) => p.name === 'Base Alacena')!.width, 410);

  const bec = byCode.get('BEC-10579')!;
  assert.equal(bec.pieces.find((p) => p.name === 'Manguete Techo Frontal')!.width, 120);
  assert.ok(bec.hardwareItems.some((h) => h.hardware.name === 'Bisagra Cierre Lento' && h.qty === 2));

  const aec = byCode.get('AEC-6569')!;
  assert.equal(aec.pieces.find((p) => p.name === 'Tapa Ciega')!.width, 349);

  const a2p = byCode.get('A2P-9069')!;
  assert.equal(a2p.pieces.find((p) => p.name === 'Puerta Der Alacena')!.length, 687);

  const d2p = byCode.get('D2P-80121')!;
  assert.equal(d2p.pieces.find((p) => p.name === 'Entrepano Despensa')!.width, 510);

  // Verificar que todas las FKs de QuotationItem siguen intactas
  const qItems = await prisma.quotationItem.findMany({ select: { id: true, furnitureId: true, code: true } });
  const orphaned = qItems.filter((qi) => qi.furnitureId !== null && !dbFurniture.some((f) => f.id === qi.furnitureId));
  assert.equal(orphaned.length, 0, `Hay QuotationItems huérfanos: ${JSON.stringify(orphaned)}`);
  console.log(`   OK db/custom.db (54 muebles, ${qItems.length} partidas de cotización preservadas)`);

  // 4. Pruebas de redimensionado dinámico + cambio de espesor + recálculo de precio
  console.log('4) Probando redimensionado dinámico y recálculo de costos...');
  function resizedLike(code: string, patch: { width?: number; height?: number; depth?: number; depthDeduction?: number; thicknessMm?: number }): FurnitureLike {
    const f = byCode.get(code)!;
    const width = patch.width ?? f.width;
    const height = patch.height ?? f.height;
    const depth = patch.depth ?? f.depth;
    const depthDeduction = patch.depthDeduction ?? f.depthDeduction;
    const pieces = f.pieces.map((p) => {
      const ctx = {
        width,
        height,
        depth,
        depthDeduction,
        thicknessMm: patch.thicknessMm ?? parseMaterialThicknessMm(p.material?.thickness),
      };
      const dim = resolvePieceDimensions(p, ctx);
      assert.equal(dim.lengthError, undefined);
      assert.equal(dim.widthError, undefined);
      return {
        ...p,
        length: dim.length,
        width: dim.width,
        material: p.material
          ? {
              ...p.material,
              costPerM2: effectiveCostPerM2(p.material, settings.wasteFactorStandard, settings.wasteFactorMaderado),
            }
          : null,
      };
    });
    return { ...f, width, height, depth, depthDeduction, pieces };
  }

  // A1P-4069: 400 -> 500
  const a1pOrig = resizedLike('A1P-4069', {});
  const a1pBig = resizedLike('A1P-4069', { width: 500 });
  assert.equal(a1pBig.pieces.find((p) => p.name === 'Base Alacena')!.length, 469);
  assert.equal(a1pBig.pieces.find((p) => p.name === 'Puerta Alacena')!.width, 497);
  assert.ok(furnitureCost(a1pBig, null) > furnitureCost(a1pOrig, null));
  assert.ok(furniturePrice(a1pBig, null, settings) > furniturePrice(a1pOrig, null, settings));

  // BCP-7079: 700 -> 800, 790 -> 850
  const bcpResized = resizedLike('BCP-7079', { width: 800, height: 850 });
  assert.equal(bcpResized.pieces.find((p) => p.name === 'Puerta Gabinete')!.length, 667);
  assert.equal(bcpResized.pieces.find((p) => p.name === 'Puerta Gabinete')!.width, 396);
  assert.equal(bcpResized.pieces.find((p) => p.name === 'Lateral Derecho')!.length, 850);

  // B3C-4079: 790 -> 820
  const b3cResized = resizedLike('B3C-4079', { height: 820 });
  assert.equal(b3cResized.pieces.find((p) => p.name === 'Frente Inferior Alta')!.width, 456);

  // HOR-80121: 800 -> 900
  const horResized = resizedLike('HOR-80121', { width: 900 });
  assert.equal(horResized.pieces.find((p) => p.name === 'Base Despensa')!.length, 869);
  assert.equal(horResized.pieces.find((p) => p.name === 'Puerta Alacena Der')!.width, 447);

  // Espesor 15.5 -> 18mm en A1P-4069
  const a1p18 = resizedLike('A1P-4069', { thicknessMm: 18 });
  assert.equal(a1p18.pieces.find((p) => p.name === 'Base Alacena')!.length, 364);
  assert.equal(a1p18.pieces.find((p) => p.name === 'Respaldo Alacena')!.length, 654);

  console.log('   OK redimensionado dinámico y costos');
  console.log('\n✅ TODAS LAS PRUEBAS PASARON.');
}

main()
  .catch((e) => {
    console.error('❌ FALLÓ LA VERIFICACIÓN:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
