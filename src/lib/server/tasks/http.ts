import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import type { SessionUserDTO } from '@/lib/types';

export async function requireInternalActor(
  req: NextRequest
): Promise<{ ok: true; user: SessionUserDTO } | { ok: false; response: NextResponse }> {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return { ok: false, response: denied };
  const user = await getAuthUser(req);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 }),
    };
  }
  return { ok: true, user };
}

export function serviceResponse<T extends Record<string, unknown>>(
  result: T | { error: string; status: number; code?: string; [k: string]: unknown },
  okStatus = 200
): NextResponse {
  if ('error' in result && typeof result.status === 'number') {
    const { status, ...rest } = result;
    return NextResponse.json(rest, { status });
  }
  return NextResponse.json(result, { status: okStatus });
}
