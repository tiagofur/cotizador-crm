/* ============================================================
 * Núcleo de autenticación (solo Node/Bun — no importar desde
 * middleware ni código de cliente).
 * - Contraseñas: scrypt de node:crypto (sin dependencias nativas)
 * - Sesión: cookie httpOnly firmada con HMAC-SHA256 (30 días)
 * - Secreto: env AUTH_SECRET o archivo .auth-secret en la raíz
 * ============================================================ */

import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import type { SessionUserDTO, UserRole } from '@/lib/types';

export const SESSION_COOKIE = 'nahu_session';
const SESSION_DAYS = 30;
/** Cada cuánto se actualiza lastSeenAt (evita escribir en cada petición). */
const LAST_SEEN_EVERY_MS = 5 * 60 * 1000;

/* ---------- Secreto de firma ---------- */

const globalForSecret = globalThis as unknown as { authSecret?: string };

export function getAuthSecret(): string {
  if (globalForSecret.authSecret) return globalForSecret.authSecret;
  let secret = process.env.AUTH_SECRET?.trim();
  if (!secret) {
    const file = join(process.cwd(), '.auth-secret');
    try {
      secret = readFileSync(file, 'utf8').trim();
    } catch {
      secret = '';
    }
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      try {
        writeFileSync(file, secret, { mode: 0o600 });
      } catch (e) {
        // Sin secreto persistente las sesiones y tokens se invalidarían en cada reinicio:
        // mejor fallar con un mensaje que diga qué hacer (p. ej. contenedor de solo lectura).
        const reason = e instanceof Error ? e.message : String(e);
        throw new Error(
          `AUTH_SECRET no está definido y no se pudo guardar ${file} (${reason}). ` +
            'Define AUTH_SECRET (por ejemplo: openssl rand -hex 32) en el .env del despliegue.'
        );
      }
    }
  }
  globalForSecret.authSecret = secret;
  return secret;
}

/* ---------- Contraseñas ---------- */

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  // scryptSync evita un bug intermitente de scrypt asíncrono en Bun 1.2 tras I/O de Prisma
  // y produce exactamente la misma derivación de 64 bytes que Node.js.
  const key = scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, keyHex] = stored.split(':');
  if (!saltHex || !keyHex) return false;
  const key = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(keyHex, 'hex');
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/* ---------- Política de contraseñas ---------- */

export const MIN_PASSWORD_LENGTH = 8;

/** Motivo por el que una contraseña nueva no se acepta, o null si es válida */
export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `La contraseña necesita al menos ${MIN_PASSWORD_LENGTH} caracteres`;
  }
  if (password.length > 200) return 'La contraseña es demasiado larga';
  return null;
}

/** Contraseña temporal legible: sin 0/O/1/l/I para poder dictarla por WhatsApp */
export function generateTempPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/* ---------- Token de sesión (payload.payload_firmado) ---------- */

interface SessionPayload {
  uid: string;
  role: UserRole;
  /** Huella de la contraseña: si cambia, todas las sesiones previas dejan de valer */
  pv: string;
  exp: number; // epoch ms
  /** Id de la fila Session (sesiones de navegador) */
  sid?: string;
}

/** Huella corta y no reversible del hash guardado (no expone el hash en la cookie). */
export function passwordVersion(passwordHash: string): string {
  return createHash('sha256').update(`pv:${passwordHash}`).digest('base64url').slice(0, 16);
}

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string): string {
  return createHmac('sha256', getAuthSecret()).update(data).digest('base64url');
}

function signPayload(payload: SessionPayload): string {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

/** Crea una sesión de navegador (fila Session) y devuelve el token para la cookie. */
export async function createSession(
  user: { id: string; role: UserRole; passwordHash: string },
  meta: { userAgent?: string | null } = {}
): Promise<string> {
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const sid = randomBytes(24).toString('base64url');
  await db.session.create({
    data: { id: sid, userId: user.id, expiresAt, userAgent: meta.userAgent?.slice(0, 200) ?? null },
  });
  // Limpieza ocasional: sesiones vencidas o revocadas hace más de una semana
  if (Math.random() < 0.1) {
    const cutoff = new Date(now - 7 * 24 * 60 * 60 * 1000);
    void db.session
      .deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } })
      .catch(() => {});
  }
  return signPayload({
    uid: user.id,
    role: user.role,
    pv: passwordVersion(user.passwordHash),
    exp: expiresAt.getTime(),
    sid,
  });
}

