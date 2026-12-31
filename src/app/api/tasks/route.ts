import { NextRequest, NextResponse } from 'next/server';
import { TASK_VIEWS, type TaskView } from '@/lib/tasks';
import { syncAutoTasksQuietly } from '@/lib/server/tasks/auto';
import { createTask, listTasks } from '@/lib/server/tasks/core';
import { requireInternalActor, serviceResponse } from '@/lib/server/tasks/http';

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  await syncAutoTasksQuietly();

  const sp = req.nextUrl.searchParams;
  const rawView = sp.get('view');
  const view = rawView && (TASK_VIEWS as readonly string[]).includes(rawView) ? (rawView as TaskView) : null;

  const tasks = await listTasks({
    user: auth.user,
    view,
    assigneeId: sp.get('assigneeId') || null,
    type: sp.get('type') || null,
    priority: sp.get('priority') || null,
    clientId: sp.get('clientId') || null,
    quotationId: sp.get('quotationId') || null,
    search: sp.get('q') || null,
  });

  return NextResponse.json({ tasks });
}

export async function POST(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }

  return serviceResponse(await createTask(body, auth.user), 201);
}
