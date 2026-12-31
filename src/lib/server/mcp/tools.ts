/* ============================================================
 * 28 MCP tools for Nahú Cocinas (#63).
 * - Server-side pricing (queries.ts / pricing.ts / maquila-pricing.ts)
 * - Strict ADMIN vs TIENDA role guards (never CLIENTE/DISTRIBUIDOR)
 * - Reuses existing business rules (discount cap, quote expiry, status transitions,
 *   payment/due math, deliveries, order delays, executive reports)
 * - Every write logs an AuditLog entry containing "desde asistente (MCP)"
 * ============================================================ */
import { db } from '@/lib/db';
import { discountBlockMessage, isDiscountApprovalBlocked } from '@/lib/discount-rules';
import { isQuoteExpired, sentStamp } from '@/lib/quote-expiry';
import {
  conversionProblem,
  reasonProblem,
  statusChangeProblem,
} from '@/lib/quotation-status';
import {
  billableTotal,
  paymentInputProblem,
  summarizePayments,
} from '@/lib/payments';
import { buildOrderDelayQueue, summarizeOrderDelays } from '@/lib/order-delays';
import { isReportPeriod, type ReportPeriod } from '@/lib/reports';
import { recordAudit } from '@/lib/server/audit';
import {
  clientInclude,
  logSaleToCrm,
  parseDateInput,
  parseInteractionType,
  parseKind,
  parseStage,
  serializeClient,
  syncLastContact,
} from '@/lib/server/crm';
import { progressFor, listDeliveries } from '@/lib/server/deliveries';
import { applyDiscountApprovalDecision } from '@/lib/server/discounts';
import { internalDocumentsWhere } from '@/lib/server/distributors';
import { publicBaseUrl, signPdfToken } from '@/lib/server/mcp/oauth';
import { dueScheduleFor, paymentSummary } from '@/lib/server/payments';
import {
  createQuotationFromInput,
  getSettings,
  nextOrderCode,
  quotationInclude,
  type QuotationCreateInput,
} from '@/lib/server/queries';
import { buildExecutiveReport } from '@/lib/server/reports';
import { statusLogCreate } from '@/lib/server/status-log';
import { createTask, listTasks, updateTask } from '@/lib/server/tasks/core';
import { sendTaskToCrm } from '@/lib/server/tasks/crm';
import { todayIsoDate } from '@/lib/tasks';
import type { QuotationStatus, SessionUserDTO } from '@/lib/types';

export interface McpToolContext {
  user: SessionUserDTO;
  baseUrl: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: McpToolContext) => Promise<unknown>;
}

