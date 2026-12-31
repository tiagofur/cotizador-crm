/* E2E de folios atómicos contra una BD temporal (usar DATABASE_URL=file:/tmp/...). */
import { db } from '../src/lib/db';
import { nextSequentialFolio, type FolioSource } from '../src/lib/server/folios';
import { nextFolio, nextOrderCode } from '../src/lib/server/queries';

if (!process.env.DATABASE_URL?.startsWith('file:/tmp/')) {
  console.error('Usa una BD temporal: DATABASE_URL=file:/tmp/xxx.db');
  process.exit(1);
}

let fails = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
  if (!ok) fails++;
}

const source = (prefix: string): FolioSource => ({
  usedInYear: async (head) => (await db.quotation.findMany({ where: { folio: { startsWith: head } }, select: { folio: true } })).map((r) => r.folio),
  taken: async (folio) => !!(await db.quotation.findUnique({ where: { folio }, select: { id: true } })),
});

async function mk(folio: string) {
  return db.quotation.create({ data: { folio, clientName: 'ZZ-E2E folios', status: 'BORRADOR' }  });
}

async function main() {
  try {
    // 1. Concurrencia: 30 altas en paralelo, todas distintas
    const folios = await Promise.all(Array.from({ length: 30 }, () => nextFolio()));
    check('30 folios en paralelo sin repetir', new Set(folios).size === 30);
    const nums = folios.map((f) => Number(f.split('-')[2])).sort((a, b) => a - b);
    check('consecutivos', nums[29] - nums[0] === 29);

    // 2. Arranque desde el máximo existente (año ficticio 2031, con huecos)
    const now = new Date('2031-05-10T18:00:00Z');
    await mk('COT-2031-0005');
    await mk('COT-2031-0003');
    const f1 = await nextSequentialFolio('COT', source('COT'), now);
    check('arranca en el máximo+1', f1 === 'COT-2031-0006');

    // 3. Borrar un borrador intermedio no reutiliza su número
    const q = await mk(f1);
    const f2 = await nextSequentialFolio('COT', source('COT'), now);
    await db.quotation.delete({ where: { id: q.id } });
    const f3 = await nextSequentialFolio('COT', source('COT'), now);
    check('consecutivo tras crear', f2 === 'COT-2031-0007');
    check('borrar no reutiliza', f3 === 'COT-2031-0008');

    // 4. Cambio de año a medianoche de México
    const dic = await nextSequentialFolio('COT', source('COT'), new Date('2032-01-01T03:00:00Z'));
    const ene = await nextSequentialFolio('COT', source('COT'), new Date('2032-01-01T06:00:00Z'));
    check('31 dic 21:00 MX sigue en 2031', dic.startsWith('COT-2031-'));
    check('1 ene 00:00 MX reinicia en 2032', ene === 'COT-2032-0001');

    // 5. Pedidos en paralelo
    const orders = await Promise.all(Array.from({ length: 20 }, () => nextOrderCode()));
    check('20 códigos PED en paralelo únicos y con formato', new Set(orders).size === 20 && orders.every((o) => /^PED-\d{4}-\d{4}$/.test(o)));
  } finally {
    await db.quotation.deleteMany({ where: { clientName: 'ZZ-E2E folios' } });
  }
  if (fails) {
    console.error(`${fails} fallos`);
    process.exit(1);
  }
  console.log('Todo OK');
}
main().finally(() => db.$disconnect());
