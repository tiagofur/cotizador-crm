import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import {
  canAccessTask,
  isTaskOpen,
  isValidDueDate,
  isValidDueTime,
  matchesTaskView,
  TASK_PRIORITIES,
  TASK_PRIORITY_RANK,
  TASK_STATUSES,
  TASK_TYPES,
  todayIsoDate,
  type TaskDTO,
  type TaskPersonDTO,
  type TaskPriority,
  type TaskStatus,
  type TaskSummaryDTO,
  type TaskType,
  type TaskView,
} from '@/lib/tasks';

export interface TaskActor {
  id: string;
  name: string;
  role: string;
}

export const taskInclude = {
  items: { orderBy: [{ order: 'asc' as const }, { createdAt: 'asc' as const }] },
  crmEntries: { orderBy: { createdAt: 'desc' as const } },
  client: { select: { id: true, name: true, company: true, nextFollowUpAt: true } },
  quotation: { select: { id: true, folio: true, orderCode: true, clientName: true } },
  _count: { select: { notes: true } },
};

type TaskWithRels = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

export function serializeTask(row: TaskWithRels): TaskDTO {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    type: row.type as TaskType,
    priority: row.priority as TaskPriority,
    status: row.status as TaskStatus,
    dueDate: row.dueDate,
    dueTime: row.dueTime,
    assigneeId: row.assigneeId,
    assigneeName: row.assigneeName,
    createdById: row.createdById,
    createdByName: row.createdByName,
    clientId: row.clientId,
    client: row.client
      ? {
          id: row.client.id,
          name: row.client.name,
          company: row.client.company,
          nextFollowUpAt: row.client.nextFollowUpAt ? row.client.nextFollowUpAt.toISOString() : null,
        }
      : null,
    quotationId: row.quotationId,
    quotation: row.quotation,
    autoKey: row.autoKey,
    closedBy: (row.closedBy as 'USER' | 'AUTO' | null) ?? null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    items: row.items.map((it) => ({
      id: it.id,
      taskId: it.taskId,
      text: it.text,
      done: it.done,
      order: it.order,
    })),
    crmEntries: row.crmEntries.map((e) => ({
      id: e.id,
      taskId: e.taskId,
      kind: e.kind,
      interactionId: e.interactionId,
      createdById: e.createdById,
      createdByName: e.createdByName,
      createdAt: e.createdAt.toISOString(),
    })),
    notesCount: row._count.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function cleanStr(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function parseTaskType(raw: unknown): TaskType | null {
  return typeof raw === 'string' && (TASK_TYPES as readonly string[]).includes(raw)
    ? (raw as TaskType)
    : null;
}

function parseTaskPriority(raw: unknown): TaskPriority | null {
  return typeof raw === 'string' && (TASK_PRIORITIES as readonly string[]).includes(raw)
    ? (raw as TaskPriority)
    : null;
}

function parseTaskStatus(raw: unknown): TaskStatus | null {
  return typeof raw === 'string' && (TASK_STATUSES as readonly string[]).includes(raw)
    ? (raw as TaskStatus)
    : null;
}

function sortTasks(tasks: TaskDTO[]): TaskDTO[] {
  return [...tasks].sort((a, b) => {
    const aOpen = isTaskOpen(a.status);
    const bOpen = isTaskOpen(b.status);
    if (aOpen !== bOpen) return aOpen ? -1 : 1;
    const ad = a.dueDate ?? '9999-99-99';
    const bd = b.dueDate ?? '9999-99-99';
    if (ad !== bd) return ad.localeCompare(bd);
    const at = a.dueTime ?? '99:99';
    const bt = b.dueTime ?? '99:99';
    if (at !== bt) return at.localeCompare(bt);
    const pr = TASK_PRIORITY_RANK[a.priority] - TASK_PRIORITY_RANK[b.priority];
    if (pr !== 0) return pr;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export async function listTasks(params: {
  user: TaskActor;
  view?: TaskView | null;
  assigneeId?: string | null;
  type?: string | null;
  priority?: string | null;
  clientId?: string | null;
  quotationId?: string | null;
  search?: string | null;
}): Promise<TaskDTO[]> {
  const where: Prisma.TaskWhereInput = {};
  if (params.user.role !== 'ADMIN') {
    where.OR = [{ assigneeId: params.user.id }, { createdById: params.user.id }];
  } else if (params.assigneeId) {
    where.assigneeId = params.assigneeId;
  }
  if (params.type && params.type !== 'ALL') where.type = params.type;
  if (params.priority && params.priority !== 'ALL') where.priority = params.priority;
  if (params.clientId) where.clientId = params.clientId;
  if (params.quotationId) where.quotationId = params.quotationId;

  const rows = await db.task.findMany({ where, include: taskInclude });
  let tasks = rows.map(serializeTask);

  if (params.view) {
    const today = todayIsoDate();
    tasks = tasks.filter((t) => matchesTaskView(t, params.view!, today));
  }

  const q = params.search?.trim().toLowerCase();
  if (q) {
    tasks = tasks.filter((t) => {
      const hay = [
        t.title,
        t.description,
        t.client?.name,
        t.client?.company,
        t.quotation?.folio,
        t.quotation?.orderCode,
        t.assigneeName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  return sortTasks(tasks);
}

export async function getTaskById(
  id: string,
  user: TaskActor
): Promise<{ task: TaskDTO } | { error: string; status: number }> {
  const row = await db.task.findUnique({ where: { id }, include: taskInclude });
  if (!row) return { error: 'Tarea no encontrada', status: 404 };
  if (!canAccessTask(row, user)) return { error: 'No tienes permiso para ver esta tarea', status: 403 };
  return { task: serializeTask(row) };
}

async function resolveAssignee(
  rawAssigneeId: unknown,
  user: TaskActor
): Promise<{ id: string; name: string } | { error: string; status: number }> {
  const requested = cleanStr(rawAssigneeId, 80);
  if (!requested) {
    return { id: user.id, name: user.name };
  }
  if (user.role !== 'ADMIN' && requested !== user.id) {
    return { error: 'Solo un administrador puede asignar tareas a otro usuario', status: 403 };
  }
  const person = await db.user.findFirst({
    where: { id: requested, active: true, role: { in: ['ADMIN', 'TIENDA'] } },
    select: { id: true, name: true },
  });
  if (!person) {
    return { error: 'Responsable no válido o inactivo', status: 400 };
  }
  return person;
}

export async function createTask(
  body: Record<string, unknown>,
  user: TaskActor
): Promise<{ task: TaskDTO } | { error: string; status: number }> {
  const title = cleanStr(body.title, 200);
  if (!title) return { error: 'Escribe el título de la tarea', status: 400 };

  const type = body.type !== undefined ? parseTaskType(body.type) : 'GENERAL';
  if (!type) return { error: 'Tipo de tarea inválido', status: 400 };

  const priority = body.priority !== undefined ? parseTaskPriority(body.priority) : 'MEDIA';
  if (!priority) return { error: 'Prioridad inválida', status: 400 };

  const dueDateRaw = cleanStr(body.dueDate, 20);
  if (dueDateRaw && !isValidDueDate(dueDateRaw)) {
    return { error: 'Fecha inválida (usa YYYY-MM-DD)', status: 400 };
  }
  const dueTimeRaw = cleanStr(body.dueTime, 10);
  if (dueTimeRaw && !isValidDueTime(dueTimeRaw)) {
    return { error: 'Hora inválida (usa HH:MM)', status: 400 };
  }

  const assignee = await resolveAssignee(body.assigneeId, user);
  if ('error' in assignee) return assignee;

  const clientId = cleanStr(body.clientId, 80);
  if (clientId) {
    const exists = await db.client.findUnique({ where: { id: clientId }, select: { id: true } });
    if (!exists) return { error: 'Cliente no encontrado', status: 404 };
  }

  const quotationId = cleanStr(body.quotationId, 80);
  if (quotationId) {
    const exists = await db.quotation.findUnique({ where: { id: quotationId }, select: { id: true } });
    if (!exists) return { error: 'Cotización o pedido no encontrado', status: 404 };
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  const itemsToCreate = rawItems
    .map((it) => {
      if (typeof it === 'string') return { text: it.trim().slice(0, 240), done: false };
      if (it && typeof it === 'object' && 'text' in it) {
        const obj = it as { text?: unknown; done?: unknown };
        return {
          text: typeof obj.text === 'string' ? obj.text.trim().slice(0, 240) : '',
          done: Boolean(obj.done),
        };
      }
      return { text: '', done: false };
    })
    .filter((it) => it.text.length > 0)
    .map((it, order) => ({ text: it.text, done: it.done, order }));

  const created = await db.task.create({
    data: {
      title,
      description: cleanStr(body.description, 2000),
      type,
      priority,
      status: 'PENDIENTE',
      dueDate: dueDateRaw,
      dueTime: dueTimeRaw,
      assigneeId: assignee.id,
      assigneeName: assignee.name,
      createdById: user.id,
      createdByName: user.name,
      clientId,
      quotationId,
      items: itemsToCreate.length > 0 ? { create: itemsToCreate } : undefined,
    },
    include: taskInclude,
  });

  return { task: serializeTask(created) };
}

export async function updateTask(
  id: string,
  body: Record<string, unknown>,
  user: TaskActor
): Promise<{ task: TaskDTO } | { error: string; status: number }> {
  const existing = await db.task.findUnique({ where: { id }, include: { items: true } });
  if (!existing) return { error: 'Tarea no encontrada', status: 404 };
  if (!canAccessTask(existing, user)) return { error: 'No tienes permiso para editar esta tarea', status: 403 };

  const data: Prisma.TaskUncheckedUpdateInput = {};

  if (body.title !== undefined) {
    const title = cleanStr(body.title, 200);
    if (!title) return { error: 'El título no puede estar vacío', status: 400 };
    data.title = title;
  }
  if (body.description !== undefined) {
    data.description = cleanStr(body.description, 2000);
  }
  if (body.type !== undefined) {
    const type = parseTaskType(body.type);
    if (!type) return { error: 'Tipo de tarea inválido', status: 400 };
    data.type = type;
  }
  if (body.priority !== undefined) {
    const priority = parseTaskPriority(body.priority);
    if (!priority) return { error: 'Prioridad inválida', status: 400 };
    data.priority = priority;
  }
  if (body.status !== undefined) {
    const status = parseTaskStatus(body.status);
    if (!status) return { error: 'Estado inválido', status: 400 };
    data.status = status;
    if (status === 'HECHA') {
      data.closedBy = 'USER';
      if (existing.status !== 'HECHA') {
        data.completedAt = new Date();
      }
    } else if (status === 'CANCELADA') {
      data.closedBy = 'USER';
      data.completedAt = null;
    } else {
      data.closedBy = null;
      data.completedAt = null;
    }
  }
  if (body.dueDate !== undefined) {
    const dueDateRaw = cleanStr(body.dueDate, 20);
    if (dueDateRaw && !isValidDueDate(dueDateRaw)) {
      return { error: 'Fecha inválida (usa YYYY-MM-DD)', status: 400 };
    }
    data.dueDate = dueDateRaw;
  }
  if (body.dueTime !== undefined) {
    const dueTimeRaw = cleanStr(body.dueTime, 10);
    if (dueTimeRaw && !isValidDueTime(dueTimeRaw)) {
      return { error: 'Hora inválida (usa HH:MM)', status: 400 };
    }
    data.dueTime = dueTimeRaw;
  }
  if (body.assigneeId !== undefined) {
    const assignee = await resolveAssignee(body.assigneeId, user);
    if ('error' in assignee) return assignee;
    data.assigneeId = assignee.id;
    data.assigneeName = assignee.name;
  }
  if (body.clientId !== undefined) {
    const clientId = cleanStr(body.clientId, 80);
    if (clientId) {
      const exists = await db.client.findUnique({ where: { id: clientId }, select: { id: true } });
      if (!exists) return { error: 'Cliente no encontrado', status: 404 };
    }
    data.clientId = clientId;
  }
  if (body.quotationId !== undefined) {
    const quotationId = cleanStr(body.quotationId, 80);
    if (quotationId) {
      const exists = await db.quotation.findUnique({ where: { id: quotationId }, select: { id: true } });
      if (!exists) return { error: 'Cotización o pedido no encontrado', status: 404 };
    }
    data.quotationId = quotationId;
  }

  // Optional subtask replacement/append
  if (typeof body.addItemText === 'string' && body.addItemText.trim()) {
    const maxOrder = existing.items.reduce((m, i) => Math.max(m, i.order), -1);
    data.items = {
      create: { text: body.addItemText.trim().slice(0, 240), done: false, order: maxOrder + 1 },
    };
  } else if (Array.isArray(body.items)) {
    const itemsToCreate = body.items
      .map((it) => {
        if (typeof it === 'string') return { text: it.trim().slice(0, 240), done: false };
        if (it && typeof it === 'object' && 'text' in it) {
          const obj = it as { text?: unknown; done?: unknown };
          return {
            text: typeof obj.text === 'string' ? obj.text.trim().slice(0, 240) : '',
            done: Boolean(obj.done),
          };
        }
        return { text: '', done: false };
      })
      .filter((it) => it.text.length > 0)
      .map((it, order) => ({ text: it.text, done: it.done, order }));

    data.items = {
      deleteMany: {},
      create: itemsToCreate,
    };
  }

  const updated = await db.task.update({ where: { id }, data, include: taskInclude });
  return { task: serializeTask(updated) };
}

export async function deleteTask(
  id: string,
  user: TaskActor
): Promise<{ ok: true } | { error: string; status: number }> {
  const existing = await db.task.findUnique({ where: { id } });
  if (!existing) return { error: 'Tarea no encontrada', status: 404 };
  if (!canAccessTask(existing, user)) return { error: 'No tienes permiso para eliminar esta tarea', status: 403 };
  await db.task.delete({ where: { id } });
  return { ok: true };
}

export async function updateTaskItem(
  taskId: string,
  itemId: string,
  body: Record<string, unknown>,
  user: TaskActor
): Promise<{ task: TaskDTO } | { error: string; status: number }> {
  const existing = await db.task.findUnique({ where: { id: taskId } });
  if (!existing) return { error: 'Tarea no encontrada', status: 404 };
  if (!canAccessTask(existing, user)) return { error: 'No tienes permiso para editar esta tarea', status: 403 };

  const item = await db.taskItem.findFirst({ where: { id: itemId, taskId } });
  if (!item) return { error: 'Subtarea no encontrada', status: 404 };

  const data: Prisma.TaskItemUpdateInput = {};
  if (typeof body.done === 'boolean') data.done = body.done;
  if (body.text !== undefined) {
    const text = cleanStr(body.text, 240);
    if (!text) return { error: 'El texto de la subtarea no puede estar vacío', status: 400 };
    data.text = text;
  }

  await db.taskItem.update({ where: { id: itemId }, data });
  const refreshed = await db.task.findUniqueOrThrow({ where: { id: taskId }, include: taskInclude });
  return { task: serializeTask(refreshed) };
}

export async function listTaskPeople(): Promise<TaskPersonDTO[]> {
  const users = await db.user.findMany({
    where: { active: true, role: { in: ['ADMIN', 'TIENDA'] } },
    select: { id: true, name: true, role: true },
    orderBy: { name: 'asc' },
  });
  return users.map((u) => ({ id: u.id, name: u.name, role: u.role as 'ADMIN' | 'TIENDA' }));
}

export async function getTaskSummary(
  user: TaskActor,
  scope: 'mine' | 'all' = 'mine'
): Promise<TaskSummaryDTO> {
  const where: Prisma.TaskWhereInput =
    user.role === 'ADMIN' && scope === 'all'
      ? {}
      : { OR: [{ assigneeId: user.id }, { createdById: user.id }] };

  const rows = await db.task.findMany({
    where,
    select: { status: true, dueDate: true },
  });
  const today = todayIsoDate();

  let overdue = 0;
  let todayCount = 0;
  let tomorrow = 0;
  let week = 0;
  let unscheduled = 0;
  let open = 0;
  let done = 0;

  for (const r of rows) {
    if (isTaskOpen(r.status)) open++;
    if (matchesTaskView(r, 'vencidas', today)) overdue++;
    if (matchesTaskView(r, 'hoy', today)) todayCount++;
    if (matchesTaskView(r, 'manana', today)) tomorrow++;
    if (matchesTaskView(r, 'semana', today)) week++;
    if (matchesTaskView(r, 'sin_fecha', today)) unscheduled++;
    if (matchesTaskView(r, 'hechas', today)) done++;
  }

  return { overdue, today: todayCount, tomorrow, week, unscheduled, open, done };
}
