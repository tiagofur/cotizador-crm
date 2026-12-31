import { NextRequest, NextResponse } from 'next/server';
import { listInstallationBoard, upsertInstallation } from '@/lib/server/installations';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  return NextResponse.json(await listInstallationBoard());
}

export async function POST(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  return serviceResponse(await upsertInstallation(body, auth.user), 201);
}
