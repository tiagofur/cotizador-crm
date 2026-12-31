/* E2E del portal de distribuidores contra la DB real (datos temporales ZZ-E2E).
   Cubre el flujo completo por las rutas HTTP: alta del distribuidor, primer acceso con
   contraseña temporal (bloquea todas las rutas del portal hasta cambiarla), clientes
   finales aislados, proyecto y sus precios, PDFs, venta, revisión de la fábrica
   (aprobar / rechazar: corregir, cancelar o eliminar), seguimiento e instalación,
   muebles retirados del catálogo.
   Ejecutar con cwd = raíz del proyecto: bun scripts/e2e-distributors.ts */
import { NextRequest } from 'next/server';
import { writeFileSync } from 'node:fs';
import { db } from '@/lib/db';
import { createSession } from '@/lib/server/auth';
import { round2 } from '@/lib/distributors';
import { GET as listUsers, POST as createUser } from '@/app/api/users/route';
import { PATCH as patchUser } from '@/app/api/users/[id]/route';
import { POST as login } from '@/app/api/auth/login/route';
import { GET as catalogRoute } from '@/app/api/catalog/route';
import { GET as internalQuotations } from '@/app/api/quotations/route';
import { PATCH as patchQuotation } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { POST as rejectRoute } from '@/app/api/quotations/[id]/reject/route';
import { GET as pdfRoute } from '@/app/api/quotations/[id]/pdf/route';
import { GET as listDistributors } from '@/app/api/distributors/route';
import { GET as distributorDetail } from '@/app/api/distributors/[id]/route';
import { DELETE as deleteClient } from '@/app/api/clients/[id]/route';
import { GET as meRoute } from '@/app/api/portal/distributor/me/route';
import { POST as passwordRoute } from '@/app/api/portal/distributor/password/route';
import { GET as portalCatalog } from '@/app/api/portal/distributor/catalog/route';
import { GET as listCustomers, POST as createCustomer } from '@/app/api/portal/distributor/customers/route';
import { PATCH as patchCustomer, DELETE as deleteCustomer } from '@/app/api/portal/distributor/customers/[id]/route';
import { GET as listProjects, POST as createProject } from '@/app/api/portal/distributor/projects/route';
import { GET as getProject, PUT as putProject, DELETE as deleteProject } from '@/app/api/portal/distributor/projects/[id]/route';
import { POST as statusRoute } from '@/app/api/portal/distributor/projects/[id]/status/route';
import { GET as salePreview } from '@/app/api/portal/distributor/projects/[id]/sale-preview/route';
import { GET as portalPdf } from '@/app/api/portal/distributor/projects/[id]/pdf/route';

type Json = Record<string, any>;
let failures = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const BASE = 'http://localhost';
const cookieOf = (token: string) => `nahu_session=${token}`;
const P = (id: string) => ({ params: Promise.resolve({ id }) });

function get(path: string, cookie?: string) {
  return new NextRequest(`${BASE}${path}`, { headers: cookie ? { cookie } : {} });
}
function send(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, cookie?: string, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Busca llaves de costo en cualquier profundidad del JSON que recibe el portal.
 *  `factory` es el estatus del proyecto en la fábrica, no un precio: se excluye. */
function costKeys(obj: unknown, path = '$'): string[] {
  if (!obj || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) return obj.flatMap((v, i) => costKeys(v, `${path}[${i}]`));
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
    /cost|factor|labor|margin|password/i.test(k) && k !== 'factory' ? [`${path}.${k}`] : costKeys(v, `${path}.${k}`)
  );
}

