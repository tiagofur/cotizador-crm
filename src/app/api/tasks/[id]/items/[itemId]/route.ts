import { NextRequest, NextResponse } from 'next/server';
import { updateTaskItem } from '@/lib/server/tasks/core';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

type Params = { params: Promise<{ id: string; itemId: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }

  const { id, itemId } = await params;
  return serviceResponse(await updateTaskItem(id, itemId, body, auth.user));
}
