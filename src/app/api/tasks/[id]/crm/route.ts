import { NextRequest, NextResponse } from 'next/server';
import { sendTaskToCrm } from '@/lib/server/tasks/crm';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }

  const { id } = await params;
  const result = await sendTaskToCrm(id, body, auth.user);
  const status = 'replay' in result && result.replay ? 200 : 'error' in result ? result.status : 201;
  return serviceResponse(result, status);
}
