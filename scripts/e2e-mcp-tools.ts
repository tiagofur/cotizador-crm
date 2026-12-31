/* E2E: las 28 herramientas MCP de Nahú Cocinas (#63).
   Verifica initialize, ping, tools/list (28), reglas de negocio (tope de descuento TIENDA,
   aprobación ADMIN, vigencia, PDF firmado 7 días + rechazo de token alterado),
   CRM, Tareas, Cobros, Entregas, Posventa, Estadísticas de dirección y AuditLog.
   Ejecutar contra SQLite temporal sembrado:
     DATABASE_URL=file:/tmp/ci-mcp.db bun scripts/e2e-mcp-tools.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { hashPassword, passwordVersion } from '@/lib/server/auth';
import { signMcpAccessToken } from '@/lib/server/mcp/oauth';
import { POST as mcpRoute } from '@/app/api/mcp/route';
import { GET as mcpPdfRoute } from '@/app/api/mcp/pdf/[token]/route';
import { todayIsoDate } from '@/lib/tasks';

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

const stamp = Date.now();
const today = todayIsoDate();

async function main() {
  await db.settings.upsert({
    where: { id: 'default' },
    update: { maxTiendaDiscountPercent: 0.1, quoteValidDays: 15 },
    create: { id: 'default', maxTiendaDiscountPercent: 0.1, quoteValidDays: 15 },
  });

  const furniture = await db.furniture.findFirst({ where: { active: true, pieces: { some: {} } } });
  if (!furniture) throw new Error('Se requiere al menos un mueble sembrado');

  const pwHash = await hashPassword('ClaveSegura123!');
  const admin = await db.user.create({
    data: { name: 'ZZ-MCP Admin', email: `zz-mcp-admin-${stamp}@test.local`, passwordHash: pwHash, role: 'ADMIN' },
  });
  const tienda = await db.user.create({
    data: { name: 'ZZ-MCP Tienda', email: `zz-mcp-tienda-${stamp}@test.local`, passwordHash: pwHash, role: 'TIENDA' },
  });
  const oauthClient = await db.oAuthClient.create({
    data: {
      clientId: `zz-mcp-cli-${stamp}`,
      clientName: 'ZZ-MCP Test',
      redirectUris: JSON.stringify(['https://claude.ai/api/mcp/auth_callback']),
    },
  });
  const adminGrant = await db.oAuthGrant.create({
    data: {
      clientId: oauthClient.clientId,
      userId: admin.id,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeChallenge: 'x',
    },
  });
  const tiendaGrant = await db.oAuthGrant.create({
    data: {
      clientId: oauthClient.clientId,
      userId: tienda.id,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeChallenge: 'x',
    },
  });

  const adminToken = signMcpAccessToken({
    uid: admin.id,
    role: 'ADMIN',
    gid: adminGrant.id,
    cid: oauthClient.clientId,
    pv: passwordVersion(pwHash),
    scope: 'mcp',
  });
  const tiendaToken = signMcpAccessToken({
    uid: tienda.id,
    role: 'TIENDA',
    gid: tiendaGrant.id,
    cid: oauthClient.clientId,
    pv: passwordVersion(pwHash),
    scope: 'mcp',
  });

  const rpc = async (token: string, method: string, params?: Record<string, unknown>) => {
    const res = await mcpRoute(
      new NextRequest('https://crm.nahu.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
    );
    return res.json() as Promise<{ result?: any; error?: any }>;
  };

  const callTool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args });
    const text = r.result?.content?.[0]?.text ?? '';
    const isError = Boolean(r.result?.isError);
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { isError, data, text };
  };

  let createdClientId = '';
  let createdTaskId = '';
  let createdQuoteId = '';

  try {
    // 1) Protocol handshake & tools/list (28 tools)
    const init = await rpc(adminToken, 'initialize', {});
    check(init.result?.serverInfo?.name === 'nahu-cocinas-mcp', 'initialize responde serverInfo');

    const list = await rpc(adminToken, 'tools/list');
    const tools = (list.result?.tools ?? []) as { name: string }[];
    check(tools.length === 28, 'tools/list expone exactamente 28 herramientas', String(tools.length));

    // 2) Catalog (ADMIN sees saleFactor; TIENDA does not)
    const catAdmin = await callTool(adminToken, 'ver_catalogo');
    const catTienda = await callTool(tiendaToken, 'ver_catalogo');
    check(!catAdmin.isError && catAdmin.data.maquilaRates.saleFactor !== undefined, 'ver_catalogo ADMIN incluye saleFactor');
    check(!catTienda.isError && catTienda.data.maquilaRates.saleFactor === undefined, 'ver_catalogo TIENDA oculta saleFactor y costos');

    // 3) CRM flow
    const cRes = await callTool(tiendaToken, 'crear_cliente', {
      name: `ZZ-MCP Cliente ${stamp}`,
      phone: '5512345678',
      nextFollowUpAt: today,
    });
    check(!cRes.isError && Boolean(cRes.data.client?.id), 'crear_cliente crea cliente CRM');
    createdClientId = cRes.data.client.id;

    const searchRes = await callTool(tiendaToken, 'buscar_clientes', { query: `ZZ-MCP Cliente ${stamp}` });
    check(!searchRes.isError && searchRes.data.clients.length === 1, 'buscar_clientes encuentra cliente');

    const detRes = await callTool(tiendaToken, 'ver_cliente', { clientId: createdClientId });
    check(!detRes.isError && detRes.data.client.id === createdClientId, 'ver_cliente devuelve detalle');

    const segRes = await callTool(tiendaToken, 'seguimientos_clientes');
    check(!segRes.isError && segRes.data.followUps.some((f: any) => f.id === createdClientId), 'seguimientos_clientes incluye el cliente');

    const intRes = await callTool(tiendaToken, 'registrar_seguimiento_cliente', {
      clientId: createdClientId,
      type: 'LLAMADA',
      content: 'Interesado en cocina L',
    });
    check(!intRes.isError && Boolean(intRes.data.interaction?.id), 'registrar_seguimiento_cliente registra contacto');

    const postRes = await callTool(tiendaToken, 'posponer_seguimiento_cliente', {
      clientId: createdClientId,
      nextFollowUpAt: today,
    });
    check(!postRes.isError, 'posponer_seguimiento_cliente actualiza fecha');

    // 4) Tasks flow
    const tCreate = await callTool(tiendaToken, 'crear_tarea', {
      title: `ZZ-MCP Tarea ${stamp}`,
      clientId: createdClientId,
      dueDate: today,
      items: ['Confirmar color'],
    });
    check(!tCreate.isError && Boolean(tCreate.data.task?.id), 'crear_tarea crea tarea con subtarea');
    createdTaskId = tCreate.data.task.id;

    const myT = await callTool(tiendaToken, 'mis_tareas', { view: 'hoy' });
    check(!myT.isError && myT.data.tasks.some((t: any) => t.id === createdTaskId), 'mis_tareas devuelve la tarea de hoy');

    const allT = await callTool(adminToken, 'listar_tareas', { search: `ZZ-MCP Tarea ${stamp}` });
    check(!allT.isError && allT.data.tasks.length === 1, 'listar_tareas ADMIN encuentra la tarea');

    const updT = await callTool(tiendaToken, 'actualizar_tarea', { taskId: createdTaskId, priority: 'ALTA' });
    check(!updT.isError && updT.data.task.priority === 'ALTA', 'actualizar_tarea cambia prioridad');

    const crmT = await callTool(tiendaToken, 'enviar_tarea_crm', {
      taskId: createdTaskId,
      content: 'Resultado desde MCP',
      followUpAction: 'KEEP',
    });
    check(!crmT.isError, 'enviar_tarea_crm registra resultado en CRM');

    const doneT = await callTool(tiendaToken, 'completar_tarea', { taskId: createdTaskId });
    check(!doneT.isError && doneT.data.task.status === 'HECHA', 'completar_tarea marca HECHA');

    // 5) Quotation with TIENDA discount > 10% cap => blocked PDF/order => ADMIN approves => PDF + Order + Payment
    const qRes = await callTool(tiendaToken, 'crear_cotizacion', {
      kind: 'MUEBLE',
      clientId: createdClientId,
      clientName: `ZZ-MCP Cliente ${stamp}`,
      finish: 'BLANCO',
      discountPercent: 0.2, // exceeds 10% cap
      items: [{ furnitureId: furniture.id, qty: 1 }],
    });
    check(
      !qRes.isError && qRes.data.quotation?.discountApproval === 'PENDIENTE',
      'crear_cotizacion TIENDA con 20% queda PENDIENTE de aprobación'
    );
    createdQuoteId = qRes.data.quotation.id;
    const folio = qRes.data.quotation.folio as string;

    const blockedPdf = await callTool(tiendaToken, 'pdf_cotizacion', { ref: folio });
    check(blockedPdf.isError, 'pdf_cotizacion bloqueado mientras el descuento está pendiente');

    const blockedOrder = await callTool(tiendaToken, 'convertir_a_pedido', { ref: folio });
    check(blockedOrder.isError, 'convertir_a_pedido bloqueado mientras el descuento está pendiente');

    const tiendaApprove = await callTool(tiendaToken, 'aprobar_descuento', { ref: folio, decision: 'APPROVE' });
    check(tiendaApprove.isError, 'TIENDA NO puede ejecutar aprobar_descuento');

    const adminApprove = await callTool(adminToken, 'aprobar_descuento', { ref: folio, decision: 'APPROVE', note: 'OK MCP' });
    check(!adminApprove.isError && adminApprove.data.quotation?.discountApproval === 'APROBADO', 'ADMIN aprueba descuento vía MCP');

    // Signed commercial PDF link (7 days)
    const pdfRes = await callTool(tiendaToken, 'pdf_cotizacion', { ref: folio });
    check(!pdfRes.isError && String(pdfRes.data.url).includes('/api/mcp/pdf/'), 'pdf_cotizacion genera enlace firmado');
    const pdfToken = String(pdfRes.data.url).split('/api/mcp/pdf/')[1];
    const pdfHttp = await mcpPdfRoute(new NextRequest(`https://crm.nahu.test/api/mcp/pdf/${pdfToken}`), {
      params: Promise.resolve({ token: pdfToken }),
    });
    const pdfBytes = new Uint8Array(await pdfHttp.arrayBuffer());
    const magic = new TextDecoder().decode(pdfBytes.slice(0, 5));
    check(pdfHttp.status === 200 && magic === '%PDF-', 'GET /api/mcp/pdf/[token] devuelve PDF válido');

    const badPdfHttp = await mcpPdfRoute(new NextRequest('https://crm.nahu.test/api/mcp/pdf/tampered.token'), {
      params: Promise.resolve({ token: 'tampered.token' }),
    });
    check(badPdfHttp.status === 401, 'token de PDF alterado devuelve 401');

    // Status change -> ENVIADA sets validUntil
    const sentRes = await callTool(tiendaToken, 'cambiar_estado_cotizacion', { ref: folio, status: 'ENVIADA' });
    check(!sentRes.isError && Boolean(sentRes.data.quotation?.validUntil), 'cambiar_estado_cotizacion a ENVIADA congela validUntil');

    const listQ = await callTool(tiendaToken, 'listar_cotizaciones', { search: folio });
    check(!listQ.isError && listQ.data.quotations.length === 1, 'listar_cotizaciones encuentra folio');

    const verQ = await callTool(tiendaToken, 'ver_cotizacion', { ref: folio });
    check(!verQ.isError && verQ.data.quotation.folio === folio, 'ver_cotizacion por folio');

    // Convert to order -> Payment -> Balance -> Deliveries -> Warranties
    const ordRes = await callTool(tiendaToken, 'convertir_a_pedido', { ref: folio });
    check(!ordRes.isError && Boolean(ordRes.data.quotation?.orderCode), 'convertir_a_pedido genera orderCode');
    const orderCode = ordRes.data.quotation.orderCode as string;

    const payRes = await callTool(tiendaToken, 'registrar_pago', {
      ref: orderCode,
      amount: 1000,
      method: 'TRANSFERENCIA',
      reference: 'MCP-01',
    });
    check(!payRes.isError && payRes.data.summary.collected === 1000, 'registrar_pago registra cobro');

    const balRes = await callTool(tiendaToken, 'ver_saldo_pedido', { ref: orderCode });
    check(!balRes.isError && balRes.data.summary.collected === 1000, 'ver_saldo_pedido devuelve saldo real');

    const delRes = await callTool(tiendaToken, 'ver_entregas_pedido', { ref: orderCode });
    check(!delRes.isError && delRes.data.progress.status === 'SIN_ENTREGAS', 'ver_entregas_pedido devuelve avance');

    const garRes = await callTool(tiendaToken, 'listar_garantias');
    check(!garRes.isError && Array.isArray(garRes.data.cases), 'listar_garantias responde lista');

    // 6) Executive stats tools (4)
    const rNeg = await callTool(adminToken, 'resumen_negocio', { period: 'all' });
    check(!rNeg.isError && rNeg.data.sales.ordersCount >= 1, 'resumen_negocio devuelve reporte ejecutivo');

    const pCur = await callTool(adminToken, 'pedidos_en_curso');
    check(!pCur.isError && pCur.data.queue.some((q: any) => q.orderCode === orderCode), 'pedidos_en_curso incluye el pedido');

    const sCot = await callTool(adminToken, 'seguimiento_cotizaciones');
    check(!sCot.isError && Array.isArray(sCot.data.quotations), 'seguimiento_cotizaciones responde lista');

    const cxc = await callTool(adminToken, 'cuentas_por_cobrar');
    check(!cxc.isError && cxc.data.ordersWithBalance >= 1, 'cuentas_por_cobrar refleja cartera viva');

    // 7) AuditLog traces contain "desde asistente (MCP)"
    const mcpAudits = await db.auditLog.count({
      where: { summary: { contains: 'desde asistente (MCP)' } },
    });
    check(mcpAudits >= 8, 'AuditLog registra escrituras con "desde asistente (MCP)"', String(mcpAudits));
  } finally {
    if (createdQuoteId) {
      await db.payment.deleteMany({ where: { quotationId: createdQuoteId, kind: 'REVERSA' } });
      await db.payment.deleteMany({ where: { quotationId: createdQuoteId } });
      await db.quotationStatusLog.deleteMany({ where: { quotationId: createdQuoteId } });
      await db.quotation.deleteMany({ where: { id: createdQuoteId } });
    }
    if (createdTaskId) {
      await db.task.deleteMany({ where: { id: createdTaskId } });
    }
    if (createdClientId) {
      await db.interaction.deleteMany({ where: { clientId: createdClientId } });
      await db.client.deleteMany({ where: { id: createdClientId } });
    }
    await db.oAuthGrant.deleteMany({ where: { clientId: oauthClient.clientId } });
    await db.oAuthClient.deleteMany({ where: { clientId: oauthClient.clientId } });
    await db.user.deleteMany({ where: { id: { in: [admin.id, tienda.id] } } });
    await db.auditLog.deleteMany({ where: { summary: { contains: 'desde asistente (MCP)' } } });
  }

  console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
  process.exit(failures > 0 ? 1 : 0);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
