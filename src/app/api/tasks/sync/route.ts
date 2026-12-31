import { NextRequest, NextResponse } from 'next/server';
import { syncAutoTasks } from '@/lib/server/tasks/auto';
import { requireInternalActor } from '@/lib/server/tasks/http';

export async function POST(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  try {
    const result = await syncAutoTasks();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error('[api/tasks/sync] failed:', err);
    return NextResponse.json({ error: 'No se pudo sincronizar las tareas automáticas' }, { status: 500 });
  }
}
