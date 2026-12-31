import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { round2 } from '@/lib/num';
import { recordAudit } from '@/lib/server/audit';
import { nextSequentialFolio } from '@/lib/server/folios';
import { isValidDueDate, todayIsoDate } from '@/lib/tasks';
import {
  PURCHASE_ITEM_KINDS,
  PURCHASE_STATUSES,
  computePurchaseVariance,
  type PurchaseDTO,
  type PurchaseItemKind,
  type PurchaseStatus,
  type SupplierDTO,
} from '@/lib/purchases';

export interface PurchaseActor {
  id: string;
  name: string;
  role: string;
}

const purchaseInclude = {
  supplier: { select: { name: true } },
  quotation: { select: { folio: true, orderCode: true } },
  items: { orderBy: [{ order: 'asc' as const }, { id: 'asc' as const }] },
};

type PurchaseRow = Prisma.PurchaseGetPayload<{ include: typeof purchaseInclude }>;
type SupplierRow = Prisma.SupplierGetPayload<{ include: { _count: { select: { purchases: true } } } }>;

const cleanStr = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const cleanNonNeg = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export function serializeSupplier(row: SupplierRow): SupplierDTO {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contactName,
    phone: row.phone,
    email: row.email,
    notes: row.notes,
    active: row.active,
    purchasesCount: row._count.purchases,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializePurchase(row: PurchaseRow): PurchaseDTO {
  const { variance, variancePercent } = computePurchaseVariance(
    row.estimatedTotal,
    row.actualTotal
  );
  return {
    id: row.id,
    folio: row.folio,
    supplierId: row.supplierId,
    supplierName: row.supplier.name,
    quotationId: row.quotationId,
    quotationFolio: row.quotation?.folio ?? null,
    quotationOrderCode: row.quotation?.orderCode ?? null,
    status: row.status as PurchaseStatus,
    orderedDate: row.orderedDate,
    expectedDate: row.expectedDate,
    receivedDate: row.receivedDate,
    estimatedTotal: row.estimatedTotal,
    actualTotal: row.actualTotal,
    variance,
    variancePercent,
    invoiceNumber: row.invoiceNumber,
    notes: row.notes,
    createdByName: row.createdByName,
    items: row.items.map((it) => ({
      id: it.id,
      purchaseId: it.purchaseId,
      kind: it.kind as PurchaseItemKind,
      materialId: it.materialId,
      hardwareId: it.hardwareId,
      description: it.description,
      unit: it.unit,
      estimatedQty: it.estimatedQty,
      estimatedUnitCost: it.estimatedUnitCost,
      receivedQty: it.receivedQty,
      actualUnitCost: it.actualUnitCost,
      notes: it.notes,
      order: it.order,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listSuppliers(includeInactive = true): Promise<SupplierDTO[]> {
  const rows = await db.supplier.findMany({
    where: includeInactive ? undefined : { active: true },
    include: { _count: { select: { purchases: true } } },
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
  });
  return rows.map(serializeSupplier);
}

export async function createSupplier(
  body: Record<string, unknown>,
  actor: PurchaseActor
): Promise<{ supplier: SupplierDTO } | { error: string; status: number }> {
  const name = cleanStr(body.name, 140);
  if (!name) return { error: 'El nombre del proveedor es obligatorio', status: 400 };

  try {
    const created = await db.supplier.create({
      data: {
        name,
        contactName: cleanStr(body.contactName, 120),
        phone: cleanStr(body.phone, 40),
        email: cleanStr(body.email, 140),
        notes: cleanStr(body.notes, 1000),
        active: typeof body.active === 'boolean' ? body.active : true,
      },
      include: { _count: { select: { purchases: true } } },
    });

    await recordAudit({
      user: actor,
      action: 'SUPPLIER_CREATED',
      entity: 'Supplier',
      entityId: created.id,
      summary: `Proveedor "${created.name}" creado`,
    });

    return { supplier: serializeSupplier(created) };
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { error: 'Ya existe un proveedor con ese nombre', status: 409 };
    }
    throw e;
  }
}

export async function updateSupplier(
  id: string,
  body: Record<string, unknown>,
  actor: PurchaseActor
): Promise<{ supplier: SupplierDTO } | { error: string; status: number }> {
  const existing = await db.supplier.findUnique({ where: { id } });
  if (!existing) return { error: 'Proveedor no encontrado', status: 404 };

  const data: Prisma.SupplierUpdateInput = {};
  if (body.name !== undefined) {
    const name = cleanStr(body.name, 140);
    if (!name) return { error: 'El nombre del proveedor no puede estar vacío', status: 400 };
    data.name = name;
  }
  if (body.contactName !== undefined) data.contactName = cleanStr(body.contactName, 120);
  if (body.phone !== undefined) data.phone = cleanStr(body.phone, 40);
  if (body.email !== undefined) data.email = cleanStr(body.email, 140);
  if (body.notes !== undefined) data.notes = cleanStr(body.notes, 1000);
  if (typeof body.active === 'boolean') data.active = body.active;

  try {
    const updated = await db.supplier.update({
      where: { id },
      data,
      include: { _count: { select: { purchases: true } } },
    });

    await recordAudit({
      user: actor,
      action: 'SUPPLIER_UPDATED',
      entity: 'Supplier',
      entityId: updated.id,
      summary: `Proveedor "${updated.name}" actualizado (${updated.active ? 'activo' : 'inactivo'})`,
    });

    return { supplier: serializeSupplier(updated) };
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { error: 'Ya existe otro proveedor con ese nombre', status: 409 };
    }
    throw e;
  }
}

function parsePurchaseItems(raw: unknown):
  | {
      items: {
        kind: PurchaseItemKind;
        materialId: string | null;
        hardwareId: string | null;
        description: string;
        unit: string;
        estimatedQty: number;
        estimatedUnitCost: number;
        notes: string | null;
        order: number;
      }[];
    }
  | { error: string; status: number } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: 'Agrega al menos una partida a la orden de compra', status: 400 };
  }

  const items: {
    kind: PurchaseItemKind;
    materialId: string | null;
    hardwareId: string | null;
    description: string;
    unit: string;
    estimatedQty: number;
    estimatedUnitCost: number;
    notes: string | null;
    order: number;
  }[] = [];

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') {
      return { error: `Partida ${i + 1} inválida`, status: 400 };
    }
    const o = entry as Record<string, unknown>;
    const rawKind = cleanStr(o.kind, 30) ?? 'TABLERO';
    if (!(PURCHASE_ITEM_KINDS as readonly string[]).includes(rawKind)) {
      return { error: `Tipo de partida inválido en fila ${i + 1}`, status: 400 };
    }
    const description = cleanStr(o.description, 200);
    if (!description) {
      return { error: `Falta descripción en la partida ${i + 1}`, status: 400 };
    }
    const estimatedQty = cleanNonNeg(o.estimatedQty);
    if (estimatedQty === null || estimatedQty <= 0) {
      return { error: `Cantidad estimada inválida en la partida ${i + 1}`, status: 400 };
    }
    const estimatedUnitCost = cleanNonNeg(o.estimatedUnitCost);
    if (estimatedUnitCost === null) {
      return { error: `Costo unitario estimado inválido en la partida ${i + 1}`, status: 400 };
    }

    items.push({
      kind: rawKind as PurchaseItemKind,
      materialId: cleanStr(o.materialId, 80),
      hardwareId: cleanStr(o.hardwareId, 80),
      description,
      unit: cleanStr(o.unit, 40) ?? 'Pieza',
      estimatedQty,
      estimatedUnitCost,
      notes: cleanStr(o.notes, 400),
      order: i,
    });
  }

  return { items };
}

