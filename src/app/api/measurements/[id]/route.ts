import { NextRequest, NextResponse } from 'next/server';
import { deleteMeasurement, getMeasurementById, updateMeasurement } from '@/lib/server/measurements';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const measurement = await getMeasurementById(id);
  if (!measurement) return NextResponse.json({ error: 'Levantamiento no encontrado' }, { status: 404 });
  return NextResponse.json({ measurement });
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
  return serviceResponse(await updateMeasurement(id, body, auth.user));
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  return serviceResponse(await deleteMeasurement(id, auth.user));
}
