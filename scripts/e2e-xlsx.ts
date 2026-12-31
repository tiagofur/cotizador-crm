/* E2E: escritor y lector XLSX ligero basado en fflate (#62).
   Prueba ida/vuelta con múltiples hojas, acentos, caracteres XML especiales,
   números, booleanos, freeze pane, anchos, dataValidation, CSV y rutas /api/maquila/excel.
   Ejecutar contra SQLite temporal con catálogo sembrado:
     DATABASE_URL=file:/tmp/ci-xlsx.db bun scripts/e2e-xlsx.ts */
import { NextRequest } from 'next/server';
import { strFromU8, unzipSync } from 'fflate';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { buildXlsx, colToIndex, indexToCol, readXlsx } from '@/lib/server/xlsx';
import { GET as getMaquilaTemplate, POST as importMaquilaExcel } from '@/app/api/maquila/excel/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una base temporal (DATABASE_URL=file:/tmp/copia.db)');
  process.exit(2);
}

let passed = 0;
let failures = 0;

function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  // 1) Column conversion helpers
  check(indexToCol(0) === 'A' && indexToCol(25) === 'Z' && indexToCol(26) === 'AA', 'indexToCol A/Z/AA');
  check(colToIndex('A') === 0 && colToIndex('Z') === 25 && colToIndex('AA') === 26, 'colToIndex A/Z/AA');

  // 2) Multi-sheet round-trip with accents, XML chars, numbers, booleans, nulls, validations
  const bytes = buildXlsx([
    {
      name: 'Resumen & Ventas / 2026',
      rows: [
        ['Concepto', 'Valor', 'Activo', 'Notas'],
        ['Cocina "Ámbar" <Norte>', 12345.67, true, "O'Brien & Co."],
        ['Maquila vacía', 0, false, null],
      ],
      widths: [30, 14, 10, 24],
      freezeHeader: true,
      headerStyle: 'brand',
      dataValidations: [
        {
          sqref: 'A2:A10',
          formula1: 'Lista!$A$2:$A$5',
          errorTitle: 'Inválido',
          error: 'Elige una opción válida',
        },
      ],
    },
    {
      name: 'Lista',
      rows: [['Opción'], ['Blanco'], ['Maderado']],
      headerStyle: 'default',
    },
  ]);

  check(bytes[0] === 0x50 && bytes[1] === 0x4b, 'buildXlsx produce un archivo ZIP válido (PK header)');

  const unzipped = unzipSync(bytes);
  const ws1Xml = strFromU8(unzipped['xl/worksheets/sheet1.xml']);
  check(ws1Xml.includes('<dataValidation') && ws1Xml.includes('sqref="A2:A10"'), 'XML incluye dataValidation');
  check(ws1Xml.includes('state="frozen"'), 'XML incluye pane congelado');
  check(ws1Xml.includes('customWidth="1"'), 'XML incluye anchos de columna');

  const parsed = readXlsx(bytes);
  check(parsed.sheetNames.length === 2, 'readXlsx lee las 2 hojas', parsed.sheetNames.join(','));
  const s1 = parsed.sheets[parsed.sheetNames[0]];
  check(s1.rows[1][0] === 'Cocina "Ámbar" <Norte>', 'round-trip preserva acentos y caracteres XML especiales');
  check(s1.rows[1][1] === 12345.67, 'round-trip preserva números decimales');
  check(s1.rows[1][2] === true && s1.rows[2][2] === false, 'round-trip preserva booleanos');
  check(s1.rows[1][3] === "O'Brien & Co.", 'round-trip preserva apóstrofo y ampersand');
  check(s1.rows[2][1] === 0 && (s1.rows[2][3] ?? null) === null, 'round-trip preserva cero y null');

  // 3) CSV fallback
  const csv = '\uFEFFNombre;Cantidad;Notas\r\n"Puerta; Alta";2;"Con ""comillas"""\r\n';
  const csvWb = readXlsx(Buffer.from(csv, 'utf8'));
  check(csvWb.sheetNames[0] === 'CSV', 'readXlsx detecta CSV');
  check(csvWb.sheets.CSV.rows[1][0] === 'Puerta; Alta' && csvWb.sheets.CSV.rows[1][2] === 'Con "comillas"', 'CSV RFC-4180 con punto y coma y comillas escapadas');

  // 4) /api/maquila/excel GET (template) & POST (import)
  const stamp = Date.now();
  const passwordHash = await hashPassword('ClaveSegura123!');
  const admin = await db.user.create({
    data: {
      name: 'ZZ-XLSX Admin',
      email: `zz-xlsx-${stamp}@test.local`,
      passwordHash,
      role: 'ADMIN',
    },
  });
  const mat = await db.material.create({
    data: {
      name: `ZZ-XLSX Tablero ${stamp}`,
      type: 'TABLERO',
      active: true,
      sheetWidth: 1830,
      sheetLength: 2440,
      sheetCost: 950,
    },
  });
  const token = await createSession({ id: admin.id, role: 'ADMIN', passwordHash });
  const cookie = `nahu_session=${token}`;

  try {
    const tplRes = await getMaquilaTemplate(
      new NextRequest('http://localhost:3000/api/maquila/excel', {
        method: 'GET',
        headers: { cookie },
      })
    );
    check(tplRes.status === 200, 'GET /api/maquila/excel responde 200');
    const tplBytes = new Uint8Array(await tplRes.arrayBuffer());
    const tplWb = readXlsx(tplBytes);
    check(
      tplWb.sheetNames.join(',') === 'Piezas,Instrucciones,Materiales',
      'plantilla de maquila trae Piezas, Instrucciones y Materiales',
      tplWb.sheetNames.join(',')
    );
    const tplZip = unzipSync(tplBytes);
    const piezasXml = strFromU8(tplZip['xl/worksheets/sheet1.xml']);
    check(
      piezasXml.includes('<dataValidation') && piezasXml.includes('sqref="E2:E500"'),
      'plantilla de maquila incluye lista desplegable de materiales (E2:E500)'
    );

    // Import an xlsx built with buildXlsx
    const uploadBytes = buildXlsx([
      {
        name: 'Piezas',
        rows: [
          ['Nombre', 'Cantidad', 'Largo (mm)', 'Ancho (mm)', 'Material', 'Veta', 'Canto L1', 'Canto L2', 'Canto A1', 'Canto A2', 'Notas'],
          ['Costado', 2, 720, 580, mat.name, 'SI', 'SI', 'NO', 'NO', 'NO', 'Prueba fflate'],
        ],
      },
    ]);
    const form = new FormData();
    form.append(
      'file',
      new File([new Uint8Array(uploadBytes)], 'test.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
    );
    const impRes = await importMaquilaExcel(
      new NextRequest('http://localhost:3000/api/maquila/excel', {
        method: 'POST',
        headers: { cookie },
        body: form,
      })
    );
    const impJson = (await impRes.json().catch(() => ({}))) as { pieces?: Array<{ name: string; qty: number; materialId: string; grain: boolean; bandL1: boolean }> };
    check(
      impRes.status === 200 &&
        impJson.pieces?.length === 1 &&
        impJson.pieces[0].name === 'Costado' &&
        impJson.pieces[0].materialId === mat.id &&
        impJson.pieces[0].grain === true &&
        impJson.pieces[0].bandL1 === true,
      'POST /api/maquila/excel importa correctamente un archivo creado con buildXlsx'
    );
  } finally {
    await db.session.deleteMany({ where: { userId: admin.id } });
    await db.user.deleteMany({ where: { id: admin.id } });
    await db.material.deleteMany({ where: { id: mat.id } });
  }

  console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
  process.exit(failures > 0 ? 1 : 0);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
