/* E2E: líneas de producto (filtro de 2 niveles). Crear con duplicados sin importar mayúsculas, permisos,
   asignar línea a un mueble, catálogo con `lines`, borrar solo si está vacía. Datos temporales ZZ-E2E.
   Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db npx tsx scripts/e2e-furniture-lines.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as listLines, POST as postLine } from '@/app/api/furniture-lines/route';
import { PATCH as patchLine, DELETE as deleteLine } from '@/app/api/furniture-lines/[id]/route';
import { GET as getCatalog } from '@/app/api/catalog/route';
import { PUT as putFurniture } from '@/app/api/furniture/[id]/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una COPIA (DATABASE_URL=file:/ruta/copia.db)');
  process.exit(2);
}

let failures = 0;
function check(cond: boolean, msg: string) {
  if (cond) console.log(`ok — ${msg}`);
  else {
    failures++;
    console.error(`FALLO — ${msg}`);
  }
}
const P = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response): Promise<any> => (await res.json().catch(() => null)) ?? {};

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const mk = async (role: 'ADMIN' | 'TIENDA', tag: string) => {
    const u = await db.user.create({
      data: { name: `ZZ-E2E ${tag}`, email: `zz-e2e-lines-${tag}-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role },
    });
    return `nahu_session=${await createSession({ id: u.id, role, passwordHash: u.passwordHash })}`;
  };
  const admin = await mk('ADMIN', 'admin');
  const tienda = await mk('TIENDA', 'tienda');
  const name = `ZZ-E2E Línea ${stamp}`;
  let lineId = '';
  try {
    const created = await postLine(req('POST', '/api/furniture-lines', admin, { name }));
    const line = await json(created);
    lineId = line.id;
    check(created.status === 201 && line.name === name, 'ADMIN crea una línea (201)');

    const dup = await postLine(req('POST', '/api/furniture-lines', admin, { name: name.toLowerCase() }));
    check(dup.status === 409, 'Nombre duplicado sin importar mayúsculas → 409');

    const blank = await postLine(req('POST', '/api/furniture-lines', admin, { name: '   ' }));
    check(blank.status === 400, 'Nombre vacío → 400');

    const denied = await postLine(req('POST', '/api/furniture-lines', tienda, { name: `${name} x` }));
    check(denied.status === 403, 'TIENDA no puede crear líneas (403)');
    const anon = await postLine(req('POST', '/api/furniture-lines', null, { name: `${name} y` }));
    check(anon.status === 401 || anon.status === 403, 'Sin sesión no puede crear líneas');

    const list = await json(await listLines(req('GET', '/api/furniture-lines', tienda)));
    check(Array.isArray(list) && list.some((l: { id: string }) => l.id === lineId), 'TIENDA lista las líneas');

    const catalog = await json(await getCatalog(req('GET', '/api/catalog', tienda)));
    check(Array.isArray(catalog.lines) && catalog.lines.some((l: { id: string }) => l.id === lineId), 'El catálogo incluye `lines`');
    check(catalog.furniture.every((f: { lineId: string | null }) => 'lineId' in f), 'Cada mueble del catálogo expone `lineId`');

    // Asignar la línea a un mueble y verificar que impide borrarla
    const f = await db.furniture.findFirstOrThrow({ include: { pieces: true, hardwareItems: true }, orderBy: { order: 'asc' } });
    const original = f.lineId;
    const put = await putFurniture(
      req('PUT', `/api/furniture/${f.id}`, admin, {
        code: f.code, name: f.name, category: f.category, lineId, width: f.width, height: f.height, depth: f.depth,
        appliesCountertop: f.appliesCountertop, countertopWidthM: f.countertopWidthM,
        pieces: f.pieces.map((p) => ({ ...p })), hardware: f.hardwareItems.map((h) => ({ hardwareId: h.hardwareId, qty: h.qty })),
      }),
      P(f.id)
    );
    check(put.status === 200, 'PUT de mueble acepta lineId');
    check((await db.furniture.findUniqueOrThrow({ where: { id: f.id } })).lineId === lineId, 'El mueble queda en la nueva línea');

    const del409 = await deleteLine(req('DELETE', `/api/furniture-lines/${lineId}`, admin), P(lineId));
    check(del409.status === 409, 'No se borra una línea con muebles (409)');

    const off = await json(await patchLine(req('PATCH', `/api/furniture-lines/${lineId}`, admin, { active: false }), P(lineId)));
    check(off.active === false, 'PATCH desactiva la línea');

    await db.furniture.update({ where: { id: f.id }, data: { lineId: original } });
    const del = await deleteLine(req('DELETE', `/api/furniture-lines/${lineId}`, admin), P(lineId));
    check(del.status === 200 && (await db.furnitureLine.count({ where: { id: lineId } })) === 0, 'Línea vacía se borra');
  } finally {
    if (lineId) await db.furnitureLine.deleteMany({ where: { id: lineId } }).catch(() => null);
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-lines-' } } });
  }
  console.log(failures === 0 ? '\nTODO OK' : `\n${failures} fallo(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
