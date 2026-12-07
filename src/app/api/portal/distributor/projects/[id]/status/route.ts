import { NextRequest, NextResponse } from 'next/server';
import {
  applyProjectAction,
  distributorGuard,
  findOwnedProject,
  projectJson,
} from '@/lib/server/distributors';

type Params = { params: Promise<{ id: string }> };

/** Cambios de estatus que hace el distribuidor sobre su proyecto:
 *  send (enviar cotización), submit (registrar venta), withdraw (retirar venta),
 *  cancel (con motivo opcional), reopen (reactivar) e install (entregado e instalado). */
export async function POST(req: NextRequest, { params }: Params) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; confirm?: unknown; reason?: unknown };
  // Si el proyecto no es del distribuidor, responde 404 sin revelar si existe
  const owned = await findOwnedProject(g.distributorId, id);
  if (!owned) return NextResponse.json({ error: 'Proyecto no encontrado' }, { status: 404 });
  const result = await applyProjectAction(g.distributorId, id, String(body.action ?? ''), {
    confirm: body.confirm,
    reason: body.reason,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, ...(result.status === 409 ? { needsConfirm: true } : {}) },
      { status: result.status }
    );
  }
  return NextResponse.json(await projectJson(result.value));
}
