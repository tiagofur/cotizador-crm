import { NextRequest, NextResponse } from 'next/server';
import { syncAutoTasksQuietly } from '@/lib/server/tasks/auto';
import { getTaskSummary } from '@/lib/server/tasks/core';
import { requireInternalActor } from '@/lib/server/tasks/http';

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  await syncAutoTasksQuietly();
  const scope = req.nextUrl.searchParams.get('scope') === 'all' ? 'all' : 'mine';
  return NextResponse.json(await getTaskSummary(auth.user, scope));
}
