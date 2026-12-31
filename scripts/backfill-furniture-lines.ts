/* Backfill: crear las líneas de producto y asignar "Cocinas" a los muebles sin línea (idempotente) */
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();

const DEFAULT_LINES = ['Cocinas', 'Closets', 'Lavamanos', 'Muebles de TV', 'Recámaras'];

async function main() {
  for (const [i, name] of DEFAULT_LINES.entries()) {
    await db.furnitureLine.upsert({ where: { name }, update: {}, create: { name, order: i } });
  }
  const cocinas = await db.furnitureLine.findUniqueOrThrow({ where: { name: 'Cocinas' } });
  const res = await db.furniture.updateMany({ where: { lineId: null }, data: { lineId: cocinas.id } });
  console.log(`Líneas: ${DEFAULT_LINES.join(', ')} · muebles asignados a Cocinas: ${res.count}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
