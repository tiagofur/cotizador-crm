import { NextRequest, NextResponse } from 'next/server';
import { createSession, findUserByIdentifier, setSessionCookie, verifyPassword } from '@/lib/server/auth';
import { clientIp, lockedMessage, loginThrottle } from '@/lib/server/login-throttle';
import type { SessionUserDTO, UserRole } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const identifier = String(body.identifier ?? '').trim();
    const password = String(body.password ?? '');
    if (!identifier || !password) {
      return NextResponse.json({ error: 'Escribe tu usuario y contraseña' }, { status: 400 });
    }
    const ip = clientIp(req);
    const wait = loginThrottle.retryAfter(identifier, ip);
    if (wait > 0) {
      return NextResponse.json(
        { error: lockedMessage(wait) },
        { status: 429, headers: { 'Retry-After': String(wait) } }
      );
    }
    const user = await findUserByIdentifier(identifier);
    if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
      loginThrottle.recordFailure(identifier, ip);
      return NextResponse.json({ error: 'Usuario o contraseña incorrectos' }, { status: 401 });
    }
    loginThrottle.recordSuccess(identifier);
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
    setSessionCookie(
      res,
      await createSession(
        { id: user.id, role: user.role as UserRole, passwordHash: user.passwordHash },
        { userAgent: req.headers.get('user-agent') }
      )
    );
    return res;
  } catch (e) {
    // Visible en logs (p. ej. falta AUTH_SECRET en un contenedor de solo lectura)
    console.error('POST /api/auth/login error:', e);
    return NextResponse.json({ error: 'Error al iniciar sesión' }, { status: 400 });
  }
}