/** Revoca la sesión de esta cookie (cerrar sesión). */
export async function revokeSessionFromRequest(req: NextRequest): Promise<{ userId: string } | null> {
  const payload = verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!payload?.sid) return null;
  await db.session
    .updateMany({ where: { id: payload.sid, revokedAt: null }, data: { revokedAt: new Date() } })
    .catch(() => {});
  return { userId: payload.uid };
}

/** Revoca todas las sesiones de un usuario (opcionalmente menos una). Devuelve cuántas. */
export async function revokeUserSessions(userId: string, exceptSid?: string): Promise<number> {
  try {
    const r = await db.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSid ? { id: { not: exceptSid } } : {}) },
      data: { revokedAt: new Date() },
    });
    return r.count;
  } catch {
    return 0;
  }
}

export function sessionIdFromRequest(req: NextRequest): string | null {
  return verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value)?.sid ?? null;
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as SessionPayload;
    if (!payload.uid || !payload.pv || !payload.sid || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

/* ---------- Sesión actual ---------- */

export async function getAuthUser(req: NextRequest): Promise<SessionUserDTO | null> {
  const payload = verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!payload || !payload.sid) return null;
  try {
    const user = await db.user.findUnique({ where: { id: payload.uid } });
    if (!user || !user.active) return null;
    // Contraseña cambiada (por el usuario o por un admin): la sesión vieja ya no vale
    if (payload.pv !== passwordVersion(user.passwordHash)) return null;
    const session = await db.session.findUnique({ where: { id: payload.sid } });
    if (!session || session.userId !== user.id || session.revokedAt || session.expiresAt.getTime() < Date.now()) {
      return null;
    }
    if (Date.now() - session.lastSeenAt.getTime() > LAST_SEEN_EVERY_MS) {
      void db.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
    }
    return {
      id: user.id,
      name: user.name,
      role: user.role as UserRole,
      email: user.email,
      phone: user.phone,
      clientId: user.clientId,
      mustChangePassword: user.mustChangePassword,
    };
  } catch {
    // BD en restauración/reemplazo (ej. P2021 tabla ausente): tratar como sin sesión en vez de 500
    return null;
  }
}

/** Guarda para handlers: devuelve NextResponse con el error, o null si sigue. */
export async function requireRole(req: NextRequest, ...roles: UserRole[]): Promise<NextResponse | null> {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 });
  if (roles.length > 0 && !roles.includes(user.role)) {
    return NextResponse.json({ error: 'No tienes permisos para esta acción' }, { status: 403 });
  }
  return null;
}

/* ---------- Cookies ---------- */

export function setSessionCookie(res: NextResponse, token: string): void {
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE, '', { httpOnly: true, path: '/', maxAge: 0 });
}

/* ---------- Login por email o teléfono ---------- */

/** Teléfono → solo dígitos. Si trae lada (+52 o 1), prueba también sin ella. */
export function phoneVariants(raw: string): string[] {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return [];
  const variants = [digits];
  if (digits.length === 12 && digits.startsWith('52')) variants.push(digits.slice(2));
  if (digits.length === 11 && digits.startsWith('1')) variants.push(digits.slice(1));
  return variants;
}

/** Busca al usuario por email (case-insensitive) o teléfono; null si no existe. */
export async function findUserByIdentifier(identifier: string) {
  const id = identifier.trim();
  if (id.includes('@')) {
    return db.user.findUnique({ where: { email: id.toLowerCase() } });
  }
  for (const phone of phoneVariants(id)) {
    const user = await db.user.findUnique({ where: { phone } });
    if (user) return user;
  }
  return null;
}
