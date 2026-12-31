import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { recordAudit } from '@/lib/server/audit';
import { isValidDueDate, isValidDueTime } from '@/lib/tasks';
import {
  MEASUREMENT_STATUSES,
  parsePhotosJson,
  type MeasurementDTO,
  type MeasurementStatus,
  type MediaPhoto,
} from '@/lib/installation-board';

export interface MeasurementActor {
  id: string;
  name: string;
  role: string;
}

const measurementInclude = {
  items: { orderBy: [{ order: 'asc' as const }, { id: 'asc' as const }] },
  client: { select: { name: true } },
};

type MeasurementRow = Prisma.MeasurementGetPayload<{ include: typeof measurementInclude }>;

export function serializeMeasurement(row: MeasurementRow): MeasurementDTO {
  return {
    id: row.id,
    clientId: row.clientId,
    clientName: row.client.name,
    title: row.title,
    address: row.address,
    scheduledDate: row.scheduledDate,
    scheduledTime: row.scheduledTime,
    assigneeName: row.assigneeName,
    status: row.status as MeasurementStatus,
    notes: row.notes,
    photos: parsePhotosJson(row.photosJson),
    items: row.items.map((it) => ({
      id: it.id,
      measurementId: it.measurementId,
      zone: it.zone,
      widthMm: it.widthMm,
      heightMm: it.heightMm,
      depthMm: it.depthMm,
      notes: it.notes,
      photoUrl: it.photoUrl,
      order: it.order,
    })),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const cleanStr = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const cleanNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function sanitizePhotos(raw: unknown): MediaPhoto[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object' && typeof (p as { url?: unknown }).url === 'string'))
    .map((p): MediaPhoto => ({
      url: String(p.url).trim(),
      caption: cleanStr(p.caption, 200),
      stage: p.stage === 'ANTES' || p.stage === 'DESPUES' || p.stage === 'OBRA' ? p.stage : 'OBRA',
    }))
    .filter((p) => p.url.startsWith('/api/uploads/'));
}

function sanitizeItems(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
    .map((it, idx) => ({
      zone: cleanStr(it.zone, 120) ?? '',
      widthMm: cleanNum(it.widthMm),
      heightMm: cleanNum(it.heightMm),
      depthMm: cleanNum(it.depthMm),
      notes: cleanStr(it.notes, 400),
      photoUrl: typeof it.photoUrl === 'string' && it.photoUrl.startsWith('/api/uploads/') ? it.photoUrl : null,
      order: idx,
    }))
    .filter((it) => it.zone.length > 0);
}

export async function listMeasurements(clientId?: string | null): Promise<MeasurementDTO[]> {
  const rows = await db.measurement.findMany({
    where: clientId ? { clientId } : undefined,
    include: measurementInclude,
    orderBy: [{ scheduledDate: 'asc' }, { createdAt: 'desc' }],
  });
  return rows.map(serializeMeasurement);
}

export async function getMeasurementById(id: string): Promise<MeasurementDTO | null> {
  const row = await db.measurement.findUnique({ where: { id }, include: measurementInclude });
  return row ? serializeMeasurement(row) : null;
}

export async function createMeasurement(
  body: Record<string, unknown>,
  actor: MeasurementActor
): Promise<{ measurement: MeasurementDTO } | { error: string; status: number }> {
  const clientId = cleanStr(body.clientId, 80);
  if (!clientId) return { error: 'clientId es obligatorio', status: 400 };
  const client = await db.client.findUnique({ where: { id: clientId }, select: { id: true, name: true } });
  if (!client) return { error: 'Cliente no encontrado', status: 404 };

  const title = cleanStr(body.title, 200) ?? `Levantamiento · ${client.name}`;
  const scheduledDate = cleanStr(body.scheduledDate, 20);
  if (scheduledDate && !isValidDueDate(scheduledDate)) {
    return { error: 'Fecha inválida (usa YYYY-MM-DD)', status: 400 };
  }
  const scheduledTime = cleanStr(body.scheduledTime, 10);
  if (scheduledTime && !isValidDueTime(scheduledTime)) {
    return { error: 'Hora inválida (usa HH:MM)', status: 400 };
  }
  const rawStatus = cleanStr(body.status, 30) ?? 'PROGRAMADA';
  if (!(MEASUREMENT_STATUSES as readonly string[]).includes(rawStatus)) {
    return { error: 'Estado de levantamiento inválido', status: 400 };
  }

  const photos = sanitizePhotos(body.photos);
  const items = sanitizeItems(body.items);

  const created = await db.measurement.create({
    data: {
      clientId,
      title,
      address: cleanStr(body.address, 300),
      scheduledDate,
      scheduledTime,
      assigneeName: cleanStr(body.assigneeName, 120) ?? actor.name,
      status: rawStatus,
      notes: cleanStr(body.notes, 2000),
      photosJson: JSON.stringify(photos),
      completedAt: rawStatus === 'REALIZADA' ? new Date() : null,
      createdById: actor.id,
      createdByName: actor.name,
      items: items.length > 0 ? { create: items } : undefined,
    },
    include: measurementInclude,
  });

  await recordAudit({
    user: actor,
    action: 'MEASUREMENT_CREATED',
    entity: 'Measurement',
    entityId: created.id,
    summary: `Levantamiento "${created.title}" creado para ${client.name}`,
  });

  return { measurement: serializeMeasurement(created) };
}

export async function updateMeasurement(
  id: string,
  body: Record<string, unknown>,
  actor: MeasurementActor
): Promise<{ measurement: MeasurementDTO } | { error: string; status: number }> {
  const existing = await db.measurement.findUnique({ where: { id } });
  if (!existing) return { error: 'Levantamiento no encontrado', status: 404 };

  const data: Prisma.MeasurementUncheckedUpdateInput = {};
  if (body.title !== undefined) {
    const title = cleanStr(body.title, 200);
    if (!title) return { error: 'El título no puede estar vacío', status: 400 };
    data.title = title;
  }
  if (body.address !== undefined) data.address = cleanStr(body.address, 300);
  if (body.assigneeName !== undefined) data.assigneeName = cleanStr(body.assigneeName, 120);
  if (body.notes !== undefined) data.notes = cleanStr(body.notes, 2000);
  if (body.scheduledDate !== undefined) {
    const sd = cleanStr(body.scheduledDate, 20);
    if (sd && !isValidDueDate(sd)) return { error: 'Fecha inválida (usa YYYY-MM-DD)', status: 400 };
    data.scheduledDate = sd;
  }
  if (body.scheduledTime !== undefined) {
    const st = cleanStr(body.scheduledTime, 10);
    if (st && !isValidDueTime(st)) return { error: 'Hora inválida (usa HH:MM)', status: 400 };
    data.scheduledTime = st;
  }
  if (body.status !== undefined) {
    const status = cleanStr(body.status, 30);
    if (!status || !(MEASUREMENT_STATUSES as readonly string[]).includes(status)) {
      return { error: 'Estado inválido', status: 400 };
    }
    data.status = status;
    if (status === 'REALIZADA' && existing.status !== 'REALIZADA') {
      data.completedAt = new Date();
    } else if (status !== 'REALIZADA' && existing.status === 'REALIZADA') {
      data.completedAt = null;
    }
  }
  if (body.photos !== undefined) {
    data.photosJson = JSON.stringify(sanitizePhotos(body.photos));
  }
  if (body.items !== undefined) {
    data.items = { deleteMany: {}, create: sanitizeItems(body.items) };
  }

  const updated = await db.measurement.update({
    where: { id },
    data,
    include: measurementInclude,
  });

  await recordAudit({
    user: actor,
    action: 'MEASUREMENT_UPDATED',
    entity: 'Measurement',
    entityId: updated.id,
    summary: `Levantamiento "${updated.title}" actualizado (${updated.status})`,
  });

  return { measurement: serializeMeasurement(updated) };
}

export async function deleteMeasurement(
  id: string,
  actor: MeasurementActor
): Promise<{ ok: true } | { error: string; status: number }> {
  const existing = await db.measurement.findUnique({ where: { id } });
  if (!existing) return { error: 'Levantamiento no encontrado', status: 404 };
  await db.measurement.delete({ where: { id } });
  await recordAudit({
    user: actor,
    action: 'MEASUREMENT_DELETED',
    entity: 'Measurement',
    entityId: id,
    summary: `Levantamiento "${existing.title}" eliminado`,
  });
  return { ok: true };
}
