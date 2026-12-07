import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  distributorGuard,
  distributorProjectInclude,
  finishNames,
  projectJson,
  saveDistributorProject,
  toDistributorProject,
} from '@/lib/server/distributors';

/** Proyectos del distribuidor que inició sesión, del más reciente al más viejo. */
export async function GET(req: NextRequest) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const [rows, names] = await Promise.all([
    db.quotation.findMany({
      where: { source: 'DISTRIBUIDOR', kind: 'MUEBLE', clientId: g.distributorId },
      include: distributorProjectInclude,
      orderBy: { updatedAt: 'desc' },
    }),
    finishNames(),
  ]);
  return NextResponse.json(rows.map((q) => toDistributorProject(q, names)));
}

/** Crea un proyecto; nace en borrador. */
export async function POST(req: NextRequest) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const result = await saveDistributorProject({
    distributorId: g.distributorId,
    existing: null,
    body: await req.json().catch(() => ({})),
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(await projectJson(result.project), { status: 201 });
}
