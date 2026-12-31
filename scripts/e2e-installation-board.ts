/* E2E: levantamientos de obra, tablero de instalaciones y uploads autenticados (#64).
   Verifica:
   - /api/uploads y /api/uploads/[...path]: RBAC (401/403), magic-bytes (400),
     traversal (400), subida multipart + firma PNG dataUrl (201) y descarga autenticada.
   - Measurements CRUD + zonas + fotos + regla auto:measure + evento LEVANTAMIENTO en calendario.
   - Installations upsert/patch: rechazo de MAQUILA y DISTRIBUIDOR (400), cubetas del tablero
     (SIN_AGENDAR, VENCIDA, HOY, PROXIMA, COMPLETADA), evento INSTALACION en calendario,
     cierre con fotos ANTES/DESPUES + firma, sincronización de Quotation.installationCompletedAt
     y registro en AuditLog.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-install.db bun scripts/e2e-installation-board.ts */
import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { deleteUploadByUrl } from '@/lib/server/uploads';
import { POST as uploadPost } from '@/app/api/uploads/route';
import { GET as uploadGet } from '@/app/api/uploads/[...path]/route';
import { GET as measurementsGet, POST as measurementsPost } from '@/app/api/measurements/route';
import {
  GET as measurementGetById,
  PATCH as measurementPatch,
  DELETE as measurementDelete,
} from '@/app/api/measurements/[id]/route';
import { GET as installationsGet, POST as installationsPost } from '@/app/api/installations/route';
import { GET as installationGetById, PATCH as installationPatch } from '@/app/api/installations/[id]/route';
import { GET as calendarRoute } from '@/app/api/calendar/route';
import { syncAutoTasks } from '@/lib/server/tasks/auto';
import { addDaysIso, todayIsoDate } from '@/lib/tasks';
import { monthGridRange, type CalendarResponseDTO } from '@/lib/calendar-events';
import type { InstallationBoardItemDTO, InstallationBucket } from '@/lib/installation-board';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una base temporal (DATABASE_URL=file:/tmp/copia.db)');
  process.exit(2);
}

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

