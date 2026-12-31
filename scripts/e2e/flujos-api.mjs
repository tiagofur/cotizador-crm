/* End-to-end API flow verification against the live standalone Next.js server (#67). */
import { apiJson, apiLogin, check, summarizeAndExit } from './lib.mjs';

const stamp = Date.now();
const today = new Date().toISOString().slice(0, 10);

async function main() {
  // 1) Unauthenticated requests return 401
  for (const path of ['/api/quotations', '/api/tasks', '/api/calendar', '/api/reports']) {
    const res = await apiJson(path);
    check(res.status === 401, `sin sesión ${path} devuelve 401`, String(res.status));
  }

  // 2) Login all 4 roles
  const adminCookie = await apiLogin('ADMIN');
  const tiendaCookie = await apiLogin('TIENDA');
  const clienteCookie = await apiLogin('CLIENTE');
  const distCookie = await apiLogin('DISTRIBUIDOR');
  check(Boolean(adminCookie && tiendaCookie && clienteCookie && distCookie), 'login HTTP de los 4 roles');

  // 3) Portal isolation (403 on internal APIs)
  for (const [role, cookie] of [
    ['CLIENTE', clienteCookie],
    ['DISTRIBUIDOR', distCookie],
  ]) {
    for (const path of ['/api/tasks', '/api/calendar', '/api/reports', '/api/reports/export?period=all']) {
      const res = await apiJson(path, { cookie });
      check(res.status === 403, `${role} bloqueado en ${path} (403)`, String(res.status));
    }
  }

  // 4) Load catalog to pick real furniture & board material
  const catalog = await apiJson('/api/catalog', { cookie: adminCookie });
  check(catalog.status === 200, 'GET /api/catalog responde 200');
  const furniture = catalog.json.furniture.find((f) => f.active);
  const board = catalog.json.materials.find((m) => m.type === 'TABLERO' && m.active);
  check(Boolean(furniture && board), 'catálogo contiene mueble y tablero activos');

  // 5) Create CRM client
  const cliRes = await apiJson('/api/clients', {
    method: 'POST',
    cookie: tiendaCookie,
    body: {
      name: `E2E API Cliente ${stamp}`,
      kind: 'PROSPECTO',
      stage: 'CONTACTADO',
      phone: '5511223344',
    },
  });
  check(cliRes.status === 201 && Boolean(cliRes.json?.id), 'TIENDA crea cliente CRM (201)');
  const clientId = cliRes.json.id;

  // 6) Cocinas quote as TIENDA with 20% discount (exceeds 10% cap => PENDIENTE)
  const qCocina = await apiJson('/api/quotations', {
    method: 'POST',
    cookie: tiendaCookie,
    body: {
      kind: 'MUEBLE',
      clientId,
      clientName: `E2E API Cliente ${stamp}`,
      finish: 'BLANCO',
      applyDistributor: false,
      discountPercent: 0.2,
      items: [{ furnitureId: furniture.id, qty: 2 }],
    },
  });
  check(
    qCocina.status === 201 && qCocina.json?.discountApproval === 'PENDIENTE',
    'cotización cocina TIENDA con 20% queda PENDIENTE de aprobación'
  );
  const qId = qCocina.json.id;

  // Blocked PDF & order while discount is pending
  const blockedPdf = await apiJson(`/api/quotations/${qId}/pdf`, { cookie: tiendaCookie });
  check(blockedPdf.status === 409, 'PDF bloqueado (409) mientras el descuento está pendiente');
  const blockedOrd = await apiJson(`/api/quotations/${qId}/order`, { method: 'POST', cookie: tiendaCookie });
  check(blockedOrd.status === 409, 'pedido bloqueado (409) mientras el descuento está pendiente');

  // TIENDA cannot approve; ADMIN approves
  const deniedApprove = await apiJson(`/api/quotations/${qId}/discount-approval`, {
    method: 'POST',
    cookie: tiendaCookie,
    body: { decision: 'APPROVE' },
  });
  check(deniedApprove.status === 403, 'TIENDA no puede aprobar descuento (403)');
  const okApprove = await apiJson(`/api/quotations/${qId}/discount-approval`, {
    method: 'POST',
    cookie: adminCookie,
    body: { decision: 'APPROVE', note: 'Aprobado E2E' },
  });
  check(okApprove.status === 200 && okApprove.json?.quotation?.discountApproval === 'APROBADO', 'ADMIN aprueba descuento (200)');

  // 7) Maquila quote
  const qMaquila = await apiJson('/api/quotations', {
    method: 'POST',
    cookie: tiendaCookie,
    body: {
      kind: 'MAQUILA',
      clientId,
      clientName: `E2E API Maquila ${stamp}`,
      finish: 'BLANCO',
      applyDistributor: false,
      items: [],
      maquilaLines: [{ materialId: board.id, sheetsQty: 2, edgeBandMl: 10 }],
      cutQty: 20,
      cutsAreReal: true,
    },
  });
  check(qMaquila.status === 201 && qMaquila.json?.kind === 'MAQUILA', 'cotización de maquila creada (201)');

  // 8) Send Cocinas quote -> sets validUntil, then convert to order
  const sent = await apiJson(`/api/quotations/${qId}`, {
    method: 'PATCH',
    cookie: tiendaCookie,
    body: { status: 'ENVIADA' },
  });
  check(sent.status === 200 && Boolean(sent.json?.validUntil), 'ENVIADA congela validUntil');

  const ord = await apiJson(`/api/quotations/${qId}/order`, {
    method: 'POST',
    cookie: tiendaCookie,
  });
  check(ord.status === 200 && Boolean(ord.json?.orderCode), 'cotización convertida a pedido', ord.json?.orderCode);

  // 9) PaymentDue & COBRO
  const dueRes = await apiJson(`/api/quotations/${qId}/dues`, {
    method: 'POST',
    cookie: tiendaCookie,
    body: { dueDate: today, amount: 5000, note: 'Anticipo E2E' },
  });
  check(dueRes.status === 201, 'vencimiento de pago creado (201)');

  const payRes = await apiJson(`/api/quotations/${qId}/payments`, {
    method: 'POST',
    cookie: tiendaCookie,
    body: { amount: 2500, method: 'TRANSFERENCIA', reference: 'E2E-REF', paidAt: today },
  });
  check(payRes.status === 201, 'cobro registrado (201)');

  // 10) Partial delivery (1 of 2 units)
  const delRes = await apiJson(`/api/quotations/${qId}/deliveries`, {
    method: 'POST',
    cookie: tiendaCookie,
    body: {
      deliveredAt: today,
      receiverName: 'Receptor E2E',
      mode: 'TALLER',
      lines: [{ key: `M:${furniture.id}`, qty: 1 }],
    },
  });
  check(delRes.status === 201 && delRes.json?.progress?.status === 'PARCIAL', 'entrega parcial registrada (201)');
  const deliveryId = delRes.json.delivery.id;

  // 11) Warranty case opened from delivery
  const caseRes = await apiJson(`/api/quotations/${qId}/cases`, {
    method: 'POST',
    cookie: tiendaCookie,
    body: {
      deliveryId,
      lineKey: `M:${furniture.id}`,
      qty: 1,
      problem: 'Ajuste de puerta E2E',
      occurredAt: today,
    },
  });
  check(caseRes.status === 201 && caseRes.json?.case?.status === 'ABIERTO', 'caso de garantía abierto (201)');

  // 12) Tasks, Calendar & Reports (ADMIN vs TIENDA cost visibility + XLSX export)
  const tasksRes = await apiJson('/api/tasks', { cookie: adminCookie });
  check(tasksRes.status === 200 && Array.isArray(tasksRes.json?.tasks), 'GET /api/tasks responde 200');

  const calRes = await apiJson('/api/calendar', { cookie: adminCookie });
  check(calRes.status === 200 && Array.isArray(calRes.json?.events), 'GET /api/calendar responde 200');

  const repAdmin = await apiJson('/api/reports?period=all', { cookie: adminCookie });
  const repTienda = await apiJson('/api/reports?period=all', { cookie: tiendaCookie });
  check(repAdmin.status === 200 && repAdmin.json?.showCosts === true && repAdmin.json?.margins !== null, 'ADMIN ve márgenes en /api/reports');
  check(repTienda.status === 200 && repTienda.json?.showCosts === false && repTienda.json?.margins === null, 'TIENDA no ve costos/márgenes en /api/reports');

  const exportRes = await fetch(`${process.env.E2E_BASE_URL || 'http://127.0.0.1:3011'}/api/reports/export?period=all`, {
    headers: { cookie: adminCookie },
  });
  const expBytes = new Uint8Array(await exportRes.arrayBuffer());
  check(exportRes.status === 200 && expBytes[0] === 0x50 && expBytes[1] === 0x4b, '/api/reports/export devuelve XLSX ZIP válido');

  summarizeAndExit('E2E FLUJOS API');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