export async function listPurchases(filters?: {
  status?: string | null;
  supplierId?: string | null;
  quotationId?: string | null;
}): Promise<PurchaseDTO[]> {
  const where: Prisma.PurchaseWhereInput = {};
  if (filters?.status && (PURCHASE_STATUSES as readonly string[]).includes(filters.status)) {
    where.status = filters.status;
  }
  if (filters?.supplierId) where.supplierId = filters.supplierId;
  if (filters?.quotationId) where.quotationId = filters.quotationId;

  const rows = await db.purchase.findMany({
    where,
    include: purchaseInclude,
    orderBy: [{ orderedDate: 'desc' }, { createdAt: 'desc' }],
  });
  return rows.map(serializePurchase);
}

export async function getPurchaseById(id: string): Promise<PurchaseDTO | null> {
  const row = await db.purchase.findUnique({ where: { id }, include: purchaseInclude });
  return row ? serializePurchase(row) : null;
}

export async function createPurchase(
  body: Record<string, unknown>,
  actor: PurchaseActor
): Promise<{ purchase: PurchaseDTO } | { error: string; status: number }> {
  const supplierId = cleanStr(body.supplierId, 80);
  if (!supplierId) return { error: 'Selecciona un proveedor', status: 400 };
  const supplier = await db.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true } });
  if (!supplier) return { error: 'Proveedor no encontrado', status: 404 };

  const quotationId = cleanStr(body.quotationId, 80);
  if (quotationId) {
    const q = await db.quotation.findUnique({ where: { id: quotationId }, select: { id: true } });
    if (!q) return { error: 'Pedido vinculado no encontrado', status: 404 };
  }

  const orderedDate = cleanStr(body.orderedDate, 20) ?? todayIsoDate();
  if (!isValidDueDate(orderedDate)) {
    return { error: 'Fecha de orden inválida (usa YYYY-MM-DD)', status: 400 };
  }
  const expectedDate = cleanStr(body.expectedDate, 20);
  if (expectedDate && !isValidDueDate(expectedDate)) {
    return { error: 'Fecha estimada inválida (usa YYYY-MM-DD)', status: 400 };
  }

  const parsedItems = parsePurchaseItems(body.items);
  if ('error' in parsedItems) return parsedItems;

  const estimatedTotal = round2(
    parsedItems.items.reduce((sum, it) => sum + it.estimatedQty * it.estimatedUnitCost, 0)
  );

  const created = await db.$transaction(async (tx) => {
    const folio = await nextSequentialFolio(
      'CMP',
      {
        usedInYear: async (startsWith) => {
          const rows = await tx.purchase.findMany({
            where: { folio: { startsWith } },
            select: { folio: true },
          });
          return rows.map((r) => r.folio);
        },
        taken: async (candidate) =>
          Boolean(await tx.purchase.findUnique({ where: { folio: candidate }, select: { id: true } })),
      },
      new Date(),
      tx
    );

    return tx.purchase.create({
      data: {
        folio,
        supplierId,
        quotationId,
        status: 'ORDENADA',
        orderedDate,
        expectedDate,
        estimatedTotal,
        invoiceNumber: cleanStr(body.invoiceNumber, 80),
        notes: cleanStr(body.notes, 1500),
        createdById: actor.id,
        createdByName: actor.name,
        items: { create: parsedItems.items },
      },
      include: purchaseInclude,
    });
  });

  await recordAudit({
    user: actor,
    action: 'PURCHASE_CREATED',
    entity: 'Purchase',
    entityId: created.id,
    summary: `Orden de compra ${created.folio} emitida a ${supplier.name} (est. ${estimatedTotal})`,
  });

  return { purchase: serializePurchase(created) };
}

