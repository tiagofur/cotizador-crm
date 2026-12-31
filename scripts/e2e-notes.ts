/* E2E: notas internas cronológicas y aislamiento estricto de PDF y portal.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-notes.db bun scripts/e2e-notes.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as listNotesRoute, POST as postNoteRoute } from '@/app/api/notes/route';
import { PATCH as patchNoteRoute, DELETE as deleteNoteRoute } from '@/app/api/notes/[id]/route';
import { GET as quotationPdfRoute } from '@/app/api/quotations/[id]/pdf/route';
import { GET as listPortalProjectsRoute } from '@/app/api/portal/distributor/projects/route';
import { GET as getPortalProjectRoute } from '@/app/api/portal/distributor/projects/[id]/route';
import { GET as portalProjectPdfRoute } from '@/app/api/portal/distributor/projects/[id]/pdf/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una base temporal (DATABASE_URL=file:/tmp/copia.db)');
  process.exit(2);
}

type Json = Record<string, any>;
let passed = 0;
let failures = 0;

function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function call<T = Json>(res: Response): Promise<{ status: number; json: T }> {
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

const stamp = Date.now();
const SECRET_MARKER = 'SECRETO-INTERNO-NO-PDF-999';
const COMMERCIAL_NOTE = 'NOTA-COMERCIAL-PDF-UNICA';
const createdUserIds: string[] = [];
const createdClientIds: string[] = [];
const createdQuotationIds: string[] = [];
let createdFurnitureId: string | null = null;
let createdMaterialId: string | null = null;
let seededSettings = false;

async function main() {
  const hadSettings = await db.settings.findUnique({ where: { id: 'default' }, select: { id: true } });
  if (!hadSettings) {
    await db.settings.create({ data: { id: 'default', companyName: 'ZZ-E2E Notes Co' } });
    seededSettings = true;
  }

  const makeUser = async (
    role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR',
    label: string,
    idx: string
  ) => {
    const passwordHash = await hashPassword('ClaveSegura123!');
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const client = await db.client.create({
        data: {
          name: `ZZ-E2E ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = client.id;
      createdClientIds.push(client.id);
    }
    const user = await db.user.create({
      data: {
        name: `ZZ-E2E ${label}`,
        email: `zz-e2e-notes-${label.toLowerCase()}-${stamp}@test.local`,
        passwordHash,
        role,
        clientId,
      },
    });
    createdUserIds.push(user.id);
    const token = await createSession({ id: user.id, role, passwordHash });
    return { user, cookie: `nahu_session=${token}`, clientId };
  };

  const admin = await makeUser('ADMIN', 'Admin', '01');
  const tiendaA = await makeUser('TIENDA', 'TiendaA', '02');
  const tiendaB = await makeUser('TIENDA', 'TiendaB', '03');
  const cliente = await makeUser('CLIENTE', 'Cliente', '04');
  const dist = await makeUser('DISTRIBUIDOR', 'Dist', '05');

  const mat = await db.material.create({
    data: {
      name: `ZZ-E2E Notes Mat ${stamp}`,
      type: 'TABLERO',
      costPerM2: 300,
      edgeBandCostMl: 20,
      sheetWidth: 1220,
      sheetLength: 2440,
      sheetCost: 900,
    },
  });
  createdMaterialId = mat.id;

  const furn = await db.furniture.create({
    data: {
      code: `ZZ-E2E-NOT-${String(stamp).slice(-5)}`,
      name: 'ZZ-E2E Modulo Notes',
      category: 'Base',
      width: 600,
      height: 720,
      depth: 560,
      pieces: {
        create: { name: 'Lateral', qty: 2, length: 720, width: 560, materialId: mat.id },
      },
    },
  });
  createdFurnitureId = furn.id;

  const q = await db.quotation.create({
    data: {
      folio: `ZZ-NOT-${String(stamp).slice(-6)}`,
      kind: 'MUEBLE',
      source: 'TIENDA',
      clientName: `ZZ-E2E Cliente Nota ${stamp}`,
      finish: 'BLANCO',
      status: 'BORRADOR',
      notes: COMMERCIAL_NOTE,
      furnitureCost: 500,
      furnitureSale: 3000,
      ivaAmount: 480,
      totalWithIva: 3480,
      distributorFurniture: 1950,
      distributorIva: 312,
      distributorTotal: 2262,
      items: {
        create: {
          furnitureId: furn.id,
          code: furn.code,
          name: furn.name,
          width: 600,
          height: 720,
          depth: 560,
          qty: 1,
          unitCost: 500,
          unitPrice: 3000,
        },
      },
    },
  });
  createdQuotationIds.push(q.id);

  const distProject = await db.quotation.create({
    data: {
      folio: `ZZ-DPJ-${String(stamp).slice(-6)}`,
      kind: 'MUEBLE',
      source: 'DISTRIBUIDOR',
      clientId: dist.clientId,
      clientName: `ZZ-E2E Dist Final ${stamp}`,
      finish: 'BLANCO',
      status: 'BORRADOR',
      notes: COMMERCIAL_NOTE,
      furnitureCost: 500,
      furnitureSale: 3000,
      ivaAmount: 480,
      totalWithIva: 3480,
      distributorFurniture: 1950,
      distributorIva: 312,
      distributorTotal: 2262,
      customerSubtotal: 3000,
      customerIva: 480,
      customerTotal: 3480,
      items: {
        create: {
          furnitureId: furn.id,
          code: furn.code,
          name: furn.name,
          width: 600,
          height: 720,
          depth: 560,
          qty: 1,
          unitCost: 500,
          unitPrice: 3000,
        },
      },
    },
  });
  createdQuotationIds.push(distProject.id);

  // 1) Auth & validation
  check((await listNotesRoute(req('GET', `/api/notes?quotationId=${q.id}`, null))).status === 401, 'GET /api/notes sin sesión devuelve 401');
  check((await postNoteRoute(req('POST', '/api/notes', null, { quotationId: q.id, text: 'x' }))).status === 401, 'POST /api/notes sin sesión devuelve 401');

  for (const [label, cookie] of [['CLIENTE', cliente.cookie], ['DISTRIBUIDOR', dist.cookie]] as const) {
    check((await listNotesRoute(req('GET', `/api/notes?quotationId=${q.id}`, cookie))).status === 403, `GET /api/notes como ${label} devuelve 403`);
    check((await postNoteRoute(req('POST', '/api/notes', cookie, { quotationId: q.id, text: 'no' }))).status === 403, `POST /api/notes como ${label} devuelve 403`);
  }

  check((await listNotesRoute(req('GET', '/api/notes', tiendaA.cookie))).status === 400, 'GET /api/notes sin quotationId/taskId devuelve 400');
  check((await postNoteRoute(req('POST', '/api/notes', tiendaA.cookie, { quotationId: q.id, text: '   ' }))).status === 400, 'POST /api/notes con texto vacío devuelve 400');
  check((await postNoteRoute(req('POST', '/api/notes', tiendaA.cookie, { quotationId: 'no-existe-id', text: 'hola' }))).status === 404, 'POST /api/notes con cotización inexistente devuelve 404');

  // 2) Create / read / edit / permissions
  const rCreate = await call(await postNoteRoute(req('POST', '/api/notes', tiendaA.cookie, { quotationId: q.id, text: SECRET_MARKER })));
  check(rCreate.status === 201 && !!rCreate.json.note?.id, 'tiendaA crea nota interna (201)', String(rCreate.status));
  const noteId = rCreate.json.note.id as string;

  const rCreateDist = await call(await postNoteRoute(req('POST', '/api/notes', admin.cookie, { quotationId: distProject.id, text: SECRET_MARKER })));
  check(rCreateDist.status === 201, 'ADMIN crea nota interna en proyecto de distribuidor (201)', String(rCreateDist.status));

  for (const [label, cookie] of [['CLIENTE', cliente.cookie], ['DISTRIBUIDOR', dist.cookie]] as const) {
    check((await patchNoteRoute(req('PATCH', `/api/notes/${noteId}`, cookie, { text: 'hack' }), { params: Promise.resolve({ id: noteId }) })).status === 403, `PATCH /api/notes/[id] como ${label} devuelve 403`);
    check((await deleteNoteRoute(req('DELETE', `/api/notes/${noteId}`, cookie), { params: Promise.resolve({ id: noteId }) })).status === 403, `DELETE /api/notes/[id] como ${label} devuelve 403`);
  }

  const rList = await call<{ notes: Array<{ id: string; text: string }> }>(await listNotesRoute(req('GET', `/api/notes?quotationId=${q.id}`, tiendaA.cookie)));
  check(rList.status === 200 && rList.json.notes.length === 1 && rList.json.notes[0].text === SECRET_MARKER, 'GET /api/notes lista la nota creada');

  const rEditOwn = await call(await patchNoteRoute(req('PATCH', `/api/notes/${noteId}`, tiendaA.cookie, { text: `${SECRET_MARKER}-EDITADA` }), { params: Promise.resolve({ id: noteId }) }));
  check(rEditOwn.status === 200 && rEditOwn.json.note?.editedAt !== null && rEditOwn.json.note?.editedBy === tiendaA.user.name, 'tiendaA edita su propia nota y marca editedAt/editedBy');

  check((await patchNoteRoute(req('PATCH', `/api/notes/${noteId}`, tiendaB.cookie, { text: 'otro' }), { params: Promise.resolve({ id: noteId }) })).status === 403, 'tiendaB NO puede editar nota de tiendaA (403)');
  check((await deleteNoteRoute(req('DELETE', `/api/notes/${noteId}`, tiendaB.cookie), { params: Promise.resolve({ id: noteId }) })).status === 403, 'tiendaB NO puede borrar nota de tiendaA (403)');

  const rAdminEdit = await call(await patchNoteRoute(req('PATCH', `/api/notes/${noteId}`, admin.cookie, { text: `${SECRET_MARKER}-ADMIN` }), { params: Promise.resolve({ id: noteId }) }));
  check(rAdminEdit.status === 200 && rAdminEdit.json.note?.editedBy === admin.user.name, 'ADMIN puede editar nota de otro usuario');

  // 3) Isolation from Quotation.notes, PDFs, and distributor portal
  const qFresh = await db.quotation.findUniqueOrThrow({ where: { id: q.id }, select: { notes: true } });
  check(qFresh.notes === COMMERCIAL_NOTE, 'Quotation.notes comercial permanece intacto');

  const pdfRes = await quotationPdfRoute(req('GET', `/api/quotations/${q.id}/pdf`, tiendaA.cookie), { params: Promise.resolve({ id: q.id }) });
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  check(pdfRes.status === 200 && pdfRes.headers.get('content-type')?.includes('application/pdf') === true, 'PDF comercial responde 200 application/pdf', String(pdfRes.status));
  check(!pdfBuf.toString('latin1').includes(SECRET_MARKER), 'PDF comercial NO contiene notas internas');

  const portalListRes = await listPortalProjectsRoute(req('GET', '/api/portal/distributor/projects', dist.cookie));
  const portalListText = await portalListRes.text();
  check(portalListRes.status === 200 && !portalListText.includes(SECRET_MARKER) && !portalListText.includes('internalNotes'), 'GET /api/portal/distributor/projects NO expone notas internas', String(portalListRes.status));

  const portalDetailRes = await getPortalProjectRoute(req('GET', `/api/portal/distributor/projects/${distProject.id}`, dist.cookie), { params: Promise.resolve({ id: distProject.id }) });
  const portalDetailText = await portalDetailRes.text();
  check(portalDetailRes.status === 200 && !portalDetailText.includes(SECRET_MARKER) && !portalDetailText.includes('internalNotes'), 'GET /api/portal/distributor/projects/[id] NO expone notas internas', String(portalDetailRes.status));

  const portalPdfRes = await portalProjectPdfRoute(req('GET', `/api/portal/distributor/projects/${distProject.id}/pdf`, dist.cookie), { params: Promise.resolve({ id: distProject.id }) });
  const portalPdfBuf = Buffer.from(await portalPdfRes.arrayBuffer());
  check(portalPdfRes.status === 200 && portalPdfRes.headers.get('content-type')?.includes('application/pdf') === true, 'PDF de portal responde 200 application/pdf', String(portalPdfRes.status));
  check(!portalPdfBuf.toString('latin1').includes(SECRET_MARKER), 'PDF de portal NO contiene notas internas');

  // 4) Delete flows
  const rAdminDel = await deleteNoteRoute(req('DELETE', `/api/notes/${noteId}`, admin.cookie), { params: Promise.resolve({ id: noteId }) });
  check(rAdminDel.status === 200, 'ADMIN puede borrar nota de otro usuario');
  const rAfterDel = await call<{ notes: unknown[] }>(await listNotesRoute(req('GET', `/api/notes?quotationId=${q.id}`, tiendaA.cookie)));
  check(rAfterDel.json.notes.length === 0, 'Lista queda vacía tras borrar la nota');

  const rOwn2 = await call(await postNoteRoute(req('POST', '/api/notes', tiendaA.cookie, { quotationId: q.id, text: 'nota propia temporal' })));
  const own2Id = rOwn2.json.note.id as string;
  check((await deleteNoteRoute(req('DELETE', `/api/notes/${own2Id}`, tiendaA.cookie), { params: Promise.resolve({ id: own2Id }) })).status === 200, 'tiendaA puede borrar su propia nota');
}

try {
  await main();
} finally {
  await db.note.deleteMany({ where: { quotationId: { in: createdQuotationIds } } }).catch(() => {});
  await db.quotation.deleteMany({ where: { id: { in: createdQuotationIds } } }).catch(() => {});
  await db.session.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  await db.client.deleteMany({ where: { id: { in: createdClientIds } } }).catch(() => {});
  if (createdFurnitureId) await db.furniture.delete({ where: { id: createdFurnitureId } }).catch(() => {});
  if (createdMaterialId) await db.material.delete({ where: { id: createdMaterialId } }).catch(() => {});
  if (seededSettings) await db.settings.delete({ where: { id: 'default' } }).catch(() => {});
  console.log('\nlimpieza: datos ZZ-E2E eliminados');
}

if (failures > 0) {
  console.error(`\n${failures} FALLO(S), ${passed} OK`);
  process.exit(1);
}
console.log(`\nE2E NOTAS INTERNAS COMPLETO — ${passed} verificaciones OK`);
