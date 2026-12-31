import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  createSession,
  hashPassword,
  passwordProblem,
  revokeUserSessions,
  setSessionCookie,
  verifyPassword,
} from '@/lib/server/auth';
import { distributorGuard } from '@/lib/server/distributors';
import type { UserRole } from '@/lib/types';

/** Cambio de contraseña desde el portal. La primera vez se hace con la contraseña temporal
 *  y libera el resto del portal. Cierra sesiones anteriores y renueva esta. */
export async function POST(req: NextRequest) {
  const g = await distributorGuard(req, { allowPasswordChange: true });
  if (!g.ok) return g.response;
  try {
    const body = (await req.json()) as { current?: unknown; new?: unknown };
    const current = typeof body.current === 'string' ? body.current : '';
    const next = typeof body.new === 'string' ? body.new : '';
    const user = await db.user.findUnique({ where: { id: g.user.id } });
    if (!user || !(await verifyPassword(current, user.passwordHash))) {
      return NextResponse.json({ error: 'La contraseña actual no es correcta' }, { status: 400 });
    }
    const problem = passwordProblem(next);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    if (next === current) {
      return NextResponse.json({ error: 'La nueva contraseña debe ser diferente a la actual' }, { status: 400 });
    }
    const passwordHash = await hashPassword(next);
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
    });
    await revokeUserSessions(user.id);
    const res = NextResponse.json({ ok: true });
    setSessionCookie(
      res,
      await createSession(
        { id: user.id, role: user.role as UserRole, passwordHash },
        { userAgent: req.headers.get('user-agent') }
      )
    );
    return res;
  } catch {
    return NextResponse.json({ error: 'No se pudo cambiar la contraseña' }, { status: 400 });
  }
}
