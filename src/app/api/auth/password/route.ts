/* Cambio de la propia contraseña para usuarios internos (ADMIN y TIENDA).
 * Revoca todas las sesiones anteriores del usuario y emite una nueva para este equipo. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  createSession,
  getAuthUser,
  hashPassword,
  passwordProblem,
  revokeUserSessions,
  setSessionCookie,
  verifyPassword,
} from '@/lib/server/auth';
import { recordAudit } from '@/lib/server/audit';

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 });
  if (user.role !== 'ADMIN' && user.role !== 'TIENDA') {
    return NextResponse.json({ error: 'Usa tu portal para cambiar tu contraseña' }, { status: 403 });
  }
  try {
    const body = (await req.json()) as { currentPassword?: unknown; newPassword?: unknown };
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const row = await db.user.findUnique({ where: { id: user.id } });
    if (!row || !row.active) {
      return NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 });
    }
    if (!(await verifyPassword(currentPassword, row.passwordHash))) {
      return NextResponse.json({ error: 'La contraseña actual no es correcta' }, { status: 403 });
    }
    const problem = passwordProblem(newPassword);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    if (newPassword === currentPassword) {
      return NextResponse.json({ error: 'La contraseña nueva debe ser distinta de la actual' }, { status: 400 });
    }
    const passwordHash = await hashPassword(newPassword);
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
    });
    await revokeUserSessions(user.id);
    await recordAudit({
      user,
      action: 'PASSWORD_CHANGED',
      entity: 'User',
      entityId: user.id,
      summary: 'Contraseña actualizada por el propio usuario',
    });
    const res = NextResponse.json({ ok: true });
    setSessionCookie(
      res,
      await createSession(
        { id: user.id, role: user.role, passwordHash },
        { userAgent: req.headers.get('user-agent') }
      )
    );
    return res;
  } catch (e) {
    console.error('POST /api/auth/password error:', e);
    return NextResponse.json({ error: 'Error al cambiar la contraseña' }, { status: 400 });
  }
}
