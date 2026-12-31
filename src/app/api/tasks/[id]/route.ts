import { NextRequest, NextResponse } from 'next/server';
import { deleteTask, getTaskById, updateTask } from '@/lib/server/tasks/core';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  return serviceResponse(await getTaskById(id, auth.user));
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }

  const { id } = await params;
  return serviceResponse(await updateTask(id, body, auth.user));
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  return serviceResponse(await deleteTask(id, auth.user));
}
