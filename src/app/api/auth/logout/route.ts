/* Cerrar sesión: revoca la sesión de esta cookie en la base (un token copiado deja de servir).
 * Con { all: true } cierra también las sesiones del usuario en otros dispositivos. */
import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookie, revokeSessionFromRequest, revokeUserSessions } from '@/lib/server/auth';

export async function POST(req: NextRequest) {
  let all = false;
  try {
    all = Boolean(((await req.json()) as { all?: unknown } | null)?.all);
  } catch {
    // Sin cuerpo: solo esta sesión
  }
  const current = await revokeSessionFromRequest(req);
  let closed = current ? 1 : 0;
  if (all && current) closed += await revokeUserSessions(current.userId);
  const res = NextResponse.json({ ok: true, closed });
  clearSessionCookie(res);
  return res;
}
