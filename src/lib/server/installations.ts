import type { Installation, Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { recordAudit } from '@/lib/server/audit';
import { parseBusinessDate } from '@/lib/business-time';
import { isValidDueDate, isValidDueTime, todayIsoDate } from '@/lib/tasks';
import {
  INSTALLATION_STATUSES,
  classifyInstallationBucket,
  groupInstallationsForBoard,
  parsePhotosJson,
  type InstallationBoardItemDTO,
  type InstallationDTO,
  type InstallationStatus,
  type MediaPhoto,
} from '@/lib/installation-board';

export interface InstallationActor {
  id: string;
  name: string;
  role: string;
}

export function serializeInstallation(row: Installation): InstallationDTO {
  return {
    id: row.id,
    quotationId: row.quotationId,
    scheduledDate: row.scheduledDate,
    scheduledTime: row.scheduledTime,
    crew: row.crew,
    status: row.status as InstallationStatus,
    materials: row.materials,
    notes: row.notes,
    photos: parsePhotosJson(row.photosJson),
    signatureUrl: row.signatureUrl,
    signedBy: row.signedBy,
    signedAt: row.signedAt ? row.signedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const cleanStr = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

function sanitizePhotos(raw: unknown): MediaPhoto[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object' && typeof (p as { url?: unknown }).url === 'string'))
    .map((p): MediaPhoto => ({
      url: String(p.url).trim(),
      caption: cleanStr(p.caption, 200),
      stage: p.stage === 'ANTES' || p.stage === 'DESPUES' ? p.stage : 'DESPUES',
    }))
    .filter((p) => p.url.startsWith('/api/uploads/'));
}

export async function listInstallationBoard(today = todayIsoDate()) {
  const orders = await db.quotation.findMany({
    where: {
      orderCode: { not: null },
      kind: 'MUEBLE',
      source: { not: 'DISTRIBUIDOR' },
      status: { not: 'CANCELADA' },
      OR: [{ includesInstallation: true }, { installation: { isNot: null } }],
    },
    select: {
      id: true,
      folio: true,
      orderCode: true,
      clientName: true,
      clientPhone: true,
      status: true,
      installation: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  const items: InstallationBoardItemDTO[] = orders.map((o) => {
    const inst = o.installation ? serializeInstallation(o.installation) : null;
    return {
      quotationId: o.id,
      folio: o.folio,
      orderCode: o.orderCode!,
      clientName: o.clientName,
      clientPhone: o.clientPhone,
      orderStatus: o.status,
      installation: inst,
      bucket: classifyInstallationBucket(inst, today),
    };
  });

  return {
    today,
    items,
    buckets: groupInstallationsForBoard(items),
  };
}

export async function upsertInstallation(
  body: Record<string, unknown>,
  actor: InstallationActor
): Promise<{ installation: InstallationDTO } | { error: string; status: number }> {
  const quotationId = cleanStr(body.quotationId, 80);
  if (!quotationId) return { error: 'quotationId es obligatorio', status: 400 };

  const quotation = await db.quotation.findUnique({
    where: { id: quotationId },
    select: { id: true, folio: true, orderCode: true, kind: true, source: true, status: true, installation: true },
  });
  if (!quotation) return { error: 'Pedido no encontrado', status: 404 };
  if (quotation.kind !== 'MUEBLE' || quotation.source === 'DISTRIBUIDOR') {
    return { error: 'La instalación de fábrica solo aplica a pedidos de cocinas/muebles directos', status: 400 };
  }

  return saveInstallationFields(quotation.id, quotation.orderCode ?? quotation.folio, quotation.installation, body, actor);
}

export async function updateInstallationById(
  id: string,
  body: Record<string, unknown>,
  actor: InstallationActor
): Promise<{ installation: InstallationDTO } | { error: string; status: number }> {
  const existing = await db.installation.findUnique({
    where: { id },
    include: { quotation: { select: { id: true, folio: true, orderCode: true } } },
  });
  if (!existing) return { error: 'Instalación no encontrada', status: 404 };

  return saveInstallationFields(
    existing.quotationId,
    existing.quotation.orderCode ?? existing.quotation.folio,
    existing,
    body,
    actor
  );
}

async function saveInstallationFields(
  quotationId: string,
  docCode: string,
  existing: Installation | null,
  body: Record<string, unknown>,
  actor: InstallationActor
): Promise<{ installation: InstallationDTO } | { error: string; status: number }> {
  const scheduledDate =
    body.scheduledDate !== undefined ? cleanStr(body.scheduledDate, 20) : (existing?.scheduledDate ?? null);
  if (scheduledDate && !isValidDueDate(scheduledDate)) {
    return { error: 'Fecha inválida (usa YYYY-MM-DD)', status: 400 };
  }
  const scheduledTime =
    body.scheduledTime !== undefined ? cleanStr(body.scheduledTime, 10) : (existing?.scheduledTime ?? null);
  if (scheduledTime && !isValidDueTime(scheduledTime)) {
    return { error: 'Hora inválida (usa HH:MM)', status: 400 };
  }

  let status: InstallationStatus = (existing?.status as InstallationStatus) ?? 'SIN_AGENDAR';
  if (body.status !== undefined) {
    const raw = cleanStr(body.status, 30);
    if (!raw || !(INSTALLATION_STATUSES as readonly string[]).includes(raw)) {
      return { error: 'Estado de instalación inválido', status: 400 };
    }
    status = raw as InstallationStatus;
  } else if (scheduledDate && status === 'SIN_AGENDAR') {
    status = 'AGENDADA';
  }

  const crew = body.crew !== undefined ? cleanStr(body.crew, 120) : (existing?.crew ?? null);
  const materials = body.materials !== undefined ? cleanStr(body.materials, 1000) : (existing?.materials ?? null);
  const notes = body.notes !== undefined ? cleanStr(body.notes, 2000) : (existing?.notes ?? null);
  const photos = body.photos !== undefined ? sanitizePhotos(body.photos) : parsePhotosJson(existing?.photosJson);

  let signatureUrl = existing?.signatureUrl ?? null;
  let signedBy = existing?.signedBy ?? null;
  let signedAt = existing?.signedAt ?? null;
  if (body.signatureUrl !== undefined) {
    const rawSig = cleanStr(body.signatureUrl, 300);
    signatureUrl = rawSig && rawSig.startsWith('/api/uploads/') ? rawSig : null;
    if (signatureUrl && !existing?.signedAt) {
      signedAt = new Date();
    } else if (!signatureUrl) {
      signedAt = null;
    }
  }
  if (body.signedBy !== undefined) {
    signedBy = cleanStr(body.signedBy, 120);
  }

  let completedAt = existing?.completedAt ?? null;
  if (status === 'COMPLETADA' && !completedAt) {
    completedAt = new Date();
  } else if (status !== 'COMPLETADA') {
    completedAt = null;
  }

  const instData: Prisma.InstallationUncheckedCreateInput = {
    quotationId,
    scheduledDate,
    scheduledTime,
    crew,
    status,
    materials,
    notes,
    photosJson: JSON.stringify(photos),
    signatureUrl,
    signedBy,
    signedAt,
    completedAt,
    createdById: existing?.createdById ?? actor.id,
    createdByName: existing?.createdByName ?? actor.name,
  };

  const [saved] = await db.$transaction([
    db.installation.upsert({
      where: { quotationId },
      create: instData,
      update: {
        scheduledDate: instData.scheduledDate,
        scheduledTime: instData.scheduledTime,
        crew: instData.crew,
        status: instData.status,
        materials: instData.materials,
        notes: instData.notes,
        photosJson: instData.photosJson,
        signatureUrl: instData.signatureUrl,
        signedBy: instData.signedBy,
        signedAt: instData.signedAt,
        completedAt: instData.completedAt,
      },
    }),
    db.quotation.update({
      where: { id: quotationId },
      data: {
        includesInstallation: true,
        installationScheduledAt: scheduledDate ? parseBusinessDate(scheduledDate) : null,
        installationCompletedAt: completedAt,
        installerName: crew,
      },
    }),
  ]);

  await recordAudit({
    user: actor,
    action: existing ? 'INSTALLATION_UPDATED' : 'INSTALLATION_CREATED',
    entity: 'Installation',
    entityId: saved.id,
    summary: `Instalación de ${docCode}: ${status}${scheduledDate ? ` (${scheduledDate})` : ''}`,
  });

  return { installation: serializeInstallation(saved) };
}
