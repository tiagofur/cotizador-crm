import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { generateTempPassword, hashPassword, passwordProblem, requireRole, revokeUserSessions } from '@/lib/server/auth';
import { normalizePhone, toUserDTO, userInclude } from '@/lib/server/users';
import type { UserRole } from '@/lib/types';
import { USER_ROLES } from '@/lib/types';
import { recordAuditFromReq } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string }> };

type UserPatch = {
  name?: string;
  email?: string | null;
  phone?: string | null;
  active?: boolean;
  role?: UserRole;
  passwordHash?: string;
  mustChangePassword?: boolean;
};

/** Edición de usuario por ADMIN: nombre, contacto, activar/desactivar, rol y contraseña.
 *  La contraseña temporal solo se devuelve una vez, en la respuesta. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    const existing = await db.user.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Usuario no encontrado' }, { status: 404 });
    const body = (await req.json()) as Record<string, unknown>;
    const data: UserPatch = {};

    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 120);
      if (!name) return NextResponse.json({ error: 'El nombre no puede quedar vacío' }, { status: 400 });
      data.name = name;
    }
    if (body.role !== undefined) {
      const newRole =
        typeof body.role === 'string' && USER_ROLES.includes(body.role as UserRole) ? (body.role as UserRole) : null;
      if (!newRole) return NextResponse.json({ error: 'Elige un rol válido' }, { status: 400 });
      if (newRole !== existing.role) {
        // El rol solo cambia entre usuarios internos: los de portal nacen ligados a su ficha
        // del CRM y moverlos aquí los dejaría con vínculo roto (se gestionan desde su ficha)
        const internal = newRole === 'ADMIN' || newRole === 'TIENDA';
        const existingInternal = existing.role === 'ADMIN' || existing.role === 'TIENDA';
        if (existing.clientId || !internal || !existingInternal) {
          return NextResponse.json(
            { error: 'El rol de un usuario de portal se gestiona desde su ficha del CRM' },
            { status: 400 }
          );
        }
        // Bajar al único administrador activo a TIENDA equivale a desactivarlo: sin admin activo
        if (existing.role === 'ADMIN' && newRole === 'TIENDA') {
          const otherAdmins = await db.user.count({ where: { role: 'ADMIN', active: true, id: { not: id } } });
          if (otherAdmins === 0) {
            return NextResponse.json({ error: 'No puedes cambiar el rol del único administrador activo' }, { status: 409 });
          }
        }
        data.role = newRole;
      }
    }
    if (body.email !== undefined) {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: 'El correo no es válido' }, { status: 400 });
      }
      data.email = email || null;
    }
    if (body.phone !== undefined) {
      const raw = String(body.phone ?? '').trim();
      data.phone = raw ? normalizePhone(raw) : null;
      if (raw && !data.phone) return NextResponse.json({ error: 'El teléfono no es válido' }, { status: 400 });
    }
    // Todo usuario entra por su correo o su teléfono: no puede quedar sin ninguno de los dos
    if (body.email !== undefined || body.phone !== undefined) {
      const email = body.email !== undefined ? data.email : existing.email;
      const phone = body.phone !== undefined ? data.phone : existing.phone;
      if (!email && !phone) {
        return NextResponse.json({ error: 'Deja un correo o un teléfono: es con lo que inicia sesión' }, { status: 400 });
      }
    }
    if (body.active !== undefined) {
      const active = !!body.active;
      // El último administrador activo no se puede apagar: dejaría el sistema sin quien administre
      if (!active && existing.role === 'ADMIN') {
        const otherAdmins = await db.user.count({ where: { role: 'ADMIN', active: true, id: { not: id } } });
        if (otherAdmins === 0) {
          return NextResponse.json({ error: 'No puedes desactivar al único administrador' }, { status: 409 });
        }
      }
      data.active = active;
    }

    let tempPassword: string | null = null;
    if (body.password !== undefined || body.resetPassword === true) {
      const own = typeof body.password === 'string' ? body.password : '';
      if (own) {
        // Contraseña fijada por el admin: ya no es temporal
        const problem = passwordProblem(own);
        if (problem) return NextResponse.json({ error: problem }, { status: 400 });
        data.passwordHash = await hashPassword(own);
        data.mustChangePassword = false;
      } else {
        tempPassword = generateTempPassword();
        data.passwordHash = await hashPassword(tempPassword);
        data.mustChangePassword = true;
      }
    }

    const user = await db.user.update({ where: { id }, data, include: userInclude });
    if (data.passwordHash || data.active === false) {
      await revokeUserSessions(id);
    }
    const deactivated = existing.active && data.active === false;
    const notes: string[] = [];
    if (deactivated) notes.push('desactivado');
    if (data.role && data.role !== existing.role) notes.push(`rol ${existing.role}→${data.role}`);
    if (data.passwordHash) notes.push(tempPassword ? 'contraseña temporal restablecida' : 'contraseña actualizada');
    await recordAuditFromReq(req, {
      action: deactivated ? 'USER_DEACTIVATED' : 'USER_UPDATED',
      entity: 'User',
      entityId: user.id,
      summary: `Usuario ${user.name} (${user.role})${notes.length ? `: ${notes.join(', ')}` : ' actualizado'}`,
    });
    return NextResponse.json({ user: toUserDTO(user), ...(tempPassword ? { tempPassword } : {}) });
  } catch (e) {
    const unique = typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'P2002';
    return NextResponse.json(
      { error: unique ? 'Ese correo o teléfono ya pertenece a otro usuario' : 'No se pudo actualizar el usuario' },
      { status: unique ? 409 : 400 }
    );
  }
}

/** Quita el acceso: borra el usuario. La ficha CRM y sus proyectos se conservan. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  const existing = await db.user.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: 'Usuario no encontrado' }, { status: 404 });
  if (existing.role === 'ADMIN') {
    const otherAdmins = await db.user.count({ where: { role: 'ADMIN', id: { not: id } } });
    if (otherAdmins === 0) return NextResponse.json({ error: 'No puedes eliminar al único administrador' }, { status: 409 });
  }
  await db.user.delete({ where: { id } });
  await db.session.deleteMany({ where: { userId: id } }).catch(() => {});
  return NextResponse.json({ ok: true });
}
