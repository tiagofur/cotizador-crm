/* E2E: sistema completo de Tareas (subtareas, notas, RBAC, aislamiento entre TIENDA,
   puente transaccional/idempotente al CRM con conflicto 409, y Client.ownerId).
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-tasks.db bun scripts/e2e-tasks.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as listTasksRoute, POST as createTaskRoute } from '@/app/api/tasks/route';
import { GET as getTaskRoute, PATCH as patchTaskRoute, DELETE as deleteTaskRoute } from '@/app/api/tasks/[id]/route';
import { PATCH as patchItemRoute } from '@/app/api/tasks/[id]/items/[itemId]/route';
import { POST as sendToCrmRoute } from '@/app/api/tasks/[id]/crm/route';
import { GET as peopleRoute } from '@/app/api/tasks/people/route';
import { GET as summaryRoute } from '@/app/api/tasks/summary/route';
import { GET as listNotesRoute, POST as postNoteRoute } from '@/app/api/notes/route';
import { PATCH as patchClientRoute } from '@/app/api/clients/[id]/route';
import { todayIsoDate } from '@/lib/tasks';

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
const createdUserIds: string[] = [];
const createdClientIds: string[] = [];
const createdTaskIds: string[] = [];

async function main() {
  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, idx: string) => {
    const passwordHash = await hashPassword('ClaveSegura123!');
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-E2E ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = c.id;
      createdClientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-E2E ${label}`,
        email: `zz-e2e-tasks-${label.toLowerCase()}-${stamp}@test.local`,
        passwordHash,
        role,
        clientId,
      },
    });
    createdUserIds.push(u.id);
    const token = await createSession({ id: u.id, role, passwordHash });
    return { user: u, cookie: `nahu_session=${token}`, clientId };
  };

  const admin = await makeUser('ADMIN', 'Admin', '01');
  const tiendaA = await makeUser('TIENDA', 'TiendaA', '02');
  const tiendaB = await makeUser('TIENDA', 'TiendaB', '03');
  const cliente = await makeUser('CLIENTE', 'Cliente', '04');
  const dist = await makeUser('DISTRIBUIDOR', 'Dist', '05');

  // 1) Portal / unauth RBAC on all /api/tasks* endpoints
  check((await listTasksRoute(req('GET', '/api/tasks', null))).status === 401, 'GET /api/tasks sin sesión devuelve 401');
  check((await peopleRoute(req('GET', '/api/tasks/people', null))).status === 401, 'GET /api/tasks/people sin sesión devuelve 401');
  check((await summaryRoute(req('GET', '/api/tasks/summary', null))).status === 401, 'GET /api/tasks/summary sin sesión devuelve 401');

  for (const [label, cookie] of [['CLIENTE', cliente.cookie], ['DISTRIBUIDOR', dist.cookie]] as const) {
    check((await listTasksRoute(req('GET', '/api/tasks', cookie))).status === 403, `GET /api/tasks como ${label} devuelve 403`);
    check((await createTaskRoute(req('POST', '/api/tasks', cookie, { title: 'no' }))).status === 403, `POST /api/tasks como ${label} devuelve 403`);
    check((await peopleRoute(req('GET', '/api/tasks/people', cookie))).status === 403, `GET /api/tasks/people como ${label} devuelve 403`);
    check((await summaryRoute(req('GET', '/api/tasks/summary', cookie))).status === 403, `GET /api/tasks/summary como ${label} devuelve 403`);
  }

  // 2) Create CRM client with ownerId assignment
  const crmClient = await db.client.create({
    data: {
      name: `ZZ-E2E Cliente Task ${stamp}`,
      kind: 'PROSPECTO',
      stage: 'CONTACTADO',
      nextFollowUpAt: new Date('2026-12-20T12:00:00.000Z'),
      lastContactAt: new Date('2026-12-01T12:00:00.000Z'),
    },
  });
  createdClientIds.push(crmClient.id);

  const rOwner = await call(
    await patchClientRoute(req('PATCH', `/api/clients/${crmClient.id}`, admin.cookie, { ownerId: tiendaA.user.id }), {
      params: Promise.resolve({ id: crmClient.id }),
    })
  );
  check(rOwner.status === 200 && rOwner.json.ownerId === tiendaA.user.id && rOwner.json.ownerName === tiendaA.user.name, 'PATCH /api/clients/[id] asigna ownerId correctamente');

  // 3) ADMIN creates task with subtasks assigned to tiendaA
  const today = todayIsoDate();
  const rCreate = await call(
    await createTaskRoute(
      req('POST', '/api/tasks', admin.cookie, {
        title: 'ZZ-E2E Llamar seguimiento',
        type: 'LLAMADA',
        priority: 'ALTA',
        dueDate: today,
        dueTime: '11:30',
        assigneeId: tiendaA.user.id,
        clientId: crmClient.id,
        items: ['Revisar medidas', 'Confirmar presupuesto'],
      })
    )
  );
  check(rCreate.status === 201 && rCreate.json.task?.items?.length === 2, 'ADMIN crea tarea con 2 subtareas asignada a tiendaA');
  const taskId = rCreate.json.task.id as string;
  const item1Id = rCreate.json.task.items[0].id as string;
  createdTaskIds.push(taskId);

  // 4) tiendaA reads, toggles subtask, adds internal note, completes & undoes
  const rGetA = await call(await getTaskRoute(req('GET', `/api/tasks/${taskId}`, tiendaA.cookie), { params: Promise.resolve({ id: taskId }) }));
  check(rGetA.status === 200 && rGetA.json.task?.id === taskId, 'tiendaA ve su tarea asignada');

  const rToggleItem = await call(
    await patchItemRoute(req('PATCH', `/api/tasks/${taskId}/items/${item1Id}`, tiendaA.cookie, { done: true }), {
      params: Promise.resolve({ id: taskId, itemId: item1Id }),
    })
  );
  check(rToggleItem.status === 200 && rToggleItem.json.task?.items?.[0]?.done === true, 'tiendaA marca subtarea como hecha');

  const rNote = await call(
    await postNoteRoute(req('POST', '/api/notes', tiendaA.cookie, { taskId, text: 'ZZ-E2E nota interna de tarea' }))
  );
  check(rNote.status === 201 && rNote.json.note?.taskId === taskId, 'tiendaA agrega nota interna ligada a la tarea');

  // 5) tiendaB isolation (403 on task, subtask, notes, CRM bridge; omitted from list)
  check((await getTaskRoute(req('GET', `/api/tasks/${taskId}`, tiendaB.cookie), { params: Promise.resolve({ id: taskId }) })).status === 403, 'tiendaB NO puede ver tarea de tiendaA (403)');
  check((await patchItemRoute(req('PATCH', `/api/tasks/${taskId}/items/${item1Id}`, tiendaB.cookie, { done: false }), { params: Promise.resolve({ id: taskId, itemId: item1Id }) })).status === 403, 'tiendaB NO puede editar subtarea de tiendaA (403)');
  check((await listNotesRoute(req('GET', `/api/notes?taskId=${taskId}`, tiendaB.cookie))).status === 403, 'tiendaB NO puede leer notas de tarea de tiendaA (403)');
  check((await sendToCrmRoute(req('POST', `/api/tasks/${taskId}/crm`, tiendaB.cookie, { interactionType: 'LLAMADA', content: 'hack' }), { params: Promise.resolve({ id: taskId }) })).status === 403, 'tiendaB NO puede enviar tarea de tiendaA al CRM (403)');

  const rListB = await call<{ tasks: Array<{ id: string }> }>(await listTasksRoute(req('GET', '/api/tasks', tiendaB.cookie)));
  check(!rListB.json.tasks.some((t) => t.id === taskId), 'GET /api/tasks para tiendaB omite tareas de tiendaA');

  // 6) Summary check
  const rSumA = await call(await summaryRoute(req('GET', '/api/tasks/summary?scope=mine', tiendaA.cookie)));
  check(rSumA.status === 200 && rSumA.json.today >= 1 && rSumA.json.open >= 1, 'GET /api/tasks/summary refleja la tarea de hoy');

  // 7) Complete & undo does NOT auto-create CRM Interaction
  const interactionsBefore = await db.interaction.count({ where: { clientId: crmClient.id } });
  const rDone = await call(await patchTaskRoute(req('PATCH', `/api/tasks/${taskId}`, tiendaA.cookie, { status: 'HECHA' }), { params: Promise.resolve({ id: taskId }) }));
  check(rDone.status === 200 && !!rDone.json.task?.completedAt, 'Completar tarea fija completedAt');
  check((await db.interaction.count({ where: { clientId: crmClient.id } })) === interactionsBefore, 'Completar tarea NO crea interacción CRM automáticamente');

  const rUndo = await call(await patchTaskRoute(req('PATCH', `/api/tasks/${taskId}`, tiendaA.cookie, { status: 'PENDIENTE' }), { params: Promise.resolve({ id: taskId }) }));
  check(rUndo.status === 200 && rUndo.json.task?.completedAt === null, 'Deshacer tarea limpia completedAt');

  // 8) CRM bridge: KEEP preserves nextFollowUpAt, idempotent replay, countsAsContact=false, 409 conflict, SET updates
  const rCrmKeep = await call(
    await sendToCrmRoute(
      req('POST', `/api/tasks/${taskId}/crm`, tiendaA.cookie, {
        kind: 'RESULTADO',
        interactionType: 'LLAMADA',
        content: 'Cliente atendió pero pidió reagendar',
        countsAsContact: false,
        followUpAction: 'KEEP',
      }),
      { params: Promise.resolve({ id: taskId }) }
    )
  );
  check(rCrmKeep.status === 201 && rCrmKeep.json.replay === false, 'POST /api/tasks/[id]/crm registra resultado en CRM (201)');
  const clientAfterKeep = await db.client.findUniqueOrThrow({ where: { id: crmClient.id } });
  check(
    clientAfterKeep.nextFollowUpAt?.toISOString().slice(0, 10) === '2026-12-20' &&
      clientAfterKeep.lastContactAt?.toISOString().slice(0, 10) === '2026-12-01',
    'followUpAction=KEEP preserva nextFollowUpAt y countsAsContact=false no altera lastContactAt'
  );

  // Idempotent replay
  const rReplay = await call(
    await sendToCrmRoute(
      req('POST', `/api/tasks/${taskId}/crm`, tiendaA.cookie, {
        kind: 'RESULTADO',
        interactionType: 'LLAMADA',
        content: 'Reintento duplicado',
        followUpAction: 'KEEP',
      }),
      { params: Promise.resolve({ id: taskId }) }
    )
  );
  check(rReplay.status === 200 && rReplay.json.replay === true, 'Reintento CRM con mismo (taskId, kind) es idempotente (200 replay)');
  check((await db.interaction.count({ where: { clientId: crmClient.id } })) === interactionsBefore + 1, 'No se duplicó la interacción en CRM');

  // Conflict 409 FOLLOWUP_CHANGED using second kind='SEGUIMIENTO'
  const rConflict = await call(
    await sendToCrmRoute(
      req('POST', `/api/tasks/${taskId}/crm`, tiendaA.cookie, {
        kind: 'SEGUIMIENTO',
        interactionType: 'NOTA',
        content: 'Reprogramar seguimiento',
        followUpAction: 'SET',
        nextFollowUpAt: '2026-12-28',
        expectedNextFollowUpAt: '2026-12-10', // stale!
      }),
      { params: Promise.resolve({ id: taskId }) }
    )
  );
  check(rConflict.status === 409 && rConflict.json.code === 'FOLLOWUP_CHANGED', 'Fecha de seguimiento obsoleta devuelve 409 FOLLOWUP_CHANGED');

  // Matching expectedNextFollowUpAt succeeds and updates nextFollowUpAt
  const rSetOk = await call(
    await sendToCrmRoute(
      req('POST', `/api/tasks/${taskId}/crm`, tiendaA.cookie, {
        kind: 'SEGUIMIENTO',
        interactionType: 'NOTA',
        content: 'Reprogramado con confirmación',
        countsAsContact: true,
        followUpAction: 'SET',
        nextFollowUpAt: '2026-12-28',
        expectedNextFollowUpAt: '2026-12-20',
      }),
      { params: Promise.resolve({ id: taskId }) }
    )
  );
  check(rSetOk.status === 201 && rSetOk.json.client?.nextFollowUpAt?.slice(0, 10) === '2026-12-28', 'followUpAction=SET con fecha esperada actualiza nextFollowUpAt');

  // 9) ADMIN deletes task
  const rDel = await call(await deleteTaskRoute(req('DELETE', `/api/tasks/${taskId}`, admin.cookie), { params: Promise.resolve({ id: taskId }) }));
  check(rDel.status === 200, 'ADMIN puede eliminar tarea');
}

try {
  await main();
} finally {
  await db.note.deleteMany({ where: { taskId: { in: createdTaskIds } } }).catch(() => {});
  await db.taskCrmEntry.deleteMany({ where: { taskId: { in: createdTaskIds } } }).catch(() => {});
  await db.taskItem.deleteMany({ where: { taskId: { in: createdTaskIds } } }).catch(() => {});
  await db.task.deleteMany({ where: { id: { in: createdTaskIds } } }).catch(() => {});
  await db.interaction.deleteMany({ where: { clientId: { in: createdClientIds } } }).catch(() => {});
  await db.client.deleteMany({ where: { id: { in: createdClientIds } } }).catch(() => {});
  await db.session.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  console.log('\nlimpieza: datos ZZ-E2E eliminados');
}

if (failures > 0) {
  console.error(`\n${failures} FALLO(S), ${passed} OK`);
  process.exit(1);
}
console.log(`\nE2E TAREAS COMPLETO — ${passed} verificaciones OK`);
