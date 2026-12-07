import { NextRequest, NextResponse } from 'next/server';
import {
  distributorGuard,
  findOwnedProject,
  projectJson,
  saveDistributorProject,
  deleteDistributorProject,
} from '@/lib/server/distributors';

type Params = { params: Promise<{ id: string }> };

async function load(req: NextRequest, id: Promise<{ id: string }>) {
  const g = await distributorGuard(req);
  if (!g.ok) return g;
  const { id: projectId } = await id;
  const project = await findOwnedProject(g.distributorId, projectId);
  if (!project) return { ok: false as const, response: NextResponse.json({ error: 'Proyecto no encontrado' }, { status: 404 }) };
  return { ok: true as const, distributorId: g.distributorId, project };
}

/** Detalle de un proyecto propio. */
export async function GET(req: NextRequest, { params }: Params) {
  const loaded = await load(req, params);
  if (!loaded.ok) return loaded.response;
  return NextResponse.json(await projectJson(loaded.project));
}

/** Guarda cambios de un proyecto (muebles, acabado, cliente final, ajuste de precio). */
export async function PUT(req: NextRequest, { params }: Params) {
  const loaded = await load(req, params);
  if (!loaded.ok) return loaded.response;
  const result = await saveDistributorProject({
    distributorId: loaded.distributorId,
    existing: loaded.project,
    body: await req.json().catch(() => ({})),
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(await projectJson(result.project));
}

/** Elimina un proyecto que nunca se vendió. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const loaded = await load(req, params);
  if (!loaded.ok) return loaded.response;
  const result = await deleteDistributorProject(loaded.distributorId, loaded.project.id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true });
}
