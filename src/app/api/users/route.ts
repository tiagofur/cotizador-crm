import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { generateTempPassword, hashPassword, passwordProblem, requireRole } from '@/lib/server/auth';
import { normalizePhone, toUserDTO, userInclude } from '@/lib/server/users';
import type { UserRole } from '@/lib/types';
import { USER_ROLES } from '@/lib/types';
import { recordAuditFromReq } from '@/lib/server/audit';

const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** Lista de usuarios (sin hashes). Solo ADMIN. */
export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const users = await db.user.findMany({ include: userInclude, orderBy: [{ active: 'desc' }, { name: 'asc' }] });
  return NextResponse.json(users.map(toUserDTO));
}

type CreateBody = {
  name?: unknown;
  role?: unknown;
  email?: unknown;
  phone?: unknown;
  clientId?: unknown;
  /** Contraseña definida por el admin; obligatoria en roles internos, si falta en portal se genera una temporal */
  password?: unknown;
};

/** Alta de usuario. Los roles de portal se ligan 1:1 a su ficha del CRM y entran por
 *  teléfono o correo (los de la ficha si el admin no captura otro). Los internos
 *  siempre traen contraseña escrita por el admin: la app no fuerza el cambio. */
export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  try {
    const body = (await req.json()) as CreateBody;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    const role = typeof body.role === 'string' && USER_ROLES.includes(body.role as UserRole) ? (body.role as UserRole) : null;
    if (!name) return NextResponse.json({ error: 'Escribe el nombre del usuario' }, { status: 400 });
    if (!role) return NextResponse.json({ error: 'Elige un rol válido' }, { status: 400 });

    const typedEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (typedEmail && !isEmail(typedEmail)) return NextResponse.json({ error: 'El correo no es válido' }, { status: 400 });
    let email = typedEmail || null;
    let phone = typeof body.phone === 'string' ? normalizePhone(body.phone) : null;

    let clientId: string | null = null;
    if (role === 'DISTRIBUIDOR' || role === 'CLIENTE') {
      const client =
        typeof body.clientId === 'string'
          ? await db.client.findFirst({
              where: role === 'DISTRIBUIDOR' ? { id: body.clientId, kind: 'DISTRIBUIDOR' } : { id: body.clientId },
            })
          : null;
      if (!client) {
        return NextResponse.json(
          { error: role === 'DISTRIBUIDOR' ? 'Elige un cliente de tipo Distribuidor' : 'Elige la ficha del cliente' },
          { status: 400 }
        );
      }
      clientId = client.id;
      // Sin contacto capturado se usa el de la ficha
      if (!email && client.email && isEmail(client.email.trim())) email = client.email.trim().toLowerCase();
      if (!phone && client.phone) phone = normalizePhone(client.phone);
    }
    if (!email && !phone) {
      return NextResponse.json({ error: 'Escribe un correo o un teléfono para iniciar sesión' }, { status: 400 });
    }

    const ownPassword = typeof body.password === 'string' && body.password.length > 0 ? body.password : null;
    // La app interna nunca pide cambiar la contraseña temporal, así que para ADMIN/TIENDA
    // el admin la escribe siempre; sin ella el usuario quedaría sin forma de entrar
    if ((role === 'ADMIN' || role === 'TIENDA') && !ownPassword) {
      return NextResponse.json({ error: 'Para un usuario interno escribe la contraseña con la que entrará' }, { status: 400 });
    }
    const password = ownPassword ?? generateTempPassword();
    const problem = passwordProblem(password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const user = await db.user.create({
      data: {
        name,
        role,
        email,
        phone,
        clientId,
        passwordHash: await hashPassword(password),
        mustChangePassword: ownPassword === null,
      },
      include: userInclude,
    });
    await recordAuditFromReq(req, {
      action: 'USER_CREATED',
      entity: 'User',
      entityId: user.id,
      summary: `Usuario creado: ${user.name} (${user.role})`,
    });
    return NextResponse.json(
      { user: toUserDTO(user), ...(ownPassword === null ? { tempPassword: password } : {}) },
      { status: 201 }
    );
  } catch (e) {
    const unique = typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'P2002';
    return NextResponse.json(
      { error: unique ? 'Ese correo, teléfono o cliente ya tiene un usuario asignado' : 'No se pudo crear el usuario' },
      { status: unique ? 409 : 400 }
    );
  }
}
