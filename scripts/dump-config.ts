/* Full dump of config + cubiertas + muebles sheets, plus distinct hardware names */
import fs from 'fs';
import { readXlsx } from '../src/lib/server/xlsx';

const path = '/home/z/my-project/upload/Cotizador_Muebles_Auditado.xlsx';
const wb = readXlsx(fs.readFileSync(path));

function dumpSheet(name: string, maxCol = 14) {
  const ws = wb.sheets[name];
  const rows = (ws?.rows ?? []).filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
  console.log(`\n===== ${name} (${rows.length} rows) =====`);
  rows.forEach((row, r) => {
    const cells = row.slice(0, maxCol).map((c) => (c === null ? '' : String(c).slice(0, 38)));
    console.log(`R${r}: ${cells.join(' | ')}`);
  });
}

dumpSheet('⚙️ Configuración Costos');
dumpSheet('🧱 Cubiertas');
dumpSheet('MUEBLES', 5);

// Distinct hardware names in despieces
for (const sn of ['📋 Explosión y Despiece Bla', '📋 Explosión y Despiece Mad']) {
  const ws = wb.sheets[sn];
  const rows = (ws?.rows ?? []).filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
  const hw = new Set<string>();
  for (const row of rows) {
    if (row[4] === 'HERRAJE') hw.add(String(row[3]));
  }
  console.log(`\nHardware names in ${sn}:`, [...hw].join(' ;; '));
}
