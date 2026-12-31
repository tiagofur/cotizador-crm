/* Helpers de servidor para el CRM (clientes y seguimiento) */
import { db } from '@/lib/db';
import type { Client, Interaction } from '@prisma/client';
import type { ClientDTO, ClientStage, InteractionType } from '@/lib/types';
import { ACTIVE_STAGES } from '@/lib/types';

const CLIENT_STAGES_SET = new Set<string>(ACTIVE_STAGES.concat(['GANADO', 'PERDIDO']));
const CLIENT_KINDS_SET = new Set<string>(['CARPINTERO', 'DISTRIBUIDOR', 'FABRICA', 'PROSPECTO', 'OTRO']);
const INTERACTION_TYPES_SET = new Set<string>(['LLAMADA', 'WHATSAPP', 'EMAIL', 'VISITA', 'COTIZACION', 'NOTA']);

export const clientInclude = {
  owner: { select: { id: true, name: true } },
  interactions: { orderBy: { occurredAt: 'desc' as const }, take: 1 },
  _count: { select: { quotations: true, interactions: true } },
};

type ClientWithRels = Client & {
  owner?: { id: string; name: string } | null;
  interactions: Interaction[];
  _count: { quotations: number; interactions: number };
};

export function serializeClient(c: ClientWithRels): ClientDTO {
  const last = c.interactions[0] ?? null;
  return {
    id: c.id,
    name: c.name,
    kind: c.kind as ClientDTO['kind'],
    stage: c.stage as ClientStage,
    company: c.company,
    phone: c.phone,
    email: c.email,
    address: c.address,
    city: c.city,
    notes: c.notes,
    discountPercent: c.discountPercent,
    lastContactAt: c.lastContactAt ? c.lastContactAt.toISOString() : null,
    nextFollowUpAt: c.nextFollowUpAt ? c.nextFollowUpAt.toISOString() : null,
    ownerId: c.ownerId ?? null,
    ownerName: c.owner?.name ?? null,
    quotationsCount: c._count.quotations,
    interactionsCount: c._count.interactions,
    lastInteraction: last
      ? {
          type: last.type as InteractionType,
          subject: last.subject,
          occurredAt: last.occurredAt.toISOString(),
        }
      : null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/** Valida y normaliza el estado; devuelve null si es inválido */
export function parseStage(v: unknown): ClientStage | null {
  return typeof v === 'string' && CLIENT_STAGES_SET.has(v) ? (v as ClientStage) : null;
}

export function parseKind(v: unknown): ClientDTO['kind'] | null {
  return typeof v === 'string' && CLIENT_KINDS_SET.has(v) ? (v as ClientDTO['kind']) : null;
}

export function parseInteractionType(v: unknown): InteractionType | null {
  return typeof v === 'string' && INTERACTION_TYPES_SET.has(v) ? (v as InteractionType) : null;
}

/** Recalcula el último contacto del cliente según su historial real (null si ya no tiene
 *  interacciones). Se usa al editar o borrar interacciones y al borrar el documento que las originó. */
export async function syncLastContact(clientId: string): Promise<void> {
  const last = await db.interaction.findFirst({
    where: { clientId, countsAsContact: true },
    orderBy: { occurredAt: 'desc' },
    select: { occurredAt: true },
  });
  await db.client.update({
    where: { id: clientId },
    data: { lastContactAt: last ? last.occurredAt : null },
  });
}

/** Cliente serializado para devolverlo tras una mutación (las pantallas lo usan para refrescar); null si ya no existe */
export async function serializeClientById(clientId: string): Promise<ClientDTO | null> {
  const client = await db.client.findUnique({ where: { id: clientId }, include: clientInclude });
  return client ? serializeClient(client) : null;
}

/** Deja constancia en el historial del cliente de una venta cerrada en la tienda: el pedido en
 *  su historial y la etapa en Ganado (una venta gana venga de la etapa que venga). */
export async function logSaleToCrm(clientId: string, entry: { subject: string; content: string }): Promise<void> {
  await db.$transaction([
    db.interaction.create({
      data: { clientId, type: 'COTIZACION', subject: entry.subject, content: entry.content },
    }),
    db.client.update({ where: { id: clientId }, data: { lastContactAt: new Date(), stage: 'GANADO' } }),
  ]);
}

/** Parsea fecha o null. Acepta '' y undefined como null. Devuelve undefined = no tocar (PATCH).
 *  Una fecha sin hora se guarda a mediodía UTC para que sea ese día del calendario en cualquier
 *  zona horaria (las pantallas mandan instantes; esto cubre llamadas directas a la API). */
export function parseDateInput(v: unknown, mode: 'create' | 'patch'): Date | null | undefined {
  if (v === undefined) return mode === 'create' ? null : undefined;
  if (v === null || v === '') return null;
  const s = String(v).trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00Z`) : new Date(s);
  return isNaN(d.getTime()) ? (mode === 'create' ? null : undefined) : d;
}
