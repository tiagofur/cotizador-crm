/* Dump Excel structure: sheet names, dimensions, and first rows of each sheet */
import fs from 'fs';
import { indexToCol, readXlsx } from '../src/lib/server/xlsx';

const path = '/home/z/my-project/upload/Cotizador_Muebles_Auditado.xlsx';
const wb = readXlsx(fs.readFileSync(path));

console.log('=== SHEETS ===');
for (const name of wb.sheetNames) {
  const ws = wb.sheets[name];
  const ref = ws.maxRow > 0 ? `A1:${indexToCol(Math.max(0, ws.maxCol - 1))}${ws.maxRow}` : 'EMPTY';
  console.log(`- "${name}" range=${ref}`);
}

// Dump a compact preview of each sheet (first 12 rows, all cols)
for (const name of wb.sheetNames) {
  const ws = wb.sheets[name];
  console.log(`\n===== SHEET: ${name} =====`);
  const rows = ws.rows.filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
  const maxRows = Math.min(rows.length, 14);
  for (let r = 0; r < maxRows; r++) {
    const row = rows[r];
    if (!row) continue;
    const cells = row.slice(0, 16).map((c) => (c === null ? '' : String(c).slice(0, 24)));
    console.log(`R${r}: ${cells.join(' | ')}`);
  }
  console.log(`... total rows (non-blank): ${rows.length}`);
}
