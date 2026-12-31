/* Verify piece parsing against TOTALES rows in the despiece sheets */
import fs from 'fs';
import { readXlsx } from '../src/lib/server/xlsx';

const wb = readXlsx(fs.readFileSync('/home/z/my-project/upload/Cotizador_Muebles_Auditado.xlsx'));
const rows = (wb.sheets['📋 Explosión y Despiece Bla']?.rows ?? []).filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));

// Find TOTALES rows and show their columns
let shown = 0;
for (let i = 0; i < rows.length && shown < 3; i++) {
  const c0 = String(rows[i][0] ?? '');
  if (c0.startsWith('TOTAL')) {
    console.log(`R${i}:`, rows[i].slice(0, 17).map((c) => (c === null ? '' : String(c).slice(0, 14))).join(' | '));
    shown++;
  }
}
// Show header rows around a TOTALES to see next module title
for (let i = 0; i < rows.length; i++) {
  const c0 = String(rows[i][0] ?? '');
  if (c0.startsWith('TOTAL')) {
    console.log('context after:', rows.slice(i, i + 3).map((r) => String(r[0] ?? '').slice(0, 40)));
    break;
  }
}