// 1x1 transparent PNG válido
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG.toString('base64')}`;

const makeJsonReq = (path: string, method: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const makeMultipartReq = (cookie: string | null, file: File, category: string) => {
  const form = new FormData();
  form.append('file', file);
  form.append('category', category);
  return new NextRequest('http://localhost:3000/api/uploads', {
    method: 'POST',
    headers: cookie ? { cookie } : {},
    body: form,
  });
};

const stamp = Date.now();
const today = todayIsoDate();
const yesterday = addDaysIso(today, -1);
const tomorrow = addDaysIso(today, 1);
const [ty, tm] = today.split('-').map(Number);
const currentGrid = monthGridRange(ty, tm);

const createdUrls: string[] = [];
const userIds: string[] = [];
const clientIds: string[] = [];
const quotationIds: string[] = [];
const measurementIds: string[] = [];
const taskIds: string[] = [];
const auditEntityIds: string[] = [];

async function main() {
  await db.settings.upsert({
    where: { id: 'default' },
    update: { taskRuleMeasure: true },
    create: { id: 'default', taskRuleMeasure: true },
  });

  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, idx: string) => {
    const runtimePwd = randomBytes(12).toString('base64url');
    const passwordHash = await hashPassword(runtimePwd);
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-INST ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = c.id;
      clientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-INST ${label}`,
        email: `zz-inst-${label.toLowerCase()}-${stamp}-${idx}@test.local`,
        passwordHash,
        role,
        clientId,
      },
    });
    userIds.push(u.id);
    const token = await createSession({ id: u.id, role, passwordHash });
    return { user: u, cookie: `nahu_session=${token}`, clientId };
  };

  const admin = await makeUser('ADMIN', 'Admin', '01');
  const tienda = await makeUser('TIENDA', 'Tienda', '02');
  const cliente = await makeUser('CLIENTE', 'Cliente', '03');
  const dist = await makeUser('DISTRIBUIDOR', 'Dist', '04');

  // ── 1) Uploads autenticados y seguridad ───────────────────────────────────
  const fakeFile = new File([Buffer.from('not an image at all')], 'hack.png', { type: 'image/png' });
  const pngFile = new File([TINY_PNG], 'obra.png', { type: 'image/png' });

  check((await uploadPost(makeMultipartReq(null, pngFile, 'measurements'))).status === 401, 'upload POST sin sesión -> 401');
  check((await uploadPost(makeMultipartReq(cliente.cookie, pngFile, 'measurements'))).status === 403, 'upload POST CLIENTE -> 403');
  check((await uploadPost(makeMultipartReq(dist.cookie, pngFile, 'measurements'))).status === 403, 'upload POST DISTRIBUIDOR -> 403');
  check((await uploadPost(makeMultipartReq(tienda.cookie, fakeFile, 'measurements'))).status === 400, 'upload rechaza magic bytes falsos -> 400');

  const okPhotoRes = await uploadPost(makeMultipartReq(tienda.cookie, pngFile, 'measurements'));
  const okPhoto = (await okPhotoRes.json()) as { url: string; category: string; filename: string; mime: string };
  check(okPhotoRes.status === 201 && okPhoto.url.startsWith('/api/uploads/measurements/'), 'upload multipart PNG -> 201');
  if (okPhoto.url) createdUrls.push(okPhoto.url);

  const beforeRes = await uploadPost(makeMultipartReq(admin.cookie, pngFile, 'installations'));
  const beforePhoto = (await beforeRes.json()) as { url: string };
  check(beforeRes.status === 201 && beforePhoto.url.startsWith('/api/uploads/installations/'), 'upload foto ANTES -> 201');
  if (beforePhoto.url) createdUrls.push(beforePhoto.url);

  const afterRes = await uploadPost(makeMultipartReq(admin.cookie, pngFile, 'installations'));
  const afterPhoto = (await afterRes.json()) as { url: string };
  check(afterRes.status === 201 && afterPhoto.url.startsWith('/api/uploads/installations/'), 'upload foto DESPUES -> 201');
  if (afterPhoto.url) createdUrls.push(afterPhoto.url);

  const sigRes = await uploadPost(
    makeJsonReq('/api/uploads', 'POST', tienda.cookie, { dataUrl: TINY_PNG_DATA_URL, category: 'signatures' })
  );
  const sigPhoto = (await sigRes.json()) as { url: string };
  check(sigRes.status === 201 && sigPhoto.url.startsWith('/api/uploads/signatures/'), 'upload firma dataUrl PNG -> 201');
  if (sigPhoto.url) createdUrls.push(sigPhoto.url);

  const badSigRes = await uploadPost(
    makeJsonReq('/api/uploads', 'POST', tienda.cookie, { dataUrl: 'data:text/html;base64,PGI+', category: 'signatures' })
  );
  check(badSigRes.status === 400, 'upload firma rechaza MIME no PNG -> 400');

  const photoSegs = okPhoto.url.replace('/api/uploads/', '').split('/');
  check(
    (await uploadGet(makeJsonReq(okPhoto.url, 'GET', null), { params: Promise.resolve({ path: photoSegs }) })).status === 401,
    'upload GET sin sesión -> 401'
  );
  check(
    (await uploadGet(makeJsonReq(okPhoto.url, 'GET', cliente.cookie), { params: Promise.resolve({ path: photoSegs }) })).status === 403,
    'upload GET CLIENTE -> 403'
  );
  check(
    (await uploadGet(makeJsonReq(okPhoto.url, 'GET', dist.cookie), { params: Promise.resolve({ path: photoSegs }) })).status === 403,
    'upload GET DISTRIBUIDOR -> 403'
  );
  check(
    (
      await uploadGet(makeJsonReq('/api/uploads/measurements/../../etc/passwd', 'GET', admin.cookie), {
        params: Promise.resolve({ path: ['measurements', '..', '..', 'etc', 'passwd'] }),
      })
    ).status === 400,
    'upload GET bloquea path traversal -> 400'
  );

  const goodGetRes = await uploadGet(makeJsonReq(okPhoto.url, 'GET', tienda.cookie), {
    params: Promise.resolve({ path: photoSegs }),
  });
  const gotBytes = Buffer.from(await goodGetRes.arrayBuffer());
  check(
    goodGetRes.status === 200 &&
      gotBytes.equals(TINY_PNG) &&
      goodGetRes.headers.get('X-Content-Type-Options') === 'nosniff',
    'upload GET autenticado devuelve bytes exactos + nosniff'
  );

  // ── 2) Levantamientos (Measurements) + auto-task + Calendario ─────────────
  const crmClient = await db.client.create({
    data: {
      name: `ZZ-INST Obra ${stamp}`,
      kind: 'PARTICULAR',
      phone: `55${String(stamp).slice(-6)}99`,
      address: 'Av. Reforma 100',
    },
  });
  clientIds.push(crmClient.id);

  check((await measurementsGet(makeJsonReq('/api/measurements', 'GET', null))).status === 401, 'measurements GET sin sesión -> 401');
  check((await measurementsGet(makeJsonReq('/api/measurements', 'GET', cliente.cookie))).status === 403, 'measurements GET CLIENTE -> 403');

  const mCreateRes = await measurementsPost(
    makeJsonReq('/api/measurements', 'POST', tienda.cookie, {
      clientId: crmClient.id,
      title: `Cocina obra ${stamp}`,
      address: 'Av. Reforma 100',
      scheduledDate: yesterday,
      scheduledTime: '10:30',
      assigneeName: 'Carlos Medidor',
      notes: 'Revisar plomería',
      photos: [{ url: okPhoto.url, stage: 'OBRA', caption: 'Muro norte' }],
      items: [
        { zone: 'Muro A', widthMm: 3200, heightMm: 2450, depthMm: 600, notes: 'Escuadra ok' },
        { zone: 'Isla', widthMm: 1800, heightMm: 900, depthMm: 950, notes: '' },
      ],
    })
  );
  const mCreateJson = (await mCreateRes.json()) as { measurement: { id: string; items: unknown[]; photos: unknown[] } };
  check(
    mCreateRes.status === 201 && mCreateJson.measurement.items.length === 2 && mCreateJson.measurement.photos.length === 1,
    'POST /api/measurements guarda zonas y fotos'
  );
  const measId = mCreateJson.measurement.id;
  measurementIds.push(measId);
  auditEntityIds.push(measId);

  const mGetRes = await measurementGetById(makeJsonReq(`/api/measurements/${measId}`, 'GET', admin.cookie), {
    params: Promise.resolve({ id: measId }),
  });
  check(mGetRes.status === 200, 'GET /api/measurements/[id] -> 200');

  // Auto-task MEASURE se genera para levantamiento abierto
  const sync1 = await syncAutoTasks();
  const autoMeasureTask = await db.task.findUnique({ where: { autoKey: `auto:measure:${measId}` } });
  if (autoMeasureTask) taskIds.push(autoMeasureTask.id);
  check(
    Boolean(autoMeasureTask && autoMeasureTask.status !== 'HECHA' && autoMeasureTask.dueDate === yesterday),
    'syncAutoTasks crea tarea MEASURE para levantamiento abierto',
    `created=${sync1.created}`
  );

  // Calendario incluye evento LEVANTAMIENTO vencido
  const calBeforeRes = await calendarRoute(
    makeJsonReq(`/api/calendar?from=${currentGrid.from}&to=${currentGrid.to}`, 'GET', admin.cookie)
  );
  const calBefore = (await calBeforeRes.json()) as CalendarResponseDTO;
  const calMeas = [...calBefore.events, ...calBefore.overdue].find(
    (e) => e.kind === 'LEVANTAMIENTO' && e.id === `med-${measId}`
  );
  check(Boolean(calMeas && calMeas.overdue === true), 'Calendario emite LEVANTAMIENTO vencido');

  // Completar levantamiento -> cierra auto-task
  const mDoneRes = await measurementPatch(
    makeJsonReq(`/api/measurements/${measId}`, 'PATCH', tienda.cookie, { status: 'REALIZADA' }),
    { params: Promise.resolve({ id: measId }) }
  );
  check(mDoneRes.status === 200, 'PATCH /api/measurements/[id] REALIZADA -> 200');
  await syncAutoTasks();
  const closedMeasureTask = await db.task.findUnique({ where: { autoKey: `auto:measure:${measId}` } });
  check(closedMeasureTask?.status === 'HECHA', 'syncAutoTasks cierra tarea MEASURE al marcar REALIZADA');

  // Crear y borrar segundo levantamiento para verificar DELETE
  const mDelCreate = await measurementsPost(
    makeJsonReq('/api/measurements', 'POST', tienda.cookie, {
      clientId: crmClient.id,
      title: `Temporal ${stamp}`,
      scheduledDate: tomorrow,
    })
  );
  const mDelId = ((await mDelCreate.json()) as { measurement: { id: string } }).measurement.id;
  auditEntityIds.push(mDelId);
  const mDelRes = await measurementDelete(makeJsonReq(`/api/measurements/${mDelId}`, 'DELETE', admin.cookie), {
    params: Promise.resolve({ id: mDelId }),
  });
  check(mDelRes.status === 200, 'DELETE /api/measurements/[id] -> 200');

  // ── 3) Instalaciones (tablero, restricciones, calendario, cierre con firma) ─
  const makeOrder = async (suffix: string, kind: 'MUEBLE' | 'MAQUILA', source: 'TIENDA' | 'DISTRIBUIDOR', includesInstallation: boolean) => {
    const q = await db.quotation.create({
      data: {
        folio: `ZZ-INST-${suffix}-${stamp}`,
        orderCode: `PED-INST-${suffix}-${String(stamp).slice(-5)}`,
        kind,
        source,
        status: 'PRODUCCION',
        clientId: crmClient.id,
        clientName: crmClient.name,
        includesInstallation,
        totalWithIva: 15000,
      },
    });
    quotationIds.push(q.id);
    return q;
  };

  const qUnscheduled = await makeOrder('SA', 'MUEBLE', 'TIENDA', true);
  const qOverdue = await makeOrder('VE', 'MUEBLE', 'TIENDA', true);
  const qToday = await makeOrder('HO', 'MUEBLE', 'TIENDA', true);
  const qNext = await makeOrder('PR', 'MUEBLE', 'TIENDA', true);
  const qMaquila = await makeOrder('MQ', 'MAQUILA', 'TIENDA', true);
  const qDist = await makeOrder('DS', 'MUEBLE', 'DISTRIBUIDOR', true);

  check(
    (await installationsPost(makeJsonReq('/api/installations', 'POST', tienda.cookie, { quotationId: qMaquila.id, scheduledDate: today }))).status === 400,
    'POST /api/installations rechaza MAQUILA -> 400'
  );
  check(
    (await installationsPost(makeJsonReq('/api/installations', 'POST', tienda.cookie, { quotationId: qDist.id, scheduledDate: today }))).status === 400,
    'POST /api/installations rechaza DISTRIBUIDOR -> 400'
  );
  check(
    (await installationsGet(makeJsonReq('/api/installations', 'GET', dist.cookie))).status === 403,
    'GET /api/installations DISTRIBUIDOR -> 403'
  );

  const upOverdueRes = await installationsPost(
    makeJsonReq('/api/installations', 'POST', tienda.cookie, {
      quotationId: qOverdue.id,
      scheduledDate: yesterday,
      scheduledTime: '09:00',
      crew: 'Equipo Norte',
      materials: 'Silicón, taquetes',
    })
  );
  const overdueInstId = ((await upOverdueRes.json()) as { installation: { id: string } }).installation.id;
  auditEntityIds.push(overdueInstId);

  const upTodayRes = await installationsPost(
    makeJsonReq('/api/installations', 'POST', tienda.cookie, {
      quotationId: qToday.id,
      scheduledDate: today,
      scheduledTime: '14:00',
      crew: 'Equipo Centro',
    })
  );
  const todayInstId = ((await upTodayRes.json()) as { installation: { id: string } }).installation.id;
  auditEntityIds.push(todayInstId);

  const upNextRes = await installationsPost(
    makeJsonReq('/api/installations', 'POST', tienda.cookie, {
      quotationId: qNext.id,
      scheduledDate: tomorrow,
      crew: 'Equipo Sur',
    })
  );
  const nextInstId = ((await upNextRes.json()) as { installation: { id: string } }).installation.id;
  auditEntityIds.push(nextInstId);

  const boardRes = await installationsGet(makeJsonReq('/api/installations', 'GET', admin.cookie));
  const board = (await boardRes.json()) as { buckets: Record<InstallationBucket, InstallationBoardItemDTO[]> };
  const inBucket = (b: InstallationBucket, qId: string) => board.buckets[b].some((it) => it.quotationId === qId);

  check(
    boardRes.status === 200 &&
      inBucket('SIN_AGENDAR', qUnscheduled.id) &&
      inBucket('VENCIDA', qOverdue.id) &&
      inBucket('HOY', qToday.id) &&
      inBucket('PROXIMA', qNext.id) &&
      !board.buckets.SIN_AGENDAR.some((it) => it.quotationId === qMaquila.id || it.quotationId === qDist.id),
    'GET /api/installations clasifica cubetas correctamente y excluye MAQUILA/DISTRIBUIDOR'
  );

  // Calendario incluye INSTALACION vencida y de hoy
  const calInstRes = await calendarRoute(
    makeJsonReq(`/api/calendar?from=${currentGrid.from}&to=${currentGrid.to}`, 'GET', admin.cookie)
  );
  const calInst = (await calInstRes.json()) as CalendarResponseDTO;
  const allInstEvents = [...calInst.events, ...calInst.overdue].filter((e) => e.kind === 'INSTALACION');
  check(
    allInstEvents.some((e) => e.quotationId === qOverdue.id && e.overdue === true) &&
      allInstEvents.some((e) => e.quotationId === qToday.id && e.overdue === false),
    'Calendario emite eventos INSTALACION (vencida y hoy)'
  );

  // GET por ID y cierre con fotos ANTES/DESPUES + firma
  check(
    (
      await installationGetById(makeJsonReq(`/api/installations/${todayInstId}`, 'GET', tienda.cookie), {
        params: Promise.resolve({ id: todayInstId }),
      })
    ).status === 200,
    'GET /api/installations/[id] -> 200'
  );

  const completeRes = await installationPatch(
    makeJsonReq(`/api/installations/${todayInstId}`, 'PATCH', tienda.cookie, {
      status: 'COMPLETADA',
      photos: [
        { url: beforePhoto.url, stage: 'ANTES', caption: 'Antes' },
        { url: afterPhoto.url, stage: 'DESPUES', caption: 'Después' },
      ],
      signatureUrl: sigPhoto.url,
      signedBy: 'María Cliente',
      notes: 'Entregado sin pendientes',
    }),
    { params: Promise.resolve({ id: todayInstId }) }
  );
  const completeJson = (await completeRes.json()) as {
    installation: { status: string; photos: unknown[]; signatureUrl: string; signedBy: string; completedAt: string | null };
  };
  check(
    completeRes.status === 200 &&
      completeJson.installation.status === 'COMPLETADA' &&
      completeJson.installation.photos.length === 2 &&
      completeJson.installation.signatureUrl === sigPhoto.url &&
      completeJson.installation.signedBy === 'María Cliente' &&
      Boolean(completeJson.installation.completedAt),
    'PATCH /api/installations/[id] cierra con fotos ANTES/DESPUES y firma'
  );

  const syncedQuote = await db.quotation.findUnique({ where: { id: qToday.id } });
  check(
    Boolean(syncedQuote?.installationCompletedAt && syncedQuote.installerName === 'Equipo Centro'),
    'Cierre de instalación sincroniza Quotation.installationCompletedAt e installerName'
  );

  const boardAfter = ((await (await installationsGet(makeJsonReq('/api/installations', 'GET', admin.cookie))).json()) as {
    buckets: Record<InstallationBucket, InstallationBoardItemDTO[]>;
  });
  check(
    boardAfter.buckets.COMPLETADA.some((it) => it.quotationId === qToday.id),
    'Instalación completada pasa a cubeta COMPLETADA'
  );

  const auditCount = await db.auditLog.count({
    where: { entityId: { in: auditEntityIds } },
  });
  check(auditCount >= 5, 'AuditLog registra acciones de mediciones e instalaciones', `count=${auditCount}`);
}

main()
  .catch((e) => {
    failures++;
    console.error('ERROR INESPERADO:', e);
  })
  .finally(async () => {
    for (const url of createdUrls) {
      await deleteUploadByUrl(url);
    }
    if (taskIds.length) await db.task.deleteMany({ where: { id: { in: taskIds } } }).catch(() => {});
    if (measurementIds.length) await db.measurement.deleteMany({ where: { id: { in: measurementIds } } }).catch(() => {});
    if (quotationIds.length) await db.quotation.deleteMany({ where: { id: { in: quotationIds } } }).catch(() => {});
    if (auditEntityIds.length) await db.auditLog.deleteMany({ where: { entityId: { in: auditEntityIds } } }).catch(() => {});
    if (userIds.length) await db.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    if (clientIds.length) await db.client.deleteMany({ where: { id: { in: clientIds } } }).catch(() => {});
    await db.$disconnect();
    console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
    process.exit(failures > 0 ? 1 : 0);
  });
