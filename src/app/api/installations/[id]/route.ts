import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { serializeInstallation, updateInstallationById } from '@/lib/server/installations';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const row = await db.installation.findUnique({ where: { id } });
  if (!row) return NextResponse.json({ error: 'Instalación no encontrada' }, { status: 404 });
  return NextResponse.json({ installation: serializeInstallation(row) });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  return serviceResponse(await updateInstallationById(id, body, auth.user));
}
