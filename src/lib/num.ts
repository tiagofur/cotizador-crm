/* Limpia artefactos de precisión flotante de SQLite (ej. 6.699999809265137 → 6.7) */
export function flt(n: unknown, decimals = 6): number {
  const v = typeof n === 'number' ? n : Number(n);
  if (!isFinite(v)) return 0;
  return Number(v.toFixed(decimals));
}

/** Redondea los campos numéricos de un objeto usando la lista de llaves dada */
export function sanitizeNums<T extends Record<string, unknown>>(obj: T, keys: string[], decimals = 6): T {
  const out = { ...obj } as Record<string, unknown>;
  for (const k of keys) {
    if (out[k] !== null && out[k] !== undefined && typeof out[k] === 'number') {
      out[k] = flt(out[k] as number, decimals);
    }
  }
  return out as T;
}

/** Redondea un importe a centavos (mitad hacia arriba). El pequeño ajuste evita que valores como
 *  1.005, guardados en binario como 1.00499…, bajen a 1.00 */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100 + (n >= 0 ? 1e-7 : -1e-7)) / 100;
}
