/* E2E (puro, sin BD) de fechas de negocio y formato de folios. Correr también con TZ=UTC. */
import { businessParts, businessInstant, parseBusinessDate, isDateOnlyInstant } from '../src/lib/business-time';
import { formatFolio, folioNumber, maxFolioNumber } from '../src/lib/folio';

let fails = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
  if (!ok) fails++;
}

// El año cambia a medianoche de México (UTC-6, sin horario de verano desde 2022)
check('2027-01-01T01:00Z sigue en 2026', businessParts(new Date('2027-01-01T01:00:00Z')).year === 2026);
check('2027-01-01T05:59Z sigue en 2026', businessParts(new Date('2027-01-01T05:59:59Z')).year === 2026);
check('2027-01-01T06:00Z ya es 2027', businessParts(new Date('2027-01-01T06:00:00Z')).year === 2027);
check('hora de México', businessParts(new Date('2026-06-15T18:30:00Z')).hour === 12);

check('businessInstant medianoche', businessInstant(2027, 1, 1).toISOString() === '2027-01-01T06:00:00.000Z');
check('businessInstant mes 0 = dic anterior', businessInstant(2027, 0, 31, 12).toISOString() === '2026-12-31T18:00:00.000Z');

check('parse fecha sola = mediodía UTC', parseBusinessDate('2026-03-05')?.toISOString() === '2026-03-05T12:00:00.000Z');
check('parse fecha inexistente', parseBusinessDate('2026-02-30') === null);
check('parse hora de México', parseBusinessDate('2026-03-05T08:00')?.toISOString() === '2026-03-05T14:00:00.000Z');
check('parse con zona', parseBusinessDate('2026-03-05T08:00:00Z')?.toISOString() === '2026-03-05T08:00:00.000Z');
check('parse basura', parseBusinessDate('mañana') === null);
check('medianoche UTC es solo fecha', isDateOnlyInstant(new Date('2026-03-05T00:00:00Z')));

check('formatFolio', formatFolio('COT', 2026, 7) === 'COT-2026-0007');
check('folioNumber', folioNumber('COT-2026-0042', 'COT', 2026) === 42);
check('folioNumber otro año', folioNumber('COT-2025-0042', 'COT', 2026) === null);
check('maxFolioNumber numérico', maxFolioNumber(['COT-2026-9999', 'COT-2026-10000', null, 'X'], 'COT', 2026) === 10000);

if (fails) {
  console.error(`${fails} fallos`);
  process.exit(1);
}
console.log('Todo OK');
