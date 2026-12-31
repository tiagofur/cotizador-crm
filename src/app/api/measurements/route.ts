import { NextRequest, NextResponse } from 'next/server';
import { createMeasurement, listMeasurements } from '@/lib/server/measurements';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const clientId = req.nextUrl.searchParams.get('clientId') || null;
  return NextResponse.json({ measurements: await listMeasurements(clientId) });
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
  return serviceResponse(await createMeasurement(body, auth.user), 201);
}
