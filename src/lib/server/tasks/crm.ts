import { db } from '@/lib/db';
import { hasFollowUpConflict, type FollowUpAction } from '@/lib/crm-followups';
import { canAccessTask } from '@/lib/tasks';
import { clientInclude, parseDateInput, parseInteractionType, serializeClient } from '@/lib/server/crm';
import { isUniqueViolation } from '@/lib/server/payments';
import type { TaskActor } from '@/lib/server/tasks/core';

export async function sendTaskToCrm(
  taskId: string,
  body: Record<string, unknown>,
  user: TaskActor
) {
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task) return { error: 'Tarea no encontrada', status: 404 as const };
  if (!canAccessTask(task, user)) {
    return { error: 'No tienes permiso para registrar esta tarea en el CRM', status: 403 as const };
  }
  if (!task.clientId) {
    return { error: 'Esta tarea no está vinculada a un cliente del CRM', status: 400 as const };
  }

  const kind = body.kind === 'SEGUIMIENTO' ? 'SEGUIMIENTO' : 'RESULTADO';
  const interactionType = parseInteractionType(body.interactionType ?? 'NOTA');
  if (!interactionType) {
    return { error: 'Tipo de interacción inválido', status: 400 as const };
  }

  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) {
    return { error: 'Escribe el resumen de lo que ocurrió', status: 400 as const };
  }
  if (content.length > 2000) {
    return { error: 'El resumen admite hasta 2000 caracteres', status: 400 as const };
  }

  const followUpAction: FollowUpAction =
    body.followUpAction === 'SET' || body.followUpAction === 'CLEAR' ? body.followUpAction : 'KEEP';
  let nextFollowUpDate: Date | null = null;
  if (followUpAction === 'SET') {
    const raw = typeof body.nextFollowUpAt === 'string' ? body.nextFollowUpAt.trim() : '';
    nextFollowUpDate = raw ? (parseDateInput(raw, 'create') ?? null) : null;
    if (!nextFollowUpDate) {
      return { error: 'Elige una fecha válida para el próximo seguimiento', status: 400 as const };
    }
  }

  const countsAsContact = body.countsAsContact !== false;
  const subject =
    typeof body.subject === 'string' && body.subject.trim()
      ? body.subject.trim().slice(0, 160)
      : `Tarea: ${task.title.slice(0, 140)}`;

  // Idempotent replay check
  const existingEntry = await db.taskCrmEntry.findUnique({
    where: { taskId_kind: { taskId, kind } },
    include: { interaction: true },
  });
  if (existingEntry) {
    const client = await db.client.findUnique({ where: { id: task.clientId }, include: clientInclude });
    return {
      entry: existingEntry,
      interaction: existingEntry.interaction,
      client: client ? serializeClient(client) : null,
      replay: true,
    };
  }

  try {
    const result = await db.$transaction(async (tx) => {
      const client = await tx.client.findUnique({ where: { id: task.clientId! } });
      if (!client) {
        return { error: 'Cliente no encontrado', status: 404 as const };
      }

      if (
        followUpAction !== 'KEEP' &&
        hasFollowUpConflict(
          client.nextFollowUpAt,
          body.expectedNextFollowUpAt === undefined
            ? undefined
            : (body.expectedNextFollowUpAt as string | null)
        )
      ) {
        return {
          error: 'La fecha de seguimiento del cliente cambió mientras editabas',
          code: 'FOLLOWUP_CHANGED',
          currentNextFollowUpAt: client.nextFollowUpAt ? client.nextFollowUpAt.toISOString() : null,
          status: 409 as const,
        };
      }

      const now = new Date();
      const interaction = await tx.interaction.create({
        data: {
          clientId: client.id,
          type: interactionType,
          subject,
          content,
          occurredAt: now,
          userId: user.id,
          userName: user.name,
          countsAsContact,
        },
      });

      const entry = await tx.taskCrmEntry.create({
        data: {
          taskId,
          kind,
          interactionId: interaction.id,
          createdById: user.id,
          createdByName: user.name,
        },
      });

      const clientData: Record<string, unknown> = {};
      if (countsAsContact && (!client.lastContactAt || now > client.lastContactAt)) {
        clientData.lastContactAt = now;
      }
      if (followUpAction === 'SET') {
        clientData.nextFollowUpAt = nextFollowUpDate;
      } else if (followUpAction === 'CLEAR') {
        clientData.nextFollowUpAt = null;
      }

      const updatedClient =
        Object.keys(clientData).length > 0
          ? await tx.client.update({ where: { id: client.id }, data: clientData, include: clientInclude })
          : await tx.client.findUniqueOrThrow({ where: { id: client.id }, include: clientInclude });

      return {
        entry,
        interaction,
        client: serializeClient(updatedClient),
        replay: false,
      };
    });

    return result;
  } catch (e) {
    if (isUniqueViolation(e)) {
      const prior = await db.taskCrmEntry.findUnique({
        where: { taskId_kind: { taskId, kind } },
        include: { interaction: true },
      });
      if (prior) {
        const client = await db.client.findUnique({ where: { id: task.clientId }, include: clientInclude });
        return {
          entry: prior,
          interaction: prior.interaction,
          client: client ? serializeClient(client) : null,
          replay: true,
        };
      }
    }
    throw e;
  }
}
