/* Solo para CI: crea un usuario ADMIN en la base temporal que usan las E2E.
   Se niega a correr sobre db/custom.db. */
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/server/auth';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('ci-admin solo corre sobre una base temporal de CI');
  process.exit(2);
}

const existing = await db.user.findFirst({ where: { role: 'ADMIN', active: true } });
if (!existing) {
  await db.user.create({
    data: {
      name: 'CI Admin',
      email: 'ci-admin@test.local',
      passwordHash: await hashPassword('ci-admin-password-123'),
      role: 'ADMIN',
    },
  });
  console.log('Usuario ADMIN de CI creado');
} else {
  console.log('Ya existe un ADMIN en la base de CI');
}
await db.$disconnect();
