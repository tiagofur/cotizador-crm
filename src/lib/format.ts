/* Utilidades de formato */

const _currency = new Intl.NumberFormat('es-MX', {
  style: 'currency',
  currency: 'MXN',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const _number2 = new Intl.NumberFormat('es-MX', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function money(n: number | null | undefined): string {
  return _currency.format(n || 0);
}

export function num2(n: number | null | undefined): string {
  return _number2.format(n || 0);
}

export function num(n: number | null | undefined, decimals = 2): string {
  if (n === null || n === undefined || isNaN(n)) return '0';
  return n.toLocaleString('es-MX', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function formatDate(iso: string | Date): string {
  // Una fecha sin hora (yyyy-MM-dd) es ese día local. Tomada como UTC se vería un día antes
  // en México, donde el reloj va detrás de UTC.
  const d =
    typeof iso === 'string' ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso) : iso;
  return d.toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** yyyy-MM-dd de una fecha guardada, según el reloj del usuario: un input type="date" siempre
 *  trabaja en hora local, así que nunca se recorta la parte de UTC (saldría un día antes/según la zona). */
export function toDateInput(iso: string | Date | null | undefined): string {
  if (!iso) return '';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Instante absoluto (ISO) de una fecha yyyy-MM-dd a la hora local indicada (medianoche si se omite).
 *  Se envía como instante para que el servidor lo guarde igual esté en la zona horaria que esté. */
export function dateInputToIso(date: string, time = '00:00:00'): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const d = new Date(`${date}T${time}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function dims(w: number, h: number, d: number): string {
  return `${w} × ${h} × ${d} mm`;
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}
