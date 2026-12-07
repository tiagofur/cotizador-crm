/* Datos temporales para la revisión móvil del portal (limpieza al final del test) */
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/server/auth';
import { createQuotationFromInput } from '@/lib/server/queries';

async function main() {
  const ts = Date.now();
  const dist = await db.client.create({
    data: { name: `ZZ-Movil Distribuidor ${ts}`, kind: 'DISTRIBUIDOR', phone: '3221234567', city: 'Puerto Vallarta' },
  });
  await db.user.create({
    data: {
      name: 'ZZ Movil', role: 'DISTRIBUIDOR', phone: '3221234567',
      passwordHash: await hashPassword('MovilTest2026'), clientId: dist.id,
    },
  });
  const customer = await db.endCustomer.create({
    data: { distributorId: dist.id, name: 'ZZ Movil Cliente final', phone: '3229998877', city: 'Vallarta' },
  });
  const furn = await db.furniture.findMany({ take: 3, where: { pieces: { some: {} } }, orderBy: { order: 'asc' } });
  const base = { endCustomerId: customer.id, title: 'Cocina prueba móvil', finish: 'BLANCO', customerMarkup: 0.1, items: furn.slice(0, 2).map((f) => ({ furnitureId: f.id, qty: 1 })) };
  await createQuotationFromInput({ ...base, clientId: dist.id, clientName: customer.name, clientPhone: customer.phone, applyDistributor: true, source: 'DISTRIBUIDOR' });
  const enviada = await createQuotationFromInput({ ...base, title: 'Cotización enviada', clientId: dist.id, clientName: customer.name, clientPhone: customer.phone, applyDistributor: true, source: 'DISTRIBUIDOR' });
  await db.quotation.update({ where: { id: enviada.id }, data: { status: 'ENVIADA', sentAt: new Date() } });
  console.log('dist_id=' + dist.id);
  console.log('user_id=' + (await db.user.findFirst({ where: { clientId: dist.id } }))!.id);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
