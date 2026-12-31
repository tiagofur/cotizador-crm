/* ============================================================
 * Generador CSV del listado de piezas de maquila
 * Compartido entre servidor (API /pieces-csv) y cliente
 * (descarga rápida antes de guardar en MaquilaTab).
 * ============================================================ */

import { pieceBandMl } from './maquila-pricing';

export interface MaquilaCsvPieceLike {
  name: string;
  qty: number;
  length: number;
  width: number;
  materialName?: string | null;
  thickness?: string | null;
  grain?: boolean;
  bandL1?: boolean;
  bandL2?: boolean;
  bandA1?: boolean;
  bandA2?: boolean;
  notes?: string | null;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const boolLabel = (v?: boolean) => (v ? 'SI' : 'NO');

const HEADER = [
  'Pieza',
  'Cantidad',
  'Largo mm',
  'Ancho mm',
  'Material',
  'Espesor',
  'Veta',
  'Canto L1',
  'Canto L2',
  'Canto A1',
  'Canto A2',
  'Cintilla ml',
  'Notas',
];

/** Construye un CSV UTF-8 (con BOM para Excel) con el listado de piezas de maquila */
export function buildMaquilaPiecesCsv(pieces: MaquilaCsvPieceLike[]): string {
  const rows: string[] = [HEADER.map(csvCell).join(',')];

  for (const p of pieces) {
    const qty = Math.max(0, Math.round(p.qty || 0));
    const length = Math.max(0, p.length || 0);
    const width = Math.max(0, p.width || 0);
    const bandMl = pieceBandMl({
      qty,
      length,
      width,
      bandL1: p.bandL1,
      bandL2: p.bandL2,
      bandA1: p.bandA1,
      bandA2: p.bandA2,
    });
    rows.push(
      [
        p.name,
        qty,
        length,
        width,
        p.materialName ?? '',
        p.thickness ?? '',
        boolLabel(p.grain),
        boolLabel(p.bandL1),
        boolLabel(p.bandL2),
        boolLabel(p.bandA1),
        boolLabel(p.bandA2),
        bandMl.toFixed(2),
        p.notes ?? '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