async function main() {
  const ts = Date.now();
  const stamp = String(ts).slice(-7);

  /* ---------- Datos temporales ---------- */
  const [furniture, settings] = await Promise.all([
    db.furniture.findMany({ where: { active: true, pieces: { some: {} } }, take: 2, orderBy: { order: 'asc' } }),
    db.settings.findUnique({ where: { id: 'default' } }),
  ]);
  const countertop = await db.material.create({
    data: { name: `ZZ-E2E Cubierta ${ts}`, type: 'CUBIERTA', costPerMl: 500, active: true },
  });
  const distA = await db.client.create({
    data: { name: `ZZ-E2E Distribuidor A ${stamp}`, kind: 'DISTRIBUIDOR', phone: `3200000${stamp.slice(0, 3)}`, email: `zz-e2e-a-${stamp}@test.mx` },
  });
  const distB = await db.client.create({
    data: { name: `ZZ-E2E Distribuidor B ${stamp}`, kind: 'DISTRIBUIDOR', phone: `3211111${stamp.slice(0, 3)}` },
  });
  const admin = await db.user.findFirst({ where: { role: 'ADMIN', active: true } });
  if (!admin) throw new Error('No hay usuario ADMIN activo');
  const adminCookie = cookieOf(await createSession({ id: admin.id, role: 'ADMIN', passwordHash: admin.passwordHash }));
  // Usuario TIENDA temporal para probar los permisos de administración
  const { hashPassword } = await import('@/lib/server/auth');
  const tiendaUser = await db.user.create({
    data: {
      name: `ZZ-E2E Tienda ${ts}`,
      role: 'TIENDA',
      email: `zz-e2e-tienda-${ts}@test.mx`,
      passwordHash: await hashPassword('TiendaE2E2026'),
    },
  });
  const tiendaCookie = cookieOf(await createSession({ id: tiendaUser.id, role: 'TIENDA', passwordHash: tiendaUser.passwordHash }));

  /** Sesión del portal: pasa por el login real y devuelve la cookie firmada */
  async function portalLogin(identifier: string, password: string) {
    const res = await login(send('POST', '/api/auth/login', undefined, { identifier, password }));
    const setCookie = res.headers.get('set-cookie') ?? '';
    return { status: res.status, cookie: setCookie.split(';')[0], body: (await res.json()) as Json };
  }

  // Ficha que NO es distribuidor (no depende de que la base ya tenga clientes)
  const plainClient = await db.client.create({ data: { name: `ZZ-E2E Cliente simple ${ts}`, kind: 'PROSPECTO' } });

  try {
    /* ---------- 1. Altas de usuario: solo ADMIN ---------- */
    const deniedCreate = await createUser(send('POST', '/api/users', tiendaCookie, { name: 'X', role: 'TIENDA', email: 'x@x.mx' }));
    check(deniedCreate.status === 403, 'TIENDA no puede dar de alta usuarios (403)');
    const deniedList = await listUsers(get('/api/users', tiendaCookie));
    check(deniedList.status === 403, 'TIENDA no puede listar usuarios (403)');

    const created = await createUser(
      send('POST', '/api/users', adminCookie, { name: 'ZZ E2E Distribuidor A', role: 'DISTRIBUIDOR', clientId: distA.id })
    );
    const createdBody = (await created.json()) as Json;
    check(created.status === 201 && !!createdBody.tempPassword, 'ADMIN da de acceso al distribuidor A (201 + contraseña temporal)');
    check(createdBody.user?.mustChangePassword === true && createdBody.user?.role === 'DISTRIBUIDOR', 'el usuario nace como DISTRIBUIDOR con contraseña temporal');
    check(!JSON.stringify(createdBody).includes('passwordHash'), 'la respuesta de usuarios no incluye el hash');
    const tempPassword: string = createdBody.tempPassword;
    const userAId: string = createdBody.user.id;

    const dup = await createUser(send('POST', '/api/users', adminCookie, { name: 'Otro', role: 'DISTRIBUIDOR', clientId: distA.id }));
    check(dup.status === 409, 'un distribuidor no puede tener dos usuarios (409)');
    const badKind = await createUser(
      send('POST', '/api/users', adminCookie, { name: 'X', role: 'DISTRIBUIDOR', clientId: plainClient.id })
    );
    check(badKind.status === 400, 'el rol DISTRIBUIDOR exige una ficha de tipo Distribuidor (400)');

    /* ---------- 2. Primer acceso: contraseña temporal obligatoria ---------- */
    const first = await portalLogin(distA.phone!, tempPassword);
    check(first.status === 200 && first.body.user?.role === 'DISTRIBUIDOR', 'el distribuidor entra con teléfono + contraseña temporal');
    let cookieA = first.cookie;
    check(!!cookieA, 'el login devuelve la cookie de sesión');

    const blockedMe = await meRoute(get('/api/portal/distributor/me', cookieA));
    check(blockedMe.status === 403 && (await blockedMe.json()).code === 'CHANGE_PASSWORD', 'con contraseña temporal el portal solo pide cambiarla (403 CHANGE_PASSWORD)');
    const wrongPw = await passwordRoute(send('POST', '/api/portal/distributor/password', cookieA, { current: 'incorrecta', new: 'NuevaClave123' }));
    check(wrongPw.status === 400, 'cambiar contraseña exige la actual (400 si no coincide)');
    const shortPw = await passwordRoute(send('POST', '/api/portal/distributor/password', cookieA, { current: tempPassword, new: 'corta' }));
    check(shortPw.status === 400, 'la contraseña nueva debe tener al menos 8 caracteres (400)');
    const changed = await passwordRoute(send('POST', '/api/portal/distributor/password', cookieA, { current: tempPassword, new: 'ClaveDePrueba2026' }));
    check(changed.status === 200, 'el distribuidor cambia su contraseña temporal');
    const oldCookieA = cookieA;
    cookieA = (changed.headers.get('set-cookie') ?? '').split(';')[0];
    check(!!cookieA && cookieA !== oldCookieA, 'cambiar la contraseña entrega una nueva cookie de sesión');
    const staleA = await meRoute(get('/api/portal/distributor/me', oldCookieA));
    check(staleA.status === 401, 'la cookie anterior al cambio de contraseña deja de servir (401)');

    const me = (await (await meRoute(get('/api/portal/distributor/me', cookieA))).json()) as Json;
    check(me.distributor?.id === distA.id && Math.abs(me.distributor.discount - (settings!.distributorDiscount)) < 1e-9, 'perfil del distribuidor con su descuento', `${(me.distributor?.discount * 100).toFixed(0)} %`);

    /* ---------- 3. Ninguna ruta interna es alcanzable con sesión de distribuidor ---------- */
    for (const [label, res] of [
      ['GET /api/catalog', await catalogRoute(get('/api/catalog', cookieA))],
      ['GET /api/quotations', await internalQuotations(get('/api/quotations', cookieA))],
      ['GET /api/users', await listUsers(get('/api/users', cookieA))],
      ['GET /api/distributors', await listDistributors(get('/api/distributors', cookieA))],
    ] as const) {
      check(res.status === 403, `sesión de distribuidor es rechazada en ${label} (403)`, String(res.status));
    }
    const noSession = await portalCatalog(get('/api/portal/distributor/catalog'));
    check(noSession.status === 401, 'el portal sin sesión responde 401');

    /* ---------- 4. Catálogo del portal: precios, nunca costos ---------- */
    const catalog = (await (await portalCatalog(get('/api/portal/distributor/catalog', cookieA))).json()) as Json;
    const leaks = costKeys(catalog);
    check(leaks.length === 0, 'el catálogo del portal no viaja con costos ni factores', leaks.slice(0, 4).join(', '));
    const furnitureCount = await db.furniture.count({ where: { active: true } });
    check(catalog.furniture?.length === furnitureCount && catalog.finishes?.length > 0, 'catálogo con todos los muebles vigentes y acabados', `${catalog.furniture?.length}/${furnitureCount} muebles, ${catalog.finishes?.length} acabados`);
    const [f1, f2] = furniture;
    const list1 = catalog.furniture.find((f: Json) => f.id === f1.id).listPrice.BLANCO as number;
    check(list1 > 0, 'precio de lista por unidad y acabado', `$${list1.toFixed(2)}`);

    /* ---------- 5. Clientes finales: propios y aislados ---------- */
    const secondUser = (await (await createUser(send('POST', '/api/users', adminCookie, { name: 'ZZ E2E Distribuidor B', role: 'DISTRIBUIDOR', clientId: distB.id }))).json()) as Json;
    let cookieB = (await portalLogin(distB.phone!, secondUser.tempPassword)).cookie;
    // Con la contraseña temporal pendiente, TODA ruta del portal responde CHANGE_PASSWORD salvo la del cambio
    const stillLocked: [string, Response][] = [
      ['GET /me', await meRoute(get('/api/portal/distributor/me', cookieB))],
      ['GET /catalog', await portalCatalog(get('/api/portal/distributor/catalog', cookieB))],
      ['GET clientes', await listCustomers(get('/api/portal/distributor/customers', cookieB))],
      ['POST clientes', await createCustomer(send('POST', '/api/portal/distributor/customers', cookieB, { name: 'X' }))],
      ['PATCH cliente', await patchCustomer(send('PATCH', '/api/portal/distributor/customers/x', cookieB, { name: 'X' }), P('x'))],
      ['DELETE cliente', await deleteCustomer(send('DELETE', '/api/portal/distributor/customers/x', cookieB), P('x'))],
      ['GET proyectos', await listProjects(get('/api/portal/distributor/projects', cookieB))],
      ['POST proyectos', await createProject(send('POST', '/api/portal/distributor/projects', cookieB, { items: [{ furnitureId: 'x', qty: 1 }] }))],
      ['GET proyecto', await getProject(get('/api/portal/distributor/projects/x', cookieB), P('x'))],
      ['DELETE proyecto', await deleteProject(send('DELETE', '/api/portal/distributor/projects/x', cookieB), P('x'))],
      ['POST estatus', await statusRoute(send('POST', '/api/portal/distributor/projects/x/status', cookieB, { action: 'send' }), P('x'))],
      ['GET venta previa', await salePreview(get('/api/portal/distributor/projects/x/sale-preview', cookieB), P('x'))],
      ['GET pdf', await portalPdf(get('/api/portal/distributor/projects/x/pdf', cookieB), P('x'))],
    ];
    for (const [label, res] of stillLocked) {
      const body = (await res.json().catch(() => ({}))) as Json;
      check(res.status === 403 && body.code === 'CHANGE_PASSWORD', `contraseña temporal bloquea ${label} (403 CHANGE_PASSWORD)`, String(res.status));
    }
    const pwB = await passwordRoute(send('POST', '/api/portal/distributor/password', cookieB, { current: secondUser.tempPassword, new: 'ClaveDePrueba2026' }));
    check(pwB.status === 200, 'segundo distribuidor con sesión propia');
    cookieB = (pwB.headers.get('set-cookie') ?? '').split(';')[0];
    const unlockedB = await meRoute(get('/api/portal/distributor/me', cookieB));
    check(unlockedB.status === 200, 'cambiar la contraseña libera el resto del portal con la nueva sesión');

    const cust = (await (await createCustomer(send('POST', '/api/portal/distributor/customers', cookieA, {
      name: 'ZZ E2E Cliente final', phone: '322 111 2222', email: 'final@test.mx', address: 'Calle 1', city: 'Vallarta',
    }))).json()) as Json;
    check(!!cust.id && cust.active === true && cust.projectsCount === 0, 'alta de cliente final');
    const listB = (await (await listCustomers(get('/api/portal/distributor/customers', cookieB))).json()) as Json[];
    check(!listB.some((c) => c.id === cust.id), 'el distribuidor B no ve los clientes de A');
    const patchForeign = await patchCustomer(send('PATCH', `/api/portal/distributor/customers/${cust.id}`, cookieB, { name: 'Robado' }), P(cust.id));
    check(patchForeign.status === 404, 'el distribuidor B no puede editar clientes de A (404)');
    const crmClients = await db.client.count({ where: { name: 'ZZ E2E Cliente final' } });
    check(crmClients === 0, 'el cliente final no entra al CRM de la fábrica');
    const noName = await createCustomer(send('POST', '/api/portal/distributor/customers', cookieA, { phone: '1' }));
    check(noName.status === 400, 'el cliente final exige nombre (400)');

    /* ---------- 6. Proyecto: precios y privacidad antes de la venta ---------- */
    const projectBody = {
      endCustomerId: cust.id,
      title: 'ZZ E2E Cocina Depto Roma',
      finish: 'BLANCO',
      customerMarkup: 0.1,
      items: [{ furnitureId: f1.id, qty: 2 }, { furnitureId: f2.id, qty: 1 }],
    };
    const createdProject = (await (await createProject(send('POST', '/api/portal/distributor/projects', cookieA, projectBody))).json()) as Json;
    check(createdProject.stage === 'BORRADOR' && createdProject.factory === null && createdProject.endCustomer?.id === cust.id, 'el proyecto nace en borrador, sin estatus de fábrica');
    check(costKeys(createdProject).length === 0, 'el proyecto del portal no expone costos', costKeys(createdProject).slice(0, 3).join(', '));

    const list2 = catalog.furniture.find((f: Json) => f.id === f2.id).listPrice.BLANCO as number;
    const expectedCustomer = (round2(round2(list1 * 1.1) * 2) + round2(round2(list2 * 1.1) * 1)) * (1 + catalog.ivaRate);
    const expectedDistributor = (list1 * 2 + list2) * (1 - catalog.distributor.discount) * (1 + catalog.ivaRate);
    check(Math.abs(createdProject.customerTotal - expectedCustomer) < 0.05, 'precio a cliente final = lista +10 % por línea, más IVA', `${createdProject.customerTotal.toFixed(2)} vs ${expectedCustomer.toFixed(2)}`);
    check(Math.abs(createdProject.distributorTotal - expectedDistributor) < 0.05, 'precio al distribuidor = lista −35 %, más IVA', `${createdProject.distributorTotal.toFixed(2)} vs ${expectedDistributor.toFixed(2)}`);
    check(Math.abs(createdProject.listTotal - (list1 * 2 + list2) * (1 + catalog.ivaRate)) < 0.05, 'total de lista consistente con el catálogo');
    check(createdProject.estimatedDeliveryAt === null, 'sin fecha de entrega mientras es borrador');
    const projectId: string = createdProject.id;

    for (const [label, body, status] of [
      ['sin muebles', { ...projectBody, items: [] }, 400],
      ['mueble inexistente', { ...projectBody, items: [{ furnitureId: 'no-existe', qty: 1 }] }, 400],
      ['ajuste fuera de rango', { ...projectBody, customerMarkup: 5 }, 400],
      ['acabado inexistente', { ...projectBody, finish: 'NOPE' }, 400],
      ['cliente de otro distribuidor', { ...projectBody, endCustomerId: 'ajeno' }, 400],
    ] as const) {
      const res = await createProject(send('POST', '/api/portal/distributor/projects', cookieA, body));
      check(res.status === status, `validación: ${label} (${status})`, String(res.status));
    }

    /* ---------- 6b. Mueble retirado del catálogo: fuera del portal, vivo en proyectos viejos ---------- */
    const retiredF = await db.furniture.create({
      data: { code: `ZZ-E2E-RET-${ts}`, name: 'ZZ-E2E Mueble retirado', category: 'ZZ-E2E', width: 60, height: 70, depth: 60, order: 9999 },
    });
    const withRetired = (await (await createProject(send('POST', '/api/portal/distributor/projects', cookieA, { ...projectBody, title: 'ZZ E2E mueble por retirar', items: [{ furnitureId: retiredF.id, qty: 1 }] }))).json()) as Json;
    check(!!withRetired.id && withRetired.items?.length === 1, 'se crea un proyecto con el mueble todavía vigente');
    await db.furniture.update({ where: { id: retiredF.id }, data: { active: false } });
    const catalogAfter = (await (await portalCatalog(get('/api/portal/distributor/catalog', cookieA))).json()) as Json;
    check(!catalogAfter.furniture?.some((f: Json) => f.id === retiredF.id), 'un mueble retirado desaparece del catálogo del portal');
    const newWithRetired = await createProject(send('POST', '/api/portal/distributor/projects', cookieA, { ...projectBody, items: [{ furnitureId: retiredF.id, qty: 1 }] }));
    check(newWithRetired.status === 400, 'un proyecto nuevo ya no acepta el mueble retirado (400)');
    const editWithRetired = await putProject(send('PUT', `/api/portal/distributor/projects/${withRetired.id}`, cookieA, { ...projectBody, title: 'ZZ E2E con mueble retirado', items: [{ furnitureId: retiredF.id, qty: 2 }] }), P(withRetired.id));
    check(editWithRetired.status === 200, 'editar el proyecto que ya traía el mueble retirado sigue funcionando');
    const delWithRetired = await deleteProject(send('DELETE', `/api/portal/distributor/projects/${withRetired.id}`, cookieA), P(withRetired.id));
    check(delWithRetired.status === 200, 'el proyecto de prueba con el mueble retirado se elimina');

    const before = (await (await internalQuotations(get('/api/quotations', adminCookie))).json()) as Json[];
    check(!before.some((q) => q.id === projectId), 'un proyecto sin vender no aparece en Cotizaciones de la fábrica');

    const summary = (await (await listDistributors(get('/api/distributors', adminCookie))).json()) as Json[];
    const summaryA = summary.find((d) => d.client.id === distA.id);
    check(summaryA?.funnel.borradores === 1 && summaryA?.portalUser?.active === true, 'la lista de distribuidores muestra a A con 1 borrador y acceso activo');
    const detailA = (await (await distributorDetail(get(`/api/distributors/${distA.id}`, adminCookie), P(distA.id))).json()) as Json;
    check(detailA.projects?.length === 1 && typeof detailA.projects[0].furnitureCost === 'number', 'el detalle de A muestra sus proyectos con costos (vista de fábrica)');

    /* ---------- 7. PDFs para el cliente final ---------- */
    const pdfFull = await portalPdf(get(`/api/portal/distributor/projects/${projectId}/pdf`, cookieA), P(projectId));
    const fullBytes = new Uint8Array(await pdfFull.arrayBuffer());
    check(pdfFull.status === 200 && (pdfFull.headers.get('content-type') ?? '').includes('application/pdf'), 'PDF completa responde 200 application/pdf');
    check(fullBytes[0] === 0x25 && fullBytes[1] === 0x50 && fullBytes[2] === 0x44 && fullBytes[3] === 0x46, 'PDF completa con firma %PDF');
    writeFileSync('/tmp/e2e-distribuidor-completa.pdf', fullBytes);
    const pdfSummary = await portalPdf(get(`/api/portal/distributor/projects/${projectId}/pdf?mode=summary`, cookieA), P(projectId));
    const summaryBytes = new Uint8Array(await pdfSummary.arrayBuffer());
    check(pdfSummary.status === 200 && summaryBytes.length > 500, 'PDF resumida responde 200', `${summaryBytes.length} bytes vs ${fullBytes.length} de la completa`);
    writeFileSync('/tmp/e2e-distribuidor-resumida.pdf', summaryBytes);
    const pdfForeign = await portalPdf(get(`/api/portal/distributor/projects/${projectId}/pdf`, cookieB), P(projectId));
    check(pdfForeign.status === 404, 'el distribuidor B no puede generar el PDF del proyecto de A (404)');

    /* ---------- 8. Enviar y vender ---------- */
    const soldTooSoon = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'withdraw' }), P(projectId));
    check(soldTooSoon.status === 409, 'no se puede retirar una venta que no existe (409)');
    const sent = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'send' }), P(projectId))).json()) as Json;
    check(sent.stage === 'ENVIADA' && !!sent.sentAt, 'enviar la cotización la pasa a Enviada');
    const stillHidden = (await (await internalQuotations(get('/api/quotations', adminCookie))).json()) as Json[];
    check(!stillHidden.some((q) => q.id === projectId), 'una cotización enviada al cliente final sigue fuera de Cotizaciones');

    const preview = (await (await salePreview(get(`/api/portal/distributor/projects/${projectId}/sale-preview`, cookieA), P(projectId))).json()) as Json;
    check(preview.pricesChanged === false && Math.abs(preview.current.customerTotal - createdProject.customerTotal) < 0.05, 'vista previa de venta: precios sin cambio');

    const submitted = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'submit' }), P(projectId))).json()) as Json;
    check(submitted.factory === 'POR_APROBAR' && submitted.stage === 'VENDIDA' && !!submitted.submittedAt, 'registrar la venta deja el proyecto Por aprobar');
    const days = Math.round((new Date(submitted.estimatedDeliveryAt).getTime() - Date.now()) / 86400000);
    check(days >= settings!.deliveryDaysCocina - 1 && days <= settings!.deliveryDaysCocina, 'la fecha de entrega corre desde la venta', `${days} días`);
    const after = (await (await internalQuotations(get('/api/quotations', adminCookie))).json()) as Json[];
    const row = after.find((q) => q.id === projectId);
    check(row?.status === 'POR_APROBAR', 'la venta entra a Cotizaciones de la fábrica como Por aprobar');

    const editSold = await putProject(send('PUT', `/api/portal/distributor/projects/${projectId}`, cookieA, projectBody), P(projectId));
    check(editSold.status === 409, 'un proyecto ya vendido no se edita desde el portal (409)');
    const submitTwice = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'submit' }), P(projectId));
    check(submitTwice.status === 409, 'no se registra la venta dos veces (409)');
    const cancelSold = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'cancel', reason: 'Precio' }), P(projectId));
    check(cancelSold.status === 409, 'un proyecto vendido no se cancela desde el portal (409)');
    const foreignAction = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieB, { action: 'withdraw' }), P(projectId));
    check(foreignAction.status === 404, 'el distribuidor B no puede mover el proyecto de A (404)');
    const foreignGet = await getProject(get(`/api/portal/distributor/projects/${projectId}`, cookieB), P(projectId));
    check(foreignGet.status === 404, 'el distribuidor B no puede ver el proyecto de A (404)');
    const crossPatch = await patchQuotation(send('PATCH', `/api/quotations/${projectId}`, cookieA, { status: 'ACEPTADA' }), P(projectId));
    check(crossPatch.status === 403, 'el distribuidor no puede cambiar estatus por la API interna (403)');

    const manualMove = await patchQuotation(send('PATCH', `/api/quotations/${projectId}`, adminCookie, { status: 'ACEPTADA' }), P(projectId));
    check(manualMove.status === 400, 'Por aprobar solo sale con Aprobar o Rechazar (400 al mover a mano)');
    const internalQuote = await db.quotation.create({
      data: { folio: `ZZ-E2E-INT-${ts}`, kind: 'MUEBLE', clientName: 'ZZ E2E interno', finish: 'BLANCO', status: 'BORRADOR' },
    });
    const toPorAprobar = await patchQuotation(send('PATCH', `/api/quotations/${internalQuote.id}`, adminCookie, { status: 'POR_APROBAR' }), P(internalQuote.id));
    check(toPorAprobar.status === 400, 'una cotización interna no se puede poner Por aprobar (400)');

    const crmA = await db.interaction.findMany({ where: { clientId: distA.id } });
    check(crmA.some((i) => i.subject?.includes('por aprobar')), 'la venta queda en el historial CRM del distribuidor');
    const distAStage = await db.client.findUnique({ where: { id: distA.id }, select: { stage: true } });
    check(distAStage?.stage === 'GANADO', 'el distribuidor pasa a Ganado con su primera venta del portal');

    /* ---------- 9. Rechazo con motivo y reenvío ---------- */
    const rejectNoReason = await rejectRoute(send('POST', `/api/quotations/${projectId}/reject`, adminCookie, { reason: '   ' }), P(projectId));
    check(rejectNoReason.status === 400, 'rechazar exige un motivo (400)');
    const rejected = await rejectRoute(send('POST', `/api/quotations/${projectId}/reject`, adminCookie, { reason: 'Sin existencias del acabado' }), P(projectId));
    check(rejected.status === 200, 'la fábrica rechaza el pedido con motivo');
    const afterReject = (await (await getProject(get(`/api/portal/distributor/projects/${projectId}`, cookieA), P(projectId))).json()) as Json;
    check(afterReject.factory === 'RECHAZADA' && afterReject.stage === 'VENDIDA' && afterReject.rejectReason === 'Sin existencias del acabado', 'el distribuidor ve el rechazo y su motivo');
    const approveRejected = await orderRoute(send('POST', `/api/quotations/${projectId}/order`, adminCookie), P(projectId));
    check(approveRejected.status === 400, 'un pedido rechazado no se aprueba sin reenvío (400)');
    const fix = await putProject(send('PUT', `/api/portal/distributor/projects/${projectId}`, cookieA, { ...projectBody, items: [{ furnitureId: f1.id, qty: 1 }] }), P(projectId));
    check(fix.status === 200, 'el distribuidor corrige un proyecto rechazado');
    // Simula que la fábrica cambió precios después de que el distribuidor guardó: el total
    // almacenado ya no coincide con lo que el motor calcula hoy
    await db.quotation.update({ where: { id: projectId }, data: { customerTotal: 999.99 } });
    const resubmitNoConfirm = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'submit' }), P(projectId));
    check(resubmitNoConfirm.status === 409, 'con precios distintos, la venta exige confirmación (409)');
    const resubmitted = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'submit', confirm: true }), P(projectId))).json()) as Json;
    check(resubmitted.factory === 'POR_APROBAR' && resubmitted.rejectReason === null && resubmitted.items.length === 1, 'el proyecto corregido vuelve a Por aprobar');
    check(Math.abs(resubmitted.customerTotal - 999.99) > 0.01, 'al vender se recalcula el precio al cliente final', String(resubmitted.customerTotal));

    /* ---------- 9b. Rechazada: cancelar o eliminar son salidas válidas además de corregir ---------- */
    const rejProj = (await (await createProject(send('POST', '/api/portal/distributor/projects', cookieA, { ...projectBody, title: 'ZZ E2E rechazada', items: [{ furnitureId: f1.id, qty: 1 }] }))).json()) as Json;
    await statusRoute(send('POST', `/api/portal/distributor/projects/${rejProj.id}/status`, cookieA, { action: 'submit' }), P(rejProj.id));
    await rejectRoute(send('POST', `/api/quotations/${rejProj.id}/reject`, adminCookie, { reason: 'Sin existencias' }), P(rejProj.id));
    const cancelRej = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${rejProj.id}/status`, cookieA, { action: 'cancel', reason: 'Se pospuso' }), P(rejProj.id))).json()) as Json;
    check(cancelRej.stage === 'CANCELADA' && cancelRej.factory === null, 'una rechazada se cancela y queda como cancelación propia, no como pedido de fábrica', `${cancelRej.stage}/${cancelRej.factory}`);
    check(!cancelRej.submittedAt && !cancelRej.rejectedAt && !cancelRej.rejectReason && !cancelRej.estimatedDeliveryAt && cancelRej.cancelReason === 'Se pospuso', 'cancelar una rechazada limpia el rastro del pedido y guarda el motivo');
    const crmCancelRej = await db.interaction.findFirst({ where: { clientId: distA.id, subject: { contains: 'cancelado' } } });
    check(!!crmCancelRej, 'la cancelación de una rechazada deja NOTA en el CRM del distribuidor');
    const reopenRej = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${rejProj.id}/status`, cookieA, { action: 'reopen' }), P(rejProj.id))).json()) as Json;
    check(reopenRej.stage === 'BORRADOR' && reopenRej.cancelReason === null, 'una rechazada cancelada se reactiva como borrador');
    // De nuevo rechazada para probar el borrado directo sin reenvío
    await statusRoute(send('POST', `/api/portal/distributor/projects/${rejProj.id}/status`, cookieA, { action: 'submit' }), P(rejProj.id));
    await rejectRoute(send('POST', `/api/quotations/${rejProj.id}/reject`, adminCookie, { reason: 'Otra vez sin existencias' }), P(rejProj.id));
    const delRej = await deleteProject(send('DELETE', `/api/portal/distributor/projects/${rejProj.id}`, cookieA), P(rejProj.id));
    check(delRej.status === 200, 'una rechazada se puede eliminar sin reenviarla');

    /* ---------- 10. Aprobación = convertir en pedido; seguimiento e instalación ---------- */
    const approved = await orderRoute(send('POST', `/api/quotations/${projectId}/order`, adminCookie), P(projectId));
    const approvedBody = (await approved.json()) as Json;
    check(approved.status === 200 && approvedBody.status === 'PRODUCCION' && /^PED-\d{4}-\d{4}$/.test(approvedBody.orderCode), 'aprobar genera el pedido y lo manda a producción', approvedBody.orderCode);
    const inProduction = (await (await getProject(get(`/api/portal/distributor/projects/${projectId}`, cookieA), P(projectId))).json()) as Json;
    check(inProduction.factory === 'PRODUCCION' && inProduction.orderCode === approvedBody.orderCode, 'el distribuidor ve En producción y su número de pedido');
    const earlyInstall = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'install' }), P(projectId));
    check(earlyInstall.status === 409, 'no se puede marcar instalación antes de que la fábrica termine (409)');
    const factoryPdf = await pdfRoute(get(`/api/quotations/${projectId}/pdf`, adminCookie), P(projectId));
    check(factoryPdf.status === 200, 'PDF interno del pedido de distribuidor responde 200');
    writeFileSync('/tmp/e2e-distribuidor-pedido-fabrica.pdf', new Uint8Array(await factoryPdf.arrayBuffer()));

    await patchQuotation(send('PATCH', `/api/quotations/${projectId}`, adminCookie, { status: 'TERMINADO' }), P(projectId));
    const ready = (await (await listProjects(get('/api/portal/distributor/projects', cookieA))).json()) as Json[];
    check(ready.find((p) => p.id === projectId)?.factory === 'TERMINADO', 'el distribuidor ve el proyecto listo para recoger');
    const installed = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'install' }), P(projectId))).json()) as Json;
    check(installed.stage === 'INSTALADA' && !!installed.installedAt, 'el distribuidor marca la instalación');
    const installTwice = await statusRoute(send('POST', `/api/portal/distributor/projects/${projectId}/status`, cookieA, { action: 'install' }), P(projectId));
    check(installTwice.status === 409, 'la instalación no se marca dos veces (409)');
    const deleteSold = await deleteProject(send('DELETE', `/api/portal/distributor/projects/${projectId}`, cookieA), P(projectId));
    check(deleteSold.status === 409, 'un proyecto vendido no se elimina (409)');

    const crmLog = await db.interaction.findMany({ where: { clientId: distA.id }, orderBy: { occurredAt: 'asc' } });
    check(crmLog.some((i) => i.subject?.includes('rechazado')) && crmLog.some((i) => i.subject?.includes('aprobado')), 'el CRM del distribuidor registra rechazo y aprobación', crmLog.map((i) => i.subject).join(' | '));

    const detailAfter = (await (await distributorDetail(get(`/api/distributors/${distA.id}`, adminCookie), P(distA.id))).json()) as Json;
    check(detailAfter.funnel.instaladas === 1 && detailAfter.funnel.cierre === 1 && detailAfter.funnel.ventaAcumulada > 0, 'embudo del distribuidor: 1 instalada, 100 % de cierre', JSON.stringify(detailAfter.funnel));

    /* ---------- 11. Retirar, cancelar, reactivar y eliminar antes de la venta ---------- */
    const withTop = await db.furniture.findFirst({ where: { appliesCountertop: true, pieces: { some: {} } } });
    const second = (await (await createProject(send('POST', '/api/portal/distributor/projects', cookieA, {
      ...projectBody,
      endCustomerId: cust.id,
      customerMarkup: 0,
      countertopMaterialId: withTop ? countertop.id : null,
      items: [{ furnitureId: withTop?.id ?? f1.id, qty: 1 }],
    }))).json()) as Json;
    if (withTop) {
      check(second.countertopMl > 0 && second.countertop?.id === countertop.id, 'proyecto con cubierta cobra metros lineales', `${second.countertopMl} m`);
    } else {
      console.log('omitido — no hay mueble con cubierta en el catálogo para probar metros lineales');
    }
    await statusRoute(send('POST', `/api/portal/distributor/projects/${second.id}/status`, cookieA, { action: 'submit' }), P(second.id));
    const withdrawn = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${second.id}/status`, cookieA, { action: 'withdraw' }), P(second.id))).json()) as Json;
    check(withdrawn.stage === 'ENVIADA' && withdrawn.factory === null, 'retirar una venta no aprobada la regresa a Enviada');
    const afterWithdraw = (await (await internalQuotations(get('/api/quotations', adminCookie))).json()) as Json[];
    check(!afterWithdraw.some((q) => q.id === second.id), 'al retirarse, el proyecto sale del flujo interno');

    const cancelled = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${second.id}/status`, cookieA, { action: 'cancel', reason: 'Precio' }), P(second.id))).json()) as Json;
    check(cancelled.stage === 'CANCELADA' && cancelled.cancelReason === 'Precio', 'cancelar antes de la venta guarda el motivo');
    const submitCancelled = await statusRoute(send('POST', `/api/portal/distributor/projects/${second.id}/status`, cookieA, { action: 'submit' }), P(second.id));
    check(submitCancelled.status === 409, 'un proyecto cancelado por el distribuidor no se puede vender (409)');
    const reopened = (await (await statusRoute(send('POST', `/api/portal/distributor/projects/${second.id}/status`, cookieA, { action: 'reopen' }), P(second.id))).json()) as Json;
    check(reopened.stage === 'BORRADOR' && reopened.cancelReason === null, 'un proyecto cancelado se puede reactivar');
    const deleted = await deleteProject(send('DELETE', `/api/portal/distributor/projects/${second.id}`, cookieA), P(second.id));
    check(deleted.status === 200, 'un proyecto sin vender se puede eliminar');

    /* ---------- 12. Administración de la cuenta ---------- */
    const guarded = await deleteClient(send('DELETE', `/api/clients/${distA.id}`, adminCookie), P(distA.id));
    check(guarded.status === 409, 'no se elimina un distribuidor con pedidos (409)');
    const reset = await patchUser(send('PATCH', `/api/users/${userAId}`, adminCookie, { resetPassword: true }), P(userAId));
    const resetBody = (await reset.json()) as Json;
    check(reset.status === 200 && !!resetBody.tempPassword && resetBody.user.mustChangePassword === true, 'restablecer contraseña devuelve una nueva temporal');
    const oldLogin = await portalLogin(distA.phone!, 'ClaveDePrueba2026');
    check(oldLogin.status === 401, 'la contraseña anterior deja de servir');

    // Cinco fallos seguidos bloquean el login de esa cuenta
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) lastStatus = (await portalLogin(distB.phone!, 'mala-clave')).status;
    check(lastStatus === 429, 'tras 5 intentos fallidos el login se bloquea (429)');
    const blockedRight = await portalLogin(distB.phone!, 'ClaveDePrueba2026');
    check(blockedRight.status === 429, 'durante el bloqueo no entra ni con la contraseña correcta (429)');

    const off = await patchUser(send('PATCH', `/api/users/${userAId}`, adminCookie, { active: false }), P(userAId));
    check(off.status === 200, 'ADMIN desactiva el acceso del distribuidor');
    const inactiveSession = await meRoute(get('/api/portal/distributor/me', cookieA));
    check(inactiveSession.status === 401, 'una sesión de usuario desactivado deja de valer (401)');
  } finally {
    /* ---------- Limpieza ---------- */
    const ids = [distA.id, distB.id, plainClient.id];
    await db.quotation.deleteMany({ where: { clientId: { in: ids } } });
    await db.quotation.deleteMany({ where: { folio: { startsWith: 'ZZ-E2E-' } } });
    await db.furniture.deleteMany({ where: { code: { startsWith: 'ZZ-E2E-RET-' } } });
    await db.interaction.deleteMany({ where: { clientId: { in: ids } } });
    await db.endCustomer.deleteMany({ where: { distributorId: { in: ids } } });
    await db.user.deleteMany({ where: { clientId: { in: ids } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-tienda-' } } });
    await db.client.deleteMany({ where: { id: { in: ids } } });
    await db.material.deleteMany({ where: { name: { startsWith: 'ZZ-E2E Cubierta' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }

  if (failures) {
    console.error(`\n${failures} verificaciones fallaron`);
    process.exit(1);
  }
  console.log('\nE2E COMPLETO — TODO OK');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
