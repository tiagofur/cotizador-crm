/* Seeds deterministic users and warranty policy for the Playwright E2E temporary SQLite DB (#67).
   Refuses to run against db/custom.db. */
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/server/auth';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('seed-e2e-users must NEVER run against db/custom.db');
  process.exit(2);
}

async function main() {
  const testPass = process.env.E2E_TEST_PASS;
  if (!testPass) {
    console.error('E2E_TEST_PASS env var is required');
    process.exit(2);
  }

  await db.settings.upsert({
    where: { id: 'default' },
    update: { maxTiendaDiscountPercent: 0.1, quoteValidDays: 15 },
    create: { id: 'default', maxTiendaDiscountPercent: 0.1, quoteValidDays: 15 },
  });

  const existingPolicy = await db.warrantyPolicy.findFirst({ where: { kind: 'COCINA' } });
  if (!existingPolicy) {
    await db.warrantyPolicy.create({
      data: {
        kind: 'COCINA',
        version: 1,
        coveredObject: 'Muebles y herrajes instalados',
        startEvent: 'ENTREGA',
        termDays: 365,
        source: 'Semilla E2E Playwright',
        createdByName: 'E2E',
      },
    });
  }

  const users: Array<{
    email: string;
    password: string;
    name: string;
    role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR';
    phone?: string;
    createClientKind?: 'PARTICULAR' | 'DISTRIBUIDOR';
  }> = [
    { email: 'e2e-admin@nahu.test', password: testPass, name: 'E2E Admin', role: 'ADMIN' },
    { email: 'e2e-tienda@nahu.test', password: testPass, name: 'E2E Tienda', role: 'TIENDA' },
    {
      email: 'e2e-cliente@nahu.test',
      password: testPass,
      name: 'E2E Cliente Portal',
      role: 'CLIENTE',
      phone: '5510000001',
      createClientKind: 'PARTICULAR',
    },
    {
      email: 'e2e-dist@nahu.test',
      password: testPass,
      name: 'E2E Distribuidor Portal',
      role: 'DISTRIBUIDOR',
      phone: '5510000002',
      createClientKind: 'DISTRIBUIDOR',
    },
  ];

  for (const u of users) {
    const existing = await db.user.findUnique({ where: { email: u.email } });
    if (existing) continue;

    let clientId: string | null = null;
    if (u.createClientKind) {
      const c = await db.client.create({
        data: {
          name: u.name,
          kind: u.createClientKind,
          phone: u.phone ?? null,
          email: u.email,
        },
      });
      clientId = c.id;
    }

    await db.user.create({
      data: {
        email: u.email,
        phone: u.phone ?? null,
        name: u.name,
        passwordHash: await hashPassword(u.password),
        role: u.role,
        active: true,
        clientId,
      },
    });
  }

  console.log('E2E users ready');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
