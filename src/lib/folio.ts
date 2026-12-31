/* Formato de folios PREFIJO-AAAA-NNNN (puro). El consecutivo reinicia cada año. */

export function formatFolio(prefix: string, year: number, n: number): string {
  return `${prefix}-${year}-${String(n).padStart(4, '0')}`;
}

/** Consecutivo de un folio del prefijo y año indicados; null si es de otro prefijo/año o no tiene el formato. */
export function folioNumber(folio: string, prefix: string, year: number): number | null {
  const head = `${prefix}-${year}-`;
  if (!folio.startsWith(head)) return null;
  const rest = folio.slice(head.length);
  if (!/^\d+$/.test(rest)) return null;
  return Number(rest);
}

/** Mayor consecutivo ya usado en ese año (0 si no hay). Numérico: COT-2026-10000 > COT-2026-9999. */
export function maxFolioNumber(folios: (string | null)[], prefix: string, year: number): number {
  let max = 0;
  for (const f of folios) {
    if (!f) continue;
    const n = folioNumber(f, prefix, year);
    if (n !== null && n > max) max = n;
  }
  return max;
}