export async function updatePurchase(
  id: string,
  body: Record<string, unknown>,
  actor: PurchaseActor
): Promise<{ purchase: PurchaseDTO } | { error: string; status: number }> {
  const existing = await db.purchase.findUnique({ where: { id }, include: purchaseInclude });
  if (!existing) return { error: 'Orden de compra no encontrada', status: 404 };
  if (existing.status === 'CANCELADA') {
    return { error: 'Una orden de compra cancelada no se puede modificar', status: 409 };
  }

  const nextStatus = cleanStr(body.status, 30) ?? existing.status;
  if (!(PURCHASE_STATUSES as readonly string[]).includes(nextStatus)) {
    return { error: 'Estado de compra inválido', status: 400 };
  }

  if (existing.status === 'RECIBIDA' && nextStatus !== 'RECIBIDA') {
    return { error: 'Una compra ya recibida no puede regresar a otro estado', status: 409 };
  }

  if (nextStatus === 'CANCELADA') {
    const cancelled = await db.purchase.update({
      where: { id },
      data: {
        status: 'CANCELADA',
        notes: body.notes !== undefined ? cleanStr(body.notes, 1500) : existing.notes,
      },
      include: purchaseInclude,
    });

    await recordAudit({
      user: actor,
      action: 'PURCHASE_CANCELLED',
      entity: 'Purchase',
      entityId: cancelled.id,
      summary: `Orden de compra ${cancelled.folio} cancelada`,
    });

    return { purchase: serializePurchase(cancelled) };
  }

  if (nextStatus === 'RECIBIDA') {
    const receivedDate =
      body.receivedDate !== undefined
        ? (cleanStr(body.receivedDate, 20) ?? todayIsoDate())
        : (existing.receivedDate ?? todayIsoDate());
    if (!isValidDueDate(receivedDate)) {
      return { error: 'Fecha de recepción inválida (usa YYYY-MM-DD)', status: 400 };
    }

    const receiptInput = Array.isArray(body.items) ? body.items : [];
    const byId = new Map<string, Record<string, unknown>>();
    for (const r of receiptInput) {
      if (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string') {
        byId.set(String((r as { id: string }).id), r as Record<string, unknown>);
      }
    }

    const itemUpdates: { id: string; receivedQty: number; actualUnitCost: number; notes: string | null }[] = [];
    let actualTotal = 0;

    for (const item of existing.items) {
      const patch = byId.get(item.id);
      const receivedQty =
        patch && patch.receivedQty !== undefined
          ? cleanNonNeg(patch.receivedQty)
          : (item.receivedQty ?? item.estimatedQty);
      if (receivedQty === null) {
        return { error: `Cantidad recibida inválida para "${item.description}"`, status: 400 };
      }
      const actualUnitCost =
        patch && patch.actualUnitCost !== undefined
          ? cleanNonNeg(patch.actualUnitCost)
          : (item.actualUnitCost ?? item.estimatedUnitCost);
      if (actualUnitCost === null) {
        return { error: `Costo real inválido para "${item.description}"`, status: 400 };
      }
      const notes =
        patch && patch.notes !== undefined ? cleanStr(patch.notes, 400) : item.notes;

      actualTotal += receivedQty * actualUnitCost;
      itemUpdates.push({ id: item.id, receivedQty, actualUnitCost, notes });
    }
    actualTotal = round2(actualTotal);

    const updated = await db.$transaction(async (tx) => {
      for (const u of itemUpdates) {
        await tx.purchaseItem.update({
          where: { id: u.id },
          data: {
            receivedQty: u.receivedQty,
            actualUnitCost: u.actualUnitCost,
            notes: u.notes,
          },
        });
      }
      return tx.purchase.update({
        where: { id },
        data: {
          status: 'RECIBIDA',
          receivedDate,
          actualTotal,
          invoiceNumber:
            body.invoiceNumber !== undefined
              ? cleanStr(body.invoiceNumber, 80)
              : existing.invoiceNumber,
          notes: body.notes !== undefined ? cleanStr(body.notes, 1500) : existing.notes,
        },
        include: purchaseInclude,
      });
    });

    await recordAudit({
      user: actor,
      action: 'PURCHASE_RECEIVED',
      entity: 'Purchase',
      entityId: updated.id,
      summary: `Compra ${updated.folio} recibida (est. ${existing.estimatedTotal} vs real ${actualTotal})`,
    });

    return { purchase: serializePurchase(updated) };
  }

  // Edit while ORDENADA
  const expectedDate =
    body.expectedDate !== undefined ? cleanStr(body.expectedDate, 20) : existing.expectedDate;
  if (expectedDate && !isValidDueDate(expectedDate)) {
    return { error: 'Fecha estimada inválida (usa YYYY-MM-DD)', status: 400 };
  }

  let estimatedTotal = existing.estimatedTotal;
  let replacementItems:
    | {
        kind: PurchaseItemKind;
        materialId: string | null;
        hardwareId: string | null;
        description: string;
        unit: string;
        estimatedQty: number;
        estimatedUnitCost: number;
        notes: string | null;
        order: number;
      }[]
    | null = null;

  if (body.items !== undefined) {
    const parsedItems = parsePurchaseItems(body.items);
    if ('error' in parsedItems) return parsedItems;
    replacementItems = parsedItems.items;
    estimatedTotal = round2(
      replacementItems.reduce((sum, it) => sum + it.estimatedQty * it.estimatedUnitCost, 0)
    );
  }

  const updated = await db.purchase.update({
    where: { id },
    data: {
      expectedDate,
      invoiceNumber:
        body.invoiceNumber !== undefined
          ? cleanStr(body.invoiceNumber, 80)
          : existing.invoiceNumber,
      notes: body.notes !== undefined ? cleanStr(body.notes, 1500) : existing.notes,
      estimatedTotal,
      ...(replacementItems ? { items: { deleteMany: {}, create: replacementItems } } : {}),
    },
    include: purchaseInclude,
  });

  await recordAudit({
    user: actor,
    action: 'PURCHASE_UPDATED',
    entity: 'Purchase',
    entityId: updated.id,
    summary: `Orden de compra ${updated.folio} actualizada (est. ${estimatedTotal})`,
  });

  return { purchase: serializePurchase(updated) };
}
