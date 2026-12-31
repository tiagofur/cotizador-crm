import { NextRequest, NextResponse } from 'next/server';
import { listTaskPeople } from '@/lib/server/tasks/core';
import { requireInternalActor } from '@/lib/server/tasks/http';

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;
  return NextResponse.json({ people: await listTaskPeople() });
}
