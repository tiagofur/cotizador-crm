/* E2E de seguridad y sesiones revocables (Issue #50).
   Cubre LoginThrottle (unitario puro) y flujo real de sesiones en SQLite temporal:
   login, logout individual y global, rotación/revocación al cambiar contraseña,
   desactivación/reset por ADMIN, rechazo de cookies legadas y exclusión en backup JSON.
   Datos temporales ZZ-E2E que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-security.ts */
import { createHmac, randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import {
  SESSION_COOKIE,
  createSession,
  getAuthSecret,
  hashPassword,
  passwordVersion,
} from '@/lib/server/auth';
import {
  LoginThrottle,
  MAX_PER_IDENTIFIER,
  MAX_PER_IP,
  WINDOW_MS,
  clientIp,
  lockedMessage,
} from '@/lib/server/login-throttle';
import { exportDatabaseJson } from '@/lib/server/backup';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { POST as logoutRoute } from '@/app/api/auth/logout/route';
import { GET as sessionRoute } from '@/app/api/auth/session/route';
import { POST as passwordRoute } from '@/app/api/auth/password/route';
import { GET as quotationsRoute } from '@/app/api/quotations/route';
import { PATCH as patchUserRoute } from '@/app/api/users/[id]/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una COPIA (DATABASE_URL=file:/ruta/copia.db)');
  process.exit(2);
}

let failures = 0;
let passed = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const P = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, path: string, cookie?: string | null, body?: unknown, headers?: Record<string, string>) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const cookieFrom = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

const loginAs = (identifier: string | null, password: string, headers?: Record<string, string>) =>
  loginRoute(req('POST', '/api/auth/login', null, { identifier, password }, headers));

const changePassword = (cookie: string | null, currentPassword: string, newPassword: string) =>
  passwordRoute(req('POST', '/api/auth/password', cookie, { currentPassword, newPassword }));

function signLegacyToken(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', getAuthSecret()).update(body).digest('base64url');
  return `${SESSION_COOKIE}=${body}.${sig}`;
}