class ToolError extends Error {
  constructor(message: string) {
    super(message);
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const optStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

async function findQuotationByRef(refRaw: unknown) {
  const ref = str(refRaw);
  if (!ref) throw new ToolError('Indica id, folio o orderCode de la cotización/pedido');
  const q = await db.quotation.findFirst({
    where: {
      OR: [{ id: ref }, { folio: ref }, { orderCode: ref }],
    },
    include: quotationInclude,
  });
  if (!q) throw new ToolError(`Cotización o pedido no encontrado: ${ref}`);
  return q;
}

async function auditMcp(
  ctx: McpToolContext,
  action: string,
  entity: string,
  entityId: string,
  summary: string
) {
  await recordAudit({
    user: { name: ctx.user.name, role: ctx.user.role },
    action,
    entity,
    entityId,
    summary: `${summary} desde asistente (MCP)`,
  });
}

export const MCP_TOOLS: McpToolDef[] = [
  /* ===================== 1. CATÁLOGO (1) ===================== */
  {
    name: 'ver_catalogo',
    description:
      'Consulta muebles activos, materiales, cubiertas, perfiles de acabado y tarifario de maquila. Oculta costos internos para TIENDA.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filtro opcional por nombre o código' },
      },
    },
    handler: async (args, ctx) => {
      const q = str(args.search).toLowerCase();
      const showCosts = ctx.user.role === 'ADMIN';
      const [furniture, materials, finishProfiles, settings] = await Promise.all([
        db.furniture.findMany({
          where: { active: true },
          include: { line: { select: { name: true } } },
          orderBy: [{ order: 'asc' }, { code: 'asc' }],
        }),
        db.material.findMany({ where: { active: true }, orderBy: [{ type: 'asc' }, { name: 'asc' }] }),
        db.finishProfile.findMany({ where: { active: true }, orderBy: { order: 'asc' } }),
        getSettings(),
      ]);

      const match = (s: string) => !q || s.toLowerCase().includes(q);
      return {
        furniture: furniture
          .filter((f) => match(`${f.code} ${f.name} ${f.category}`))
          .map((f) => ({
            id: f.id,
            code: f.code,
            name: f.name,
            line: f.line?.name ?? null,
            category: f.category,
            dimensionsMm: { width: f.width, height: f.height, depth: f.depth },
            appliesCountertop: f.appliesCountertop,
          })),
        materials: materials
          .filter((m) => match(`${m.name} ${m.type}`))
          .map((m) => ({
            id: m.id,
            name: m.name,
            type: m.type,
            thickness: m.thickness,
            isMaderado: m.isMaderado,
            ...(showCosts
              ? {
                  costPerM2: m.costPerM2,
                  costPerMl: m.costPerMl,
                  sheetCost: m.sheetCost,
                  edgeBandCostMl: m.edgeBandCostMl,
                }
              : {}),
          })),
        finishProfiles: finishProfiles.map((fp) => ({
          id: fp.id,
          name: fp.name,
          usePieceMaterials: fp.usePieceMaterials,
        })),
        maquilaRates: {
          cutCostPerPass: settings.cutCostPerPass,
          edgeBandServiceCostMl: settings.edgeBandServiceCostMl,
          ivaRate: settings.ivaRate,
          deliveryDaysCocina: settings.deliveryDaysCocina,
          deliveryDaysMaquila: settings.deliveryDaysMaquila,
          quoteValidDays: settings.quoteValidDays,
          maxTiendaDiscountPercent: settings.maxTiendaDiscountPercent,
          ...(showCosts ? { saleFactor: settings.saleFactor } : {}),
        },
      };
    },
  },

  /* ===================== 2. CRM Y TAREAS (12) ===================== */
  {
    name: 'buscar_clientes',
    description: 'Busca clientes en el CRM por nombre, empresa, teléfono o correo.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Texto de búsqueda' },
        stage: { type: 'string', description: 'Filtro opcional de etapa' },
      },
    },
    handler: async (args) => {
      const q = str(args.query).toLowerCase();
      const stage = optStr(args.stage);
      const rows = await db.client.findMany({
        where: stage ? { stage } : undefined,
        include: clientInclude,
        orderBy: { updatedAt: 'desc' },
        take: 100,
      });
      const filtered = q
        ? rows.filter((c) =>
            [c.name, c.company, c.phone, c.email].filter(Boolean).join(' ').toLowerCase().includes(q)
          )
        : rows;
      return { clients: filtered.slice(0, 30).map(serializeClient) };
    },
  },
  {
    name: 'crear_cliente',
    description: 'Crea un nuevo cliente en el CRM.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        kind: { type: 'string', enum: ['CARPINTERO', 'DISTRIBUIDOR', 'FABRICA', 'PROSPECTO', 'OTRO'] },
        stage: { type: 'string' },
        company: { type: 'string' },
        phone: { type: 'string' },
        email: { type: 'string' },
        address: { type: 'string' },
        city: { type: 'string' },
        notes: { type: 'string' },
        nextFollowUpAt: { type: 'string', description: 'YYYY-MM-DD' },
      },
    },
    handler: async (args, ctx) => {
      const name = str(args.name);
      if (!name) throw new ToolError('El nombre del cliente es obligatorio');
      const kind = parseKind(args.kind) ?? 'PROSPECTO';
      const stage = parseStage(args.stage) ?? 'PROSPECTANDO';
      const nextFollowUpAt = args.nextFollowUpAt ? parseDateInput(args.nextFollowUpAt, 'create') : null;
      const client = await db.client.create({
        data: {
          name,
          kind,
          stage,
          company: optStr(args.company),
          phone: optStr(args.phone),
          email: optStr(args.email),
          address: optStr(args.address),
          city: optStr(args.city),
          notes: optStr(args.notes),
          nextFollowUpAt: nextFollowUpAt ?? null,
          ownerId: ctx.user.id,
        },
        include: clientInclude,
      });
      await auditMcp(ctx, 'CLIENT_CREATED', 'Client', client.id, `Cliente ${client.name} creado`);
      return { client: serializeClient(client) };
    },
  },
  {
    name: 'ver_cliente',
    description: 'Obtiene el detalle de un cliente, sus últimas interacciones, cotizaciones y tareas abiertas.',
    inputSchema: {
      type: 'object',
      required: ['clientId'],
      properties: {
        clientId: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const clientId = str(args.clientId);
      const client = await db.client.findUnique({
        where: { id: clientId },
        include: {
          ...clientInclude,
          interactions: { orderBy: { occurredAt: 'desc' }, take: 15 },
          quotations: {
            select: { id: true, folio: true, orderCode: true, status: true, kind: true, totalWithIva: true, validUntil: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 15,
          },
        },
      });
      if (!client) throw new ToolError('Cliente no encontrado');
      const tasks = await listTasks({ user: ctx.user, clientId });
      return {
        client: serializeClient(client),
        interactions: client.interactions,
        quotations: client.quotations,
        openTasks: tasks.filter((t) => t.status === 'PENDIENTE' || t.status === 'EN_PROGRESO'),
      };
    },
  },
  {
    name: 'seguimientos_clientes',
    description: 'Lista clientes activos con próximo seguimiento vencido o próximo en CRM.',
    inputSchema: {
      type: 'object',
      properties: {
        onlyOverdue: { type: 'boolean' },
      },
    },
    handler: async (args) => {
      const today = todayIsoDate();
      const rows = await db.client.findMany({
        where: { stage: { not: 'PERDIDO' }, nextFollowUpAt: { not: null } },
        include: clientInclude,
        orderBy: { nextFollowUpAt: 'asc' },
      });
      const list = rows
        .map((c) => {
          const followUpDay = c.nextFollowUpAt ? c.nextFollowUpAt.toISOString().slice(0, 10) : null;
          return {
            ...serializeClient(c),
            followUpDay,
            overdue: Boolean(followUpDay && followUpDay < today),
          };
        })
        .filter((c) => (!args.onlyOverdue ? true : c.overdue));
      return { today, followUps: list };
    },
  },
  {
    name: 'registrar_seguimiento_cliente',
    description: 'Registra una interacción real de seguimiento en el CRM (countsAsContact = true).',
    inputSchema: {
      type: 'object',
      required: ['clientId', 'content'],
      properties: {
        clientId: { type: 'string' },
        type: { type: 'string', enum: ['LLAMADA', 'WHATSAPP', 'EMAIL', 'VISITA', 'COTIZACION', 'NOTA'] },
        subject: { type: 'string' },
        content: { type: 'string' },
        nextFollowUpAt: { type: 'string', description: 'YYYY-MM-DD opcional para reagendar' },
        stage: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const clientId = str(args.clientId);
      const content = str(args.content);
      if (!clientId || !content) throw new ToolError('clientId y content son obligatorios');
      const client = await db.client.findUnique({ where: { id: clientId } });
      if (!client) throw new ToolError('Cliente no encontrado');

      const type = parseInteractionType(args.type) ?? 'NOTA';
      const stage = args.stage ? parseStage(args.stage) : null;
      const nextFollowUp =
        args.nextFollowUpAt !== undefined
          ? parseDateInput(args.nextFollowUpAt, 'patch')
          : undefined;

      const interaction = await db.interaction.create({
        data: {
          clientId,
          type,
          subject: optStr(args.subject),
          content,
          occurredAt: new Date(),
          userId: ctx.user.id,
          userName: ctx.user.name,
          countsAsContact: true,
        },
      });
      await syncLastContact(clientId);
      if (stage || nextFollowUp !== undefined) {
        await db.client.update({
          where: { id: clientId },
          data: {
            ...(stage ? { stage } : {}),
            ...(nextFollowUp !== undefined ? { nextFollowUpAt: nextFollowUp } : {}),
          },
        });
      }
      await auditMcp(ctx, 'INTERACTION_CREATED', 'Client', clientId, `Seguimiento (${type}) registrado para ${client.name}`);
      return { interaction };
    },
  },
  {
    name: 'posponer_seguimiento_cliente',
    description: 'Reprograma la fecha nextFollowUpAt de un cliente.',
    inputSchema: {
      type: 'object',
      required: ['clientId', 'nextFollowUpAt'],
      properties: {
        clientId: { type: 'string' },
        nextFollowUpAt: { type: 'string', description: 'YYYY-MM-DD' },
      },
    },
    handler: async (args, ctx) => {
      const clientId = str(args.clientId);
      const parsed = parseDateInput(args.nextFollowUpAt, 'create');
      if (!parsed) throw new ToolError('Fecha nextFollowUpAt inválida (usa YYYY-MM-DD)');
      const client = await db.client.update({
        where: { id: clientId },
        data: { nextFollowUpAt: parsed },
        include: clientInclude,
      });
      await auditMcp(ctx, 'FOLLOWUP_POSTPONED', 'Client', clientId, `Seguimiento de ${client.name} pospuesto a ${str(args.nextFollowUpAt)}`);
      return { client: serializeClient(client) };
    },
  },
  {
    name: 'crear_tarea',
    description: 'Crea una nueva tarea interna con subtareas opcionales.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        type: { type: 'string', enum: ['GENERAL', 'SEGUIMIENTO', 'LLAMADA', 'VISITA', 'PRODUCCION', 'ENTREGA', 'COBRANZA'] },
        priority: { type: 'string', enum: ['BAJA', 'MEDIA', 'ALTA', 'URGENTE'] },
        dueDate: { type: 'string', description: 'YYYY-MM-DD' },
        dueTime: { type: 'string', description: 'HH:MM' },
        assigneeId: { type: 'string' },
        clientId: { type: 'string' },
        quotationId: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
      },
    },
    handler: async (args, ctx) => {
      const res = await createTask(args, ctx.user);
      if ('error' in res) throw new ToolError(res.error ?? 'No se pudo enviar la tarea al CRM');
      await auditMcp(ctx, 'TASK_CREATED', 'Task', res.task.id, `Tarea "${res.task.title}" creada`);
      return res;
    },
  },
  {
    name: 'mis_tareas',
    description: 'Lista las tareas asignadas o creadas por el usuario autenticado.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['vencidas', 'hoy', 'manana', 'semana', 'sin_fecha', 'hechas', 'todas'] },
      },
    },
    handler: async (args, ctx) => {
      const tasks = await listTasks({
        user: ctx.user,
        view: optStr(args.view) as Parameters<typeof listTasks>[0]['view'],
        assigneeId: ctx.user.role === 'ADMIN' ? ctx.user.id : null,
      });
      return { tasks };
    },
  },
  {
    name: 'listar_tareas',
    description: 'Lista tareas visibles según rol (ADMIN ve todas; TIENDA solo las suyas).',
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['vencidas', 'hoy', 'manana', 'semana', 'sin_fecha', 'hechas', 'todas'] },
        assigneeId: { type: 'string' },
        clientId: { type: 'string' },
        quotationId: { type: 'string' },
        search: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const tasks = await listTasks({
        user: ctx.user,
        view: optStr(args.view) as Parameters<typeof listTasks>[0]['view'],
        assigneeId: optStr(args.assigneeId),
        clientId: optStr(args.clientId),
        quotationId: optStr(args.quotationId),
        search: optStr(args.search),
      });
      return { tasks };
    },
  },
  {
    name: 'completar_tarea',
    description: 'Marca una tarea como HECHA.',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: { taskId: { type: 'string' } },
    },
    handler: async (args, ctx) => {
      const taskId = str(args.taskId);
      const res = await updateTask(taskId, { status: 'HECHA' }, ctx.user);
      if ('error' in res) throw new ToolError(res.error ?? 'No se pudo enviar la tarea al CRM');
      await auditMcp(ctx, 'TASK_COMPLETED', 'Task', taskId, `Tarea "${res.task.title}" completada`);
      return res;
    },
  },
  {
    name: 'actualizar_tarea',
    description: 'Actualiza título, descripción, prioridad, estado, fecha o subtarea de una tarea.',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        taskId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string' },
        status: { type: 'string' },
        dueDate: { type: 'string' },
        dueTime: { type: 'string' },
        addItemText: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const taskId = str(args.taskId);
      const res = await updateTask(taskId, args, ctx.user);
      if ('error' in res) throw new ToolError(res.error ?? 'No se pudo enviar la tarea al CRM');
      await auditMcp(ctx, 'TASK_UPDATED', 'Task', taskId, `Tarea "${res.task.title}" actualizada`);
      return res;
    },
  },
  {
    name: 'enviar_tarea_crm',
    description: 'Envía el resultado o seguimiento de una tarea vinculada a un cliente hacia el CRM (idempotente).',
    inputSchema: {
      type: 'object',
      required: ['taskId', 'content'],
      properties: {
        taskId: { type: 'string' },
        content: { type: 'string' },
        interactionType: { type: 'string', enum: ['LLAMADA', 'WHATSAPP', 'EMAIL', 'VISITA', 'COTIZACION', 'NOTA'] },
        followUpAction: { type: 'string', enum: ['KEEP', 'CLEAR', 'SET'] },
        nextFollowUpAt: { type: 'string' },
        expectedNextFollowUpAt: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const taskId = str(args.taskId);
      const res = await sendTaskToCrm(taskId, args, ctx.user);
      if ('error' in res) throw new ToolError(res.error ?? 'No se pudo enviar la tarea al CRM');
      await auditMcp(ctx, 'TASK_SENT_CRM', 'Task', taskId, `Resultado de tarea enviado al CRM`);
      return res;
    },
  },

  /* ===================== 3. COTIZACIONES Y PEDIDOS (7) ===================== */
  {
    name: 'crear_cotizacion',
    description:
      'Crea una cotización de Cocinas (MUEBLE) o Maquila (MAQUILA) usando el motor de precios del servidor y respetando el tope de descuento de TIENDA.',
    inputSchema: {
      type: 'object',
      required: ['clientName'],
      properties: {
        kind: { type: 'string', enum: ['MUEBLE', 'MAQUILA'] },
        clientId: { type: 'string' },
        clientName: { type: 'string' },
        clientPhone: { type: 'string' },
        clientEmail: { type: 'string' },
        title: { type: 'string' },
        notes: { type: 'string' },
        finish: { type: 'string', description: 'BLANCO, MADERADO o id de FinishProfile' },
        countertopMaterialId: { type: 'string' },
        applyDistributor: { type: 'boolean' },
        discountPercent: { type: 'number', description: 'Descuento comercial decimal 0..0.9 (ej. 0.08 = 8%)' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['furnitureId', 'qty'],
            properties: { furnitureId: { type: 'string' }, qty: { type: 'number' } },
          },
        },
        maquilaLines: {
          type: 'array',
          items: {
            type: 'object',
            required: ['materialId', 'sheetsQty', 'edgeBandMl'],
            properties: {
              materialId: { type: 'string' },
              sheetsQty: { type: 'number' },
              edgeBandMl: { type: 'number' },
              notes: { type: 'string' },
            },
          },
        },
        cutQty: { type: 'number' },
      },
    },
    handler: async (args, ctx) => {
      const clientName = str(args.clientName);
      if (!clientName) throw new ToolError('clientName es obligatorio');
      const kind = args.kind === 'MAQUILA' ? 'MAQUILA' : 'MUEBLE';
      const items = Array.isArray(args.items)
        ? (args.items as { furnitureId: string; qty: number }[])
        : [];
      const maquilaLines = Array.isArray(args.maquilaLines)
        ? (args.maquilaLines as QuotationCreateInput['maquilaLines'])
        : undefined;

      const input: QuotationCreateInput = {
        kind,
        clientId: optStr(args.clientId),
        clientName,
        clientPhone: optStr(args.clientPhone),
        clientEmail: optStr(args.clientEmail),
        title: optStr(args.title),
        notes: optStr(args.notes),
        finish: optStr(args.finish) ?? 'BLANCO',
        countertopMaterialId: optStr(args.countertopMaterialId),
        applyDistributor: Boolean(args.applyDistributor),
        discountPercent: typeof args.discountPercent === 'number' ? args.discountPercent : undefined,
        items,
        maquilaLines,
        cutQty: typeof args.cutQty === 'number' ? args.cutQty : undefined,
      };
      const created = await createQuotationFromInput(input, {
        name: ctx.user.name,
        role: ctx.user.role,
      });
      await auditMcp(ctx, 'QUOTATION_CREATED', 'Quotation', created.id, `Cotización ${created.folio} creada`);
      return { quotation: created };
    },
  },
  {
    name: 'listar_cotizaciones',
    description: 'Lista cotizaciones y pedidos internos (excluye borradores no enviados de distribuidor).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        kind: { type: 'string', enum: ['MUEBLE', 'MAQUILA'] },
        search: { type: 'string' },
        limit: { type: 'number' },
      },
    },
    handler: async (args) => {
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 25));
      const status = optStr(args.status);
      const kind = optStr(args.kind);
      const q = str(args.search).toLowerCase();
      const rows = await db.quotation.findMany({
        where: {
          ...internalDocumentsWhere,
          ...(status ? { status } : {}),
          ...(kind ? { kind } : {}),
        },
        select: {
          id: true,
          folio: true,
          orderCode: true,
          kind: true,
          source: true,
          status: true,
          clientName: true,
          totalWithIva: true,
          distributorTotal: true,
          applyDistributor: true,
          discountPercent: true,
          discountApproval: true,
          validUntil: true,
          estimatedDeliveryAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      const filtered = q
        ? rows.filter((r) => [r.folio, r.orderCode, r.clientName].filter(Boolean).join(' ').toLowerCase().includes(q))
        : rows;
      return { quotations: filtered.slice(0, limit) };
    },
  },
  {
    name: 'ver_cotizacion',
    description: 'Consulta una cotización o pedido por id, folio o orderCode (sin notas internas privadas si no aplica).',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: { ref: { type: 'string', description: 'id, folio (COT-...) o pedido (PED-...)' } },
    },
    handler: async (args, ctx) => {
      const q = await findQuotationByRef(args.ref);
      const expired = isQuoteExpired({ orderCode: q.orderCode, status: q.status, validUntil: q.validUntil });
      const showCosts = ctx.user.role === 'ADMIN';
      return {
        quotation: {
          ...q,
          ...(showCosts ? {} : { furnitureCost: undefined, countertopCost: undefined }),
          isExpired: expired,
          discountBlocked: isDiscountApprovalBlocked(q),
        },
      };
    },
  },
  {
    name: 'pdf_cotizacion',
    description: 'Genera un enlace firmado (vigente 7 días) al PDF comercial sin costos internos.',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: { ref: { type: 'string' } },
    },
    handler: async (args, ctx) => {
      const q = await findQuotationByRef(args.ref);
      if (isDiscountApprovalBlocked(q)) {
        throw new ToolError(discountBlockMessage(q) ?? 'Descuento pendiente de aprobación por ADMIN');
      }
      const token = signPdfToken(q.id);
      const url = `${ctx.baseUrl}/api/mcp/pdf/${token}`;
      await auditMcp(ctx, 'QUOTATION_PDF_LINK', 'Quotation', q.id, `Enlace PDF comercial generado para ${q.folio}`);
      return { folio: q.folio, url, expiresInDays: 7 };
    },
  },
  {
    name: 'cambiar_estado_cotizacion',
    description: 'Cambia el estado de una cotización o pedido respetando transiciones, vigencia y aprobación de descuento.',
    inputSchema: {
      type: 'object',
      required: ['ref', 'status'],
      properties: {
        ref: { type: 'string' },
        status: { type: 'string' },
        reason: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const q = await findQuotationByRef(args.ref);
      const next = str(args.status) as QuotationStatus;
      const reason = optStr(args.reason);

      const transitionErr = statusChangeProblem(
        { orderCode: q.orderCode, source: q.source, status: q.status, cutsEstimated: !!q.cutsEstimated },
        next
      );
      if (transitionErr) throw new ToolError(transitionErr);

      const reasonErr = reasonProblem(q.status, next, reason);
      if (reasonErr) throw new ToolError(reasonErr);

      if ((next === 'ENVIADA' || next === 'ACEPTADA') && isDiscountApprovalBlocked(q)) {
        throw new ToolError(discountBlockMessage(q) ?? 'Descuento pendiente de aprobación por ADMIN');
      }
      if (
        next === 'ACEPTADA' &&
        isQuoteExpired({ orderCode: q.orderCode, status: q.status, validUntil: q.validUntil })
      ) {
        throw new ToolError('Esta cotización está vencida: renuévala antes de aceptarla');
      }

      const settings = await getSettings();
      const extra = next === 'ENVIADA' && !q.sentAt ? sentStamp(settings.quoteValidDays) : {};
      const [updated] = await db.$transaction([
        db.quotation.update({
          where: { id: q.id },
          data: { status: next, ...extra },
          include: quotationInclude,
        }),
        statusLogCreate(q.id, q.status, next, ctx.user, reason),
      ]);
      await auditMcp(ctx, 'QUOTATION_STATUS_CHANGED', 'Quotation', q.id, `${q.folio}: ${q.status} → ${next}`);
      return { quotation: updated };
    },
  },
  {
    name: 'convertir_a_pedido',
    description: 'Convierte una cotización en pedido (asigna folio PED-YYYY-NNNN y pasa a PRODUCCION).',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: { ref: { type: 'string' } },
    },
    handler: async (args, ctx) => {
      const q = await findQuotationByRef(args.ref);
      if (q.orderCode) {
        return { quotation: q, alreadyHadCode: true };
      }
      if (isDiscountApprovalBlocked(q)) {
        throw new ToolError(discountBlockMessage(q) ?? 'Descuento pendiente de aprobación por ADMIN');
      }
      if (isQuoteExpired({ orderCode: q.orderCode, status: q.status, validUntil: q.validUntil })) {
        throw new ToolError('Esta cotización está vencida: renuévala antes de convertirla en pedido');
      }
      const problem = conversionProblem({ status: q.status, cutsEstimated: !!q.cutsEstimated });
      if (problem) throw new ToolError(problem);

      const orderCode = await nextOrderCode();
      const [updated] = await db.$transaction([
        db.quotation.update({
          where: { id: q.id },
          data: { orderCode, status: 'PRODUCCION', productionStartedAt: new Date() },
          include: quotationInclude,
        }),
        statusLogCreate(q.id, q.status, 'PRODUCCION', ctx.user),
      ]);

      if (q.clientId && q.source !== 'DISTRIBUIDOR') {
        await logSaleToCrm(q.clientId, {
          subject: `Pedido ${orderCode}`,
          content: `Se generó el pedido ${orderCode} (cotización ${q.folio}) desde asistente (MCP).`,
        });
      }
      await auditMcp(ctx, 'ORDER_CREATED', 'Quotation', q.id, `Cotización ${q.folio} convertida a pedido ${orderCode}`);
      return { quotation: updated };
    },
  },
  {
    name: 'aprobar_descuento',
    description: 'Aprueba o rechaza un descuento que excede el tope de TIENDA (solo ADMIN).',
    inputSchema: {
      type: 'object',
      required: ['ref', 'decision'],
      properties: {
        ref: { type: 'string' },
        decision: { type: 'string', enum: ['APPROVE', 'REJECT'] },
        note: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      if (ctx.user.role !== 'ADMIN') {
        throw new ToolError('Solo un administrador puede aprobar o rechazar descuentos');
      }
      const q = await findQuotationByRef(args.ref);
      const decision = str(args.decision).toUpperCase() === 'REJECT' ? 'REJECT' : 'APPROVE';
      const result = await applyDiscountApprovalDecision({
        quotationId: q.id,
        decision,
        note: optStr(args.note),
        admin: ctx.user,
      });
      if ('error' in result) throw new ToolError(result.error ?? 'No se pudo resolver la aprobación de descuento');
      await auditMcp(ctx, `DISCOUNT_${decision}`, 'Quotation', q.id, `Descuento de ${q.folio}: ${decision}`);
      return { quotation: result.quotation };
    },
  },

  /* ===================== 4. COBROS, ENTREGAS Y POSVENTA (4) ===================== */
  {
    name: 'registrar_pago',
    description: 'Registra un COBRO real en un pedido existente.',
    inputSchema: {
      type: 'object',
      required: ['ref', 'amount', 'method'],
      properties: {
        ref: { type: 'string' },
        amount: { type: 'number' },
        method: { type: 'string', enum: ['EFECTIVO', 'TRANSFERENCIA', 'TARJETA'] },
        reference: { type: 'string' },
        note: { type: 'string' },
        paidAt: { type: 'string', description: 'YYYY-MM-DD opcional' },
      },
    },
    handler: async (args, ctx) => {
      const q = await findQuotationByRef(args.ref);
      if (!q.orderCode) throw new ToolError('Solo se pueden registrar cobros en documentos que ya son pedido');
      const paidAtRaw = optStr(args.paidAt);
      const problem = paymentInputProblem({
        amount: args.amount,
        method: args.method,
        reference: args.reference,
        note: args.note,
        paidAt: paidAtRaw ? `${paidAtRaw}T12:00:00.000Z` : undefined,
      });
      if (problem) throw new ToolError(problem);

      const paidAt = paidAtRaw ? new Date(`${paidAtRaw}T12:00:00.000Z`) : new Date();
      const payment = await db.payment.create({
        data: {
          quotationId: q.id,
          kind: 'COBRO',
          amount: Number(args.amount),
          method: str(args.method),
          reference: optStr(args.reference),
          note: optStr(args.note),
          paidAt,
          createdById: ctx.user.id,
          createdByName: ctx.user.name,
        },
      });
      const summary = await paymentSummary(q.id, billableTotal(q));
      await auditMcp(
        ctx,
        'PAYMENT_CREATED',
        'Payment',
        payment.id,
        `Cobro de $${payment.amount.toFixed(2)} (${payment.method}) en ${q.orderCode}`
      );
      return { payment, summary };
    },
  },
  {
    name: 'ver_saldo_pedido',
    description: 'Consulta el saldo actual y calendario de vencimientos (PaymentDue) de un pedido.',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: { ref: { type: 'string' } },
    },
    handler: async (args) => {
      const q = await findQuotationByRef(args.ref);
      const [summary, dues] = await Promise.all([
        paymentSummary(q.id, billableTotal(q)),
        dueScheduleFor(q.id),
      ]);
      return { folio: q.folio, orderCode: q.orderCode, summary, dues };
    },
  },
  {
    name: 'ver_entregas_pedido',
    description: 'Consulta el avance de entregas y movimientos registrados de un pedido.',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: { ref: { type: 'string' } },
    },
    handler: async (args) => {
      const q = await findQuotationByRef(args.ref);
      const [progress, deliveries] = await Promise.all([
        progressFor(q.id),
        listDeliveries(q.id),
      ]);
      return { folio: q.folio, orderCode: q.orderCode, progress, deliveries };
    },
  },
  {
    name: 'listar_garantias',
    description: 'Lista incidencias de posventa/garantía filtrando opcionalmente por estado.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ABIERTO', 'PROGRAMADO', 'RESUELTO'] },
      },
    },
    handler: async (args) => {
      const status = optStr(args.status);
      const cases = await db.warrantyCase.findMany({
        where: status ? { status } : undefined,
        include: {
          quotation: { select: { folio: true, orderCode: true, clientName: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return { cases };
    },
  },

  /* ===================== 5. ESTADÍSTICAS DE DIRECCIÓN (4) ===================== */
  {
    name: 'resumen_negocio',
    description: 'Resumen ejecutivo de 5 bloques (ventas por línea, márgenes, conversión, cartera y operación).',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ['month', 'quarter', 'year', 'all'] },
      },
    },
    handler: async (args, ctx) => {
      const raw = optStr(args.period) ?? 'month';
      const period: ReportPeriod = isReportPeriod(raw) ? raw : 'month';
      return buildExecutiveReport({ period, showCosts: ctx.user.role === 'ADMIN' });
    },
  },
  {
    name: 'pedidos_en_curso',
    description: 'Cola FIFO de pedidos abiertos con fechas compromiso y atrasos.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const [settings, orders] = await Promise.all([
        getSettings(),
        db.quotation.findMany({
          where: {
            ...internalDocumentsWhere,
            orderCode: { not: null },
            status: { in: ['PRODUCCION', 'TERMINADO'] },
          },
          select: {
            id: true,
            folio: true,
            orderCode: true,
            kind: true,
            source: true,
            status: true,
            applyDistributor: true,
            clientName: true,
            totalWithIva: true,
            distributorTotal: true,
            estimatedDeliveryAt: true,
            productionStartedAt: true,
            createdAt: true,
            payments: { select: { id: true, kind: true, amount: true, paidAt: true, reversesId: true } },
          },
        }),
      ]);
      const queue = buildOrderDelayQueue(orders, settings);
      return { summary: summarizeOrderDelays(queue), queue };
    },
  },
  {
    name: 'seguimiento_cotizaciones',
    description: 'Lista cotizaciones abiertas (BORRADOR, ENVIADA, ACEPTADA, SOLICITUD, POR_APROBAR) indicando vigencia.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const rows = await db.quotation.findMany({
        where: {
          ...internalDocumentsWhere,
          orderCode: null,
          status: { in: ['SOLICITUD', 'BORRADOR', 'ENVIADA', 'ACEPTADA', 'POR_APROBAR'] },
        },
        select: {
          id: true,
          folio: true,
          kind: true,
          source: true,
          status: true,
          clientName: true,
          totalWithIva: true,
          validUntil: true,
          discountApproval: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return {
        quotations: rows.map((q) => ({
          ...q,
          isExpired: isQuoteExpired({ orderCode: null, status: q.status, validUntil: q.validUntil }),
        })),
      };
    },
  },
  {
    name: 'cuentas_por_cobrar',
    description: 'Resumen vivo de cartera por cobrar y vencimientos atrasados (restando reversas).',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const orders = await db.quotation.findMany({
        where: {
          ...internalDocumentsWhere,
          orderCode: { not: null },
          status: { not: 'CANCELADA' },
        },
        select: {
          id: true,
          folio: true,
          orderCode: true,
          source: true,
          applyDistributor: true,
          clientName: true,
          totalWithIva: true,
          distributorTotal: true,
          payments: { select: { kind: true, amount: true } },
        },
      });
      const items = orders
        .map((o) => {
          const sum = summarizePayments(billableTotal(o), o.payments);
          return {
            id: o.id,
            folio: o.folio,
            orderCode: o.orderCode,
            clientName: o.clientName,
            ...sum,
          };
        })
        .filter((x) => x.pending > 0.005);
      const totalReceivable = Math.round(items.reduce((s, x) => s + x.pending, 0) * 100) / 100;
      return { totalReceivable, ordersWithBalance: items.length, items };
    },
  },
];

const TOOL_MAP = new Map(MCP_TOOLS.map((t) => [t.name, t]));

export function listMcpTools() {
  return MCP_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext
): Promise<{ isError: boolean; text: string }> {
  const tool = TOOL_MAP.get(name);
  if (!tool) {
    return { isError: true, text: `Herramienta desconocida: ${name}` };
  }
  try {
    const result = await tool.handler(args ?? {}, ctx);
    return { isError: false, text: JSON.stringify(result, null, 2) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Error al ejecutar la herramienta';
    return { isError: true, text: msg };
  }
}

export function resolveMcpBaseUrl(req: Parameters<typeof publicBaseUrl>[0]): string {
  return publicBaseUrl(req);
}
