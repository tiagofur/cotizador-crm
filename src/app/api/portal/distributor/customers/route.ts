import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { distributorGuard, parseEndCustomer, serializeEndCustomer } from '@/lib/server/distributors';

const norm = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

const listInclude = { _count: { select: { quotations: true } } } as const;

/** Clientes finales del distribuidor que inició sesión (opcionalmente filtrados por texto). */
export async function GET(req: NextRequest) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const q = norm(req.nextUrl.searchParams.get('q') ?? '');
  const rows = await db.endCustomer.findMany({
    where: { distributorId: g.distributorId },
    include: listInclude,
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
  });
  const all = rows.map(serializeEndCustomer);
  if (!q) return NextResponse.json(all);
  return NextResponse.json(
    all.filter((c) => norm([c.name, c.company, c.phone, c.email, c.city].filter(Boolean).join(' ')).includes(q))
  );
}

/** Alta de un cliente final en la lista propia del distribuidor. */
export async function POST(req: NextRequest) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const parsed = parseEndCustomer(await req.json().catch(() => ({})));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const created = await db.endCustomer.create({
    data: { ...parsed.data, active: parsed.data.active ?? true, distributorId: g.distributorId },
    include: listInclude,
  });
  return NextResponse.json(serializeEndCustomer(created), { status: 201 });
}
