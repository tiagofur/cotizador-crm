import { NextRequest, NextResponse } from 'next/server';
import {
  clearLoginFailures,
  createSessionToken,
  findUserByIdentifier,
  loginBlockedFor,
  loginThrottleKey,
  recordLoginFailure,
  setSessionCookie,
  verifyPassword,
} from '@/lib/server/auth';
import type { SessionUserDTO, UserRole } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const identifier = String(body.identifier ?? '').trim();
    const password = String(body.password ?? '');
    if (!identifier || !password) {
      return NextResponse.json({ error: 'Escribe tu usuario y contraseña' }, { status: 400 });
    }
    // Bloqueo por intentos fallidos (cuenta + IP)
    const throttleKey = loginThrottleKey(identifier, req.headers.get('x-forwarded-for')?.split(',')[0] ?? null);
    const blockedMs = loginBlockedFor(throttleKey);
    if (blockedMs > 0) {
      const minutes = Math.max(1, Math.ceil(blockedMs / 60000));
      return NextResponse.json(
        { error: `Demasiados intentos fallidos. Vuelve a intentar en ${minutes} min.` },
        { status: 429 }
      );
    }
    const user = await findUserByIdentifier(identifier);
    if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
      recordLoginFailure(throttleKey);
      return NextResponse.json({ error: 'Usuario o contraseña incorrectos' }, { status: 401 });
    }
    clearLoginFailures(throttleKey);
    const dto: SessionUserDTO = {
      id: user.id,
      name: user.name,
      role: user.role as UserRole,
      email: user.email,
      phone: user.phone,
      clientId: user.clientId,
      mustChangePassword: user.mustChangePassword,
    };
    const res = NextResponse.json({ user: dto });
    setSessionCookie(res, createSessionToken({ id: user.id, role: user.role as UserRole }));
    return res;
  } catch {
    return NextResponse.json({ error: 'Error al iniciar sesión' }, { status: 400 });
  }
}