async function main() {
  /* ---------- 1. Unitario puro: LoginThrottle ---------- */
  let t = 1_000_000;
  const th = new LoginThrottle(() => t);
  for (let i = 0; i < MAX_PER_IDENTIFIER - 1; i++) th.recordFailure('Ana@x.mx', '1.1.1.1');
  check(th.retryAfter('ana@x.mx', '1.1.1.1') === 0, '4 fallos: aún puede intentar');
  th.recordFailure('ana@x.mx', '1.1.1.1');
  check(th.retryAfter('ANA@x.mx', '9.9.9.9') > 0, '5 fallos: usuario bloqueado (sin distinguir mayúsculas)');
  check(th.retryAfter('ana@x.mx', null) === WINDOW_MS / 1000, 'bloqueo dura 15 min');
  check(th.retryAfter('luis@x.mx', '1.1.1.1') === 0, 'otro usuario desde la misma IP sigue pudiendo');
  t += WINDOW_MS + 1;
  check(th.retryAfter('ana@x.mx', '1.1.1.1') === 0, 'pasados 15 min se libera');

  const th2 = new LoginThrottle(() => t);
  for (let i = 0; i < 4; i++) th2.recordFailure('b@x.mx', null);
  th2.recordSuccess('B@x.mx');
  th2.recordFailure('b@x.mx', null);
  check(th2.retryAfter('b@x.mx', null) === 0, 'un acceso correcto reinicia los fallos del usuario');

  const th3 = new LoginThrottle(() => t);
  for (let i = 0; i < 4; i++) th3.recordFailure('c@x.mx', null);
  t += WINDOW_MS + 1;
  th3.recordFailure('c@x.mx', null);
  check(th3.retryAfter('c@x.mx', null) === 0, 'fallos viejos (fuera de la ventana) no cuentan');

  const th4 = new LoginThrottle(() => t);
  for (let i = 0; i < MAX_PER_IP; i++) th4.recordFailure(`u${i}@x.mx`, '2.2.2.2');
  check(th4.retryAfter('nuevo@x.mx', '2.2.2.2') > 0, '20 usuarios distintos desde una IP: IP bloqueada');
  check(th4.retryAfter('nuevo@x.mx', '3.3.3.3') === 0, 'desde otra IP ese usuario puede');

  const r = (h: Record<string, string>) => new Request('http://x/', { headers: h });
  check(clientIp(r({ 'x-forwarded-for': '6.6.6.6, 5.5.5.5' })) === '5.5.5.5', 'IP: la que agrega el proxy (última)');
  check(clientIp(r({ 'x-real-ip': '7.7.7.7' })) === '7.7.7.7', 'IP: x-real-ip');
  check(clientIp(r({})) === null, 'IP: sin proxy → null');
  check(
    lockedMessage(61) === 'Demasiados intentos fallidos. Espera 2 minutos e inténtalo de nuevo.',
    'mensaje en minutos'
  );
  check(lockedMessage(30).includes('1 minuto e'), 'mensaje singular');

  /* ---------- 2. Integración en SQLite temporal ---------- */
  const stamp = String(Date.now()).slice(-7);
  const createdUserIds: string[] = [];

  try {
    const creds = {
      admin: randomBytes(8).toString('hex'),
      store: randomBytes(8).toString('hex'),
      dist: randomBytes(8).toString('hex'),
      updated: randomBytes(8).toString('hex'),
      wrong: randomBytes(6).toString('hex'),
      short: 'abc',
    };

    const admin = await db.user.create({
      data: {
        name: 'ZZ-E2E Sec Admin',
        email: `zz-e2e-sec-admin-${stamp}@test.local`,
        passwordHash: await hashPassword(creds.admin),
        role: 'ADMIN',
      },
    });
    createdUserIds.push(admin.id);
    const adminCookie = `${SESSION_COOKIE}=${await createSession({
      id: admin.id,
      role: 'ADMIN',
      passwordHash: admin.passwordHash,
    })}`;

    const tienda = await db.user.create({
      data: {
        name: 'ZZ-E2E Sec Tienda',
        email: `zz-e2e-sec-tienda-${stamp}@test.local`,
        passwordHash: await hashPassword(creds.store),
        role: 'TIENDA',
      },
    });
    createdUserIds.push(tienda.id);

    const dist = await db.user.create({
      data: {
        name: 'ZZ-E2E Sec Dist',
        email: `zz-e2e-sec-dist-${stamp}@test.local`,
        passwordHash: await hashPassword(creds.dist),
        role: 'DISTRIBUIDOR',
      },
    });
    createdUserIds.push(dist.id);
    const distCookie = `${SESSION_COOKIE}=${await createSession({
      id: dist.id,
      role: 'DISTRIBUIDOR',
      passwordHash: dist.passwordHash,
    })}`;

    // Login real crea fila Session y cookie válida
    const loginRes = await loginAs(tienda.email, creds.store, { 'user-agent': 'E2E-Agent' });
    check(loginRes.status === 200, 'login interno responde 200');
    const cookie1 = cookieFrom(loginRes);
    check(!!cookie1, 'login entrega cookie nahu_session');
    const sessionsAfterLogin = await db.session.count({ where: { userId: tienda.id, revokedAt: null } });
    check(sessionsAfterLogin === 1, 'login crea fila Session en BD');

    const sessOk = await (await sessionRoute(req('GET', '/api/auth/session', cookie1))).json();
    check(sessOk.user?.id === tienda.id, 'cookie válida resuelve usuario en /api/auth/session');

    // Cookies firmadas legadas (sin sid o sin pv) son rechazadas
    const noSid = signLegacyToken({ uid: tienda.id, role: 'TIENDA', pv: passwordVersion(tienda.passwordHash), exp: Date.now() + 60_000 });
    const noPv = signLegacyToken({ uid: tienda.id, role: 'TIENDA', sid: 'fake-sid', exp: Date.now() + 60_000 });
    check((await quotationsRoute(req('GET', '/api/quotations', noSid))).status === 401, 'cookie legada sin sid es rechazada (401)');
    check((await quotationsRoute(req('GET', '/api/quotations', noPv))).status === 401, 'cookie legada sin pv es rechazada (401)');

    // Logout revoca la cookie inmediatamente
    const copiedCookie = cookie1;
    const outRes = await logoutRoute(req('POST', '/api/auth/logout', cookie1));
    check(outRes.status === 200, 'logout responde 200');
    const sessAfterOut = await (await sessionRoute(req('GET', '/api/auth/session', copiedCookie))).json();
    check(sessAfterOut.user === null, 'cookie copiada antes de logout da user: null en /api/auth/session');
    check(
      (await quotationsRoute(req('GET', '/api/quotations', copiedCookie))).status === 401,
      'cookie copiada antes de logout da 401 en /api/quotations'
    );

    // Logout con { all: true } revoca múltiples sesiones del usuario
    const cA = cookieFrom(await loginAs(tienda.email, creds.store));
    const cB = cookieFrom(await loginAs(tienda.email, creds.store));
    check((await quotationsRoute(req('GET', '/api/quotations', cA))).status === 200, 'sesión A activa');
    check((await quotationsRoute(req('GET', '/api/quotations', cB))).status === 200, 'sesión B activa');
    const outAll = await logoutRoute(req('POST', '/api/auth/logout', cA, { all: true }));
    check(outAll.status === 200, 'logout { all: true } responde 200');
    check((await quotationsRoute(req('GET', '/api/quotations', cA))).status === 401, 'logout { all: true } revoca sesión A');
    check((await quotationsRoute(req('GET', '/api/quotations', cB))).status === 401, 'logout { all: true } revoca sesión B');

    // POST /api/auth/password (usuarios internos)
    check(
      (await changePassword(null, creds.wrong, creds.updated)).status === 401,
      'POST /api/auth/password exige sesión (401)'
    );
    check(
      (await changePassword(distCookie, creds.dist, creds.updated)).status === 403,
      'POST /api/auth/password rechaza rol DISTRIBUIDOR (403)'
    );

    const dev1 = cookieFrom(await loginAs(tienda.email, creds.store));
    const dev2 = cookieFrom(await loginAs(tienda.email, creds.store));
    check(
      (await changePassword(dev1, creds.wrong, creds.updated)).status === 403,
      'POST /api/auth/password rechaza contraseña actual incorrecta (403)'
    );
    check(
      (await changePassword(dev1, creds.store, creds.short)).status === 400,
      'POST /api/auth/password rechaza contraseña corta (400)'
    );
    check(
      (await changePassword(dev1, creds.store, creds.store)).status === 400,
      'POST /api/auth/password rechaza misma contraseña (400)'
    );
    const pwRes = await changePassword(dev1, creds.store, creds.updated);
    check(pwRes.status === 200, 'POST /api/auth/password cambia contraseña de TIENDA (200)');
    const dev1New = cookieFrom(pwRes);
    check(!!dev1New && dev1New !== dev1, 'POST /api/auth/password emite nueva cookie');
    check((await quotationsRoute(req('GET', '/api/quotations', dev1))).status === 401, 'cookie anterior al cambio queda revocada (401)');
    check((await quotationsRoute(req('GET', '/api/quotations', dev2))).status === 401, 'sesión de otro dispositivo queda revocada (401)');
    check((await quotationsRoute(req('GET', '/api/quotations', dev1New))).status === 200, 'nueva cookie sigue funcionando (200)');

    // ADMIN resetPassword revoca sesiones previas
    const resetRes = await patchUserRoute(req('PATCH', `/api/users/${tienda.id}`, adminCookie, { resetPassword: true }), P(tienda.id));
    check(resetRes.status === 200, 'ADMIN restablece contraseña de usuario (200)');
    check((await quotationsRoute(req('GET', '/api/quotations', dev1New))).status === 401, 'resetPassword revoca sesión activa (401)');

    // ADMIN desactiva usuario -> revoca sesiones previas
    const dev3 = `${SESSION_COOKIE}=${await createSession({
      id: tienda.id,
      role: 'TIENDA',
      passwordHash: (await db.user.findUniqueOrThrow({ where: { id: tienda.id } })).passwordHash,
    })}`;
    check((await quotationsRoute(req('GET', '/api/quotations', dev3))).status === 200, 'sesión nueva activa antes de desactivar');
    const deactivateRes = await patchUserRoute(req('PATCH', `/api/users/${tienda.id}`, adminCookie, { active: false }), P(tienda.id));
    check(deactivateRes.status === 200, 'ADMIN desactiva usuario (200)');
    const dbSessAfterOff = await db.session.count({ where: { userId: tienda.id, revokedAt: null } });
    check(dbSessAfterOff === 0, 'desactivar usuario revoca sus sesiones en BD');
    check((await quotationsRoute(req('GET', '/api/quotations', dev3))).status === 401, 'sesión de usuario desactivado responde 401');

    // Respaldo JSON excluye User y Session
    const dump = await exportDatabaseJson();
    check(
      dump.excludedModels.models.includes('User') && dump.excludedModels.models.includes('Session'),
      'exportDatabaseJson() excluye User y Session en excludedModels'
    );
    check(
      !('user' in dump.data) && !('session' in dump.data),
      'exportDatabaseJson() no incluye filas de User ni Session en data'
    );
  } finally {
    await db.session.deleteMany({ where: { userId: { in: createdUserIds } } });
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
    console.log('\nlimpieza: datos ZZ-E2E de seguridad eliminados');
  }

  console.log(`\n${passed} ok, ${failures} fallo(s)`);
  console.log(failures === 0 ? 'E2E SEGURIDAD — TODO OK' : 'E2E SEGURIDAD — CON FALLOS');
  process.exit(failures === 0 ? 0 : 1);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
