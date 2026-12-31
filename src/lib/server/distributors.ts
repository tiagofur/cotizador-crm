/* ============================================================
 * Portal de distribuidores — acceso a datos y reglas de servidor
 * Un distribuidor es un cliente de la fábrica (Client kind DISTRIBUIDOR) con usuario
 * DISTRIBUIDOR. Sus clientes finales viven en EndCustomer (nunca en el CRM de la
 * fábrica) y sus proyectos son cotizaciones MUEBLE con source DISTRIBUIDOR y
 * clientId = el distribuidor. Los precios se calculan con el mismo motor que la app
 * interna: al portal solo viajan precios, nunca costos.
 * ============================================================ */
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { sanitizeNums } from '@/lib/num';
import {
  MARKUP_MAX,
  MARKUP_MIN,
  customerLine,
  customerTotals,
  distributorFunnel,
  projectTrack,
  round2,
  type DistributorCatalogDTO,
  type DistributorFunnel,
  type DistributorProjectInput,
  type DistributorProjectInternalDTO,
  type DistributorProjectDTO,
  type EndCustomerDTO,
} from '@/lib/distributors';
import type { ClientDTO, SessionUserDTO } from '@/lib/types';
import { getAuthUser } from '@/lib/server/auth';
import {
  computeQuotation,
  createQuotationFromInput,
  getSettings,
  updateQuotationFromInput,
  type QuotationCreateInput,
} from '@/lib/server/queries';
import { serializeClient } from '@/lib/server/crm';

const sameMoney = (a: number, b: number) => Math.abs(a - b) < 0.01;

/* ---------- Alcance: siempre desde la sesión, nunca desde la petición ---------- */

export type DistributorGuard =
  | { ok: true; distributorId: string; user: SessionUserDTO }
  | { ok: false; response: NextResponse };

/** Guarda de las rutas del portal. Solo entra un usuario DISTRIBUIDOR con ficha vinculada;
 *  con contraseña temporal pendiente, solo pasa la ruta que la cambia. */
export async function distributorGuard(
  req: NextRequest,
  options: { allowPasswordChange?: boolean } = {}
): Promise<DistributorGuard> {
  const user = await getAuthUser(req);
  if (!user) {
    return { ok: false, response: NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 }) };
  }
  if (user.role !== 'DISTRIBUIDOR' || !user.clientId) {
    return { ok: false, response: NextResponse.json({ error: 'No tienes permisos para esta acción' }, { status: 403 }) };
  }
  if (user.mustChangePassword && !options.allowPasswordChange) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Actualiza tu contraseña para continuar', code: 'CHANGE_PASSWORD' },
        { status: 403 }
      ),
    };
  }
  return { ok: true, distributorId: user.clientId, user };
}

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

/** Ficha del distribuidor; null si ya no existe o dejó de ser tipo DISTRIBUIDOR */
export async function getDistributor(id: string) {
  return db.client.findFirst({
    where: { id, kind: 'DISTRIBUIDOR' },
    select: {
      id: true,
      name: true,
      company: true,
      phone: true,
      email: true,
      address: true,
      discountPercent: true,
    },
  });
}

export type Distributor = NonNullable<Awaited<ReturnType<typeof getDistributor>>>;

/** Descuento efectivo del distribuidor como fracción: el propio de su ficha o el global */
export function distributorDiscount(d: Distributor, globalPercent: number): number {
  return (d.discountPercent ?? globalPercent * 100) / 100;
}

/* ---------- Clientes finales ---------- */

const endCustomerInclude = { _count: { select: { quotations: true } } };
type EndCustomerRow = Prisma.EndCustomerGetPayload<{ include: typeof endCustomerInclude }>;

export function serializeEndCustomer(c: EndCustomerRow): EndCustomerDTO {
  return {
    id: c.id,
    name: c.name,
    company: c.company,
    phone: c.phone,
    email: c.email,
    address: c.address,
    city: c.city,
    notes: c.notes,
    active: c.active,
    projectsCount: c._count.quotations,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export function findOwnedCustomer(distributorId: string, id: string) {
  return db.endCustomer.findFirst({ where: { id, distributorId }, include: endCustomerInclude });
}

/** Valida y normaliza el alta/edición de un cliente final. En edición, lo que no viene
 *  en el body no se toca (archivar manda solo `active`). */
export function parseEndCustomer(body: unknown, mode: 'create' | 'patch' = 'create') {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const optional = (v: unknown, max: number) => (v === undefined ? undefined : text(v, max));
  const name = b.name === undefined && mode === 'patch' ? undefined : typeof b.name === 'string' ? b.name.trim().slice(0, 120) : '';
  if (!name) {
    return { ok: false as const, error: mode === 'create' ? 'Escribe el nombre del cliente' : 'El nombre no puede quedar vacío' };
  }
  if (b.email && !/^\S+@\S+\.\S+$/.test(String(b.email).trim())) {
    return { ok: false as const, error: 'El correo del cliente no es válido' };
  }
  return {
    ok: true as const,
    data: {
      name,
      company: optional(b.company, 120),
      phone: optional(b.phone, 40),
      email: optional(b.email, 254)?.toLowerCase() ?? null,
      address: optional(b.address, 300),
      city: optional(b.city, 120),
      notes: optional(b.notes, 2000),
      active: b.active === undefined ? undefined : !!b.active,
    },
  };
}

/* ---------- Catálogo (sin costos) ---------- */

/** Acabados vigentes; sin perfiles capturados cae al Blanco histórico */
async function activeFinishes() {
  const rows = await db.finishProfile.findMany({
    where: { active: true },
    include: { bodyMaterial: true, frontMaterial: true },
    orderBy: { order: 'asc' },
  });
  if (rows.length) {
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      bodyMaterial: p.bodyMaterial?.name ?? null,
      frontMaterial: p.frontMaterial?.name ?? null,
    }));
  }
  return [{ id: 'BLANCO', name: 'Blanco', bodyMaterial: null, frontMaterial: null }];
}

/** Nombres de acabado por id (Blanco/Maderado históricos incluidos) */
export async function finishNames(): Promise<Map<string, string>> {
  const rows = await db.finishProfile.findMany({ select: { id: true, name: true } });
  const names = new Map(rows.map((r) => [r.id, r.name] as const));
  if (!names.has('BLANCO')) names.set('BLANCO', 'Blanco');
  if (!names.has('MADERADO')) names.set('MADERADO', 'Maderado');
  return names;
}

const finishLabel = (names: Map<string, string>, id: string) => names.get(id) ?? id;

/** Catálogo del portal: identidad de muebles y precios de lista, calculados con el motor interno */
export async function getDistributorCatalog(distributorId: string): Promise<DistributorCatalogDTO | null> {
  const distributor = await getDistributor(distributorId);
  if (!distributor) return null;
  const [settings, furniture, finishes, countertops, lines] = await Promise.all([
    getSettings(),
    // Solo muebles vigentes: los retirados desaparecen del portal y del editor en vivo
    db.furniture.findMany({ where: { active: true }, orderBy: { order: 'asc' } }),
    activeFinishes(),
    db.material.findMany({ where: { type: 'CUBIERTA', active: true }, orderBy: { name: 'asc' } }),
    db.furnitureLine.findMany({ where: { active: true }, orderBy: [{ order: 'asc' }, { name: 'asc' }] }),
  ]);

  // Una pasada del motor por acabado con todos los muebles: precio de lista por unidad.
  // Sin redondear: el editor en vivo debe calcular exactamente lo mismo que guarda el
  // servidor y los PDFs; el formato en pantalla ya redondea a centavos.
  const listPrice: Record<string, Record<string, number>> = {};
  for (const f of furniture) listPrice[f.id] = {};
  for (const finish of finishes) {
    const { totals } = await computeQuotation({
      clientId: distributor.id,
      clientName: distributor.name,
      finish: finish.id,
      applyDistributor: false,
      items: furniture.map((f) => ({ furnitureId: f.id, qty: 1 })),
    });
    for (const it of totals.perItem) listPrice[it.furniture.id][finish.id] = it.unitPrice;
  }

  return {
    companyName: settings.companyName,
    distributor: {
      id: distributor.id,
      name: distributor.name,
      company: distributor.company,
      phone: distributor.phone,
      email: distributor.email,
      address: distributor.address,
      discount: distributorDiscount(distributor, settings.distributorDiscount),
    },
    lines: lines.map((l) => ({ id: l.id, name: l.name })),
    furniture: furniture.map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      category: f.category,
      lineId: f.lineId,
      width: f.width,
      height: f.height,
      depth: f.depth,
      imageUrl: f.imageUrl,
      appliesCountertop: f.appliesCountertop,
      countertopWidthM: f.countertopWidthM,
      order: f.order,
      listPrice: listPrice[f.id] ?? {},
    })),
    finishes,
    countertops: countertops
      .filter((m) => (m.costPerMl || 0) > 0)
      // Precio por ml crudo, por la misma razón que listPrice: un solo criterio de redondeo
      .map((m) => ({ id: m.id, name: m.name, pricePerMl: (m.costPerMl || 0) * settings.countertopFactor })),
    countertopMultipleM: settings.countertopMultipleM,
    ivaRate: settings.ivaRate,
    deliveryDays: settings.deliveryDaysCocina,
  };
}

/** Llaves del catálogo para validar lo que manda el navegador. furnitureIds incluye los
 *  retirados: un proyecto guardado con un mueble ya retirado sigue siendo editable. */
async function catalogKeys() {
  const [furniture, finishes, countertops] = await Promise.all([
    db.furniture.findMany({ select: { id: true, active: true } }),
    activeFinishes(),
    db.material.findMany({ where: { type: 'CUBIERTA', active: true }, select: { id: true, costPerMl: true } }),
  ]);
  return {
    furnitureIds: new Set(furniture.map((f) => f.id)),
    // Solo vigentes: un proyecto nuevo ya no puede llevar muebles retirados
    activeFurnitureIds: new Set(furniture.filter((f) => f.active).map((f) => f.id)),
    finishIds: finishes.map((f) => f.id),
    countertopIds: new Set(countertops.filter((m) => (m.costPerMl || 0) > 0).map((m) => m.id)),
  };
}

/* ---------- Proyectos ---------- */

const projectInclude = {
  items: { orderBy: { id: 'asc' as const } },
  countertopMaterial: true,
  endCustomer: { include: endCustomerInclude },
};
type ProjectRow = Prisma.QuotationGetPayload<{ include: typeof projectInclude }>;

/** Include de proyecto para consultas de lista (el mismo que usan las reglas de este módulo) */
export const distributorProjectInclude = projectInclude;

/** Proyecto del distribuidor; null si no existe o es de otro distribuidor (se reporta como 404) */
export function findOwnedProject(distributorId: string, id: string) {
  return db.quotation.findFirst({
    where: { id, source: 'DISTRIBUIDOR', clientId: distributorId, kind: 'MUEBLE' },
    include: projectInclude,
  });
}

const INTERNAL_NUM_KEYS = [
  'furnitureCost', 'furnitureSale', 'countertopMl', 'countertopCost', 'countertopSale', 'ivaAmount', 'totalWithIva',
  'distributorFurniture', 'distributorCountertop', 'distributorIva', 'distributorTotal', 'customerSubtotal',
  'customerIva', 'customerTotal', 'customerMarkup', 'factorSnapshot', 'laborSnapshot',
];

/** Proyecto para la app interna (con costos) con sus dos carriles, su cliente final y el nombre del acabado */
export function toInternalProject(q: ProjectRow, names: Map<string, string>): DistributorProjectInternalDTO {
  const { stage, factory } = projectTrack(q);
  const { endCustomer, items, ...rest } = q;
  const base = sanitizeNums(rest as unknown as Record<string, unknown>, INTERNAL_NUM_KEYS, 2);
  return {
    ...(base as unknown as Omit<DistributorProjectInternalDTO, 'items' | 'endCustomer' | 'stage' | 'factory' | 'finishName'>),
    items: items.map(
      (it) => sanitizeNums(it as unknown as Record<string, unknown>, ['unitCost', 'unitPrice'], 2) as unknown as DistributorProjectInternalDTO['items'][number]
    ),
    endCustomer: endCustomer ? serializeEndCustomer(endCustomer) : null,
    stage,
    factory,
    finishName: finishLabel(names, q.finish),
  };
}

/** Proyecto tal como lo ve el distribuidor: precios de lista, distribuidor y cliente final; sin costos */
export function toDistributorProject(q: ProjectRow, names: Map<string, string>): DistributorProjectDTO {
  const { stage, factory } = projectTrack(q);
  const markup = q.customerMarkup;
  const listSubtotal = q.furnitureSale + q.countertopSale;
  const customer =
    q.customerSubtotal != null && q.customerIva != null
      ? { customerSubtotal: q.customerSubtotal, customerIva: q.customerIva }
      : customerTotals(q.items, q.countertopSale, listSubtotal, q.ivaAmount, markup);
  const customerSubtotal = customer.customerSubtotal;
  const customerIva = customer.customerIva;
  return {
    id: q.id,
    folio: q.folio,
    title: q.title,
    notes: q.notes,
    status: q.status as DistributorProjectDTO['status'],
    stage,
    factory,
    endCustomer: q.endCustomer ? serializeEndCustomer(q.endCustomer) : null,
    clientName: q.clientName,
    clientPhone: q.clientPhone,
    clientEmail: q.clientEmail,
    finish: q.finish,
    finishName: finishLabel(names, q.finish),
    countertop: q.countertopMaterial ? { id: q.countertopMaterial.id, name: q.countertopMaterial.name } : null,
    countertopMl: round2(q.countertopMl),
    customerMarkup: markup,
    listTotal: round2(q.totalWithIva),
    distributorTotal: round2(q.distributorTotal),
    customerSubtotal: round2(customerSubtotal),
    customerIva: round2(customerIva),
    customerTotal: round2(customerSubtotal + customerIva),
    items: q.items.map((it) => {
      const line = customerLine(it.unitPrice, it.qty, markup);
      return {
        furnitureId: it.furnitureId,
        code: it.code,
        name: it.name,
        width: it.width,
        height: it.height,
        depth: it.depth,
        qty: it.qty,
        listUnitPrice: round2(it.unitPrice),
        customerUnitPrice: line.unit,
        customerTotal: line.total,
      };
    }),
    orderCode: q.orderCode,
    estimatedDeliveryAt: q.estimatedDeliveryAt ? q.estimatedDeliveryAt.toISOString() : null,
    sentAt: q.sentAt ? q.sentAt.toISOString() : null,
    submittedAt: q.submittedAt ? q.submittedAt.toISOString() : null,
    rejectedAt: q.rejectedAt ? q.rejectedAt.toISOString() : null,
    rejectReason: q.rejectReason,
    cancelReason: q.cancelReason,
    installedAt: q.installedAt ? q.installedAt.toISOString() : null,
    createdAt: q.createdAt.toISOString(),
    updatedAt: q.updatedAt.toISOString(),
  };
}

export type ProjectParse = { ok: true; input: DistributorProjectInput } | { ok: false; error: string };

/** Valida el contenido de un proyecto contra el catálogo vigente. El cliente final se valida aparte.
 *  allowedFurnitureIds amplía los muebles aceptados (al editar se suman los que el proyecto ya trae). */
export function parseProjectInput(
  body: unknown,
  catalog: Awaited<ReturnType<typeof catalogKeys>>,
  allowedFurnitureIds?: Set<string>
): ProjectParse {
  const furnitureIds = allowedFurnitureIds ?? catalog.activeFurnitureIds;
  const fail = (error: string): ProjectParse => ({ ok: false, error });
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const rawItems = b.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) return fail('Agrega al menos un mueble al proyecto');
  const merged = new Map<string, number>();
  for (const raw of rawItems.slice(0, 200)) {
    const { furnitureId, qty } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    if (typeof furnitureId !== 'string' || !furnitureIds.has(furnitureId)) {
      return fail('Hay un mueble que ya no está en el catálogo');
    }
    const n = Math.round(Number(qty));
    if (!Number.isInteger(n) || n < 1 || n > 999) return fail('La cantidad de cada mueble debe ir de 1 a 999');
    merged.set(furnitureId, Math.min(999, (merged.get(furnitureId) ?? 0) + n));
  }
  const finish = typeof b.finish === 'string' ? b.finish : '';
  if (!catalog.finishIds.includes(finish)) return fail('Elige un acabado vigente');
  let countertopMaterialId: string | null = null;
  if (b.countertopMaterialId != null && b.countertopMaterialId !== '') {
    if (typeof b.countertopMaterialId !== 'string' || !catalog.countertopIds.has(b.countertopMaterialId)) {
      return fail('La cubierta elegida ya no está disponible');
    }
    countertopMaterialId = b.countertopMaterialId;
  }
  let countertopMlOverride: number | null = null;
  if (b.countertopMlOverride != null && b.countertopMlOverride !== '') {
    const v = Number(b.countertopMlOverride);
    if (!Number.isFinite(v) || v <= 0 || v > 1000) return fail('Los metros de cubierta deben ser mayores a 0 y hasta 1,000');
    countertopMlOverride = v;
  }
  let customerMarkup = 0;
  if (b.customerMarkup != null && b.customerMarkup !== '') {
    const v = Number(b.customerMarkup);
    if (!Number.isFinite(v) || v < MARKUP_MIN || v > MARKUP_MAX) return fail('El ajuste de precio debe ir de -90 % a +200 %');
    customerMarkup = v;
  }
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return {
    ok: true,
    input: {
      endCustomerId: null,
      title: text(b.title, 120) || null,
      notes: text(b.notes, 2000) || null,
      finish,
      countertopMaterialId,
      countertopMlOverride,
      customerMarkup,
      items: [...merged].map(([furnitureId, qty]) => ({ furnitureId, qty })),
    },
  };
}

type CustomerSnapshot = { name: string; phone: string | null; email: string | null; address?: string | null; company?: string | null };

/** Entrada del motor de precios: el descuento, factor y mano de obra salen de la ficha y la
 *  configuración, nunca de lo que mande el navegador. */
function quotationInputFor(
  distributor: Distributor,
  settings: { saleFactor: number; laborPerUnit: number; distributorDiscount: number },
  input: DistributorProjectInput,
  customer: CustomerSnapshot | null
): QuotationCreateInput {
  return {
    clientId: distributor.id,
    clientName: customer?.name || 'Cliente sin nombre',
    clientPhone: customer?.phone ?? null,
    clientEmail: customer?.email ?? null,
    title: input.title ?? null,
    notes: input.notes ?? null,
    kind: 'MUEBLE',
    finish: input.finish,
    countertopMaterialId: input.countertopMaterialId ?? null,
    countertopMlOverride: input.countertopMlOverride ?? null,
    applyDistributor: true,
    distributorDiscount: distributorDiscount(distributor, settings.distributorDiscount),
    factor: settings.saleFactor,
    laborPerUnit: settings.laborPerUnit,
    items: input.items,
    source: 'DISTRIBUIDOR',
  };
}

type SaveResult = { ok: true; project: ProjectRow } | { ok: false; status: number; error: string };

/** Crea o actualiza un proyecto del distribuidor y fija el precio a su cliente final */
export async function saveDistributorProject(params: {
  distributorId: string;
  /** Proyecto existente al editar; null al crear */
  existing: ProjectRow | null;
  body: unknown;
}): Promise<SaveResult> {
  const distributor = await getDistributor(params.distributorId);
  if (!distributor) return { ok: false, status: 403, error: 'Tu cuenta ya no pertenece a un distribuidor' };

  const { existing } = params;
  if (existing) {
    const { stage, factory } = projectTrack(existing);
    const editable = stage === 'BORRADOR' || stage === 'ENVIADA' || factory === 'RECHAZADA';
    if (!editable) {
      return {
        ok: false,
        status: 409,
        error: existing.orderCode
          ? 'El proyecto ya es un pedido: los cambios los hace la fábrica'
          : 'El proyecto ya se envió a la fábrica. Retira la venta para modificarlo.',
      };
    }
  }

  const catalog = await catalogKeys();
  // Al editar se aceptan además los muebles que el proyecto ya trae, aunque hayan sido
  // retirados del catálogo después de crearlo; uno nuevo solo admite muebles vigentes
  const furnitureIds = existing
    ? new Set([
        ...catalog.activeFurnitureIds,
        ...existing.items.map((it) => it.furnitureId).filter((v): v is string => !!v),
      ])
    : catalog.activeFurnitureIds;
  const parsed = parseProjectInput(params.body, catalog, furnitureIds);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  const input = parsed.input;

  const b = (typeof params.body === 'object' && params.body !== null ? params.body : {}) as Record<string, unknown>;
  let endCustomer: Awaited<ReturnType<typeof findOwnedCustomer>> | null = null;
  if (b.endCustomerId != null && b.endCustomerId !== '') {
    if (typeof b.endCustomerId !== 'string') return { ok: false, status: 400, error: 'Cliente final inválido' };
    endCustomer = await findOwnedCustomer(params.distributorId, b.endCustomerId);
    if (!endCustomer) return { ok: false, status: 400, error: 'El cliente final no existe en tu lista' };
  }

  const settings = await getSettings();
  const qi = quotationInputFor(distributor, settings, input, endCustomer);

  try {
    // El motor crea o reemplaza el documento; luego se fijan los campos del proyecto
    let projectId: string;
    if (existing) {
      await updateQuotationFromInput(existing.id, qi);
      projectId = existing.id;
    } else {
      projectId = (await createQuotationFromInput(qi)).id;
    }
    const current = await db.quotation.findUniqueOrThrow({
      where: { id: projectId },
      select: { furnitureSale: true, countertopSale: true, ivaAmount: true, items: { select: { unitPrice: true, qty: true } } },
    });
    const priced = customerTotals(
      current.items,
      current.countertopSale,
      current.furnitureSale + current.countertopSale,
      current.ivaAmount,
      input.customerMarkup ?? 0
    );
    const project = await db.quotation.update({
      where: { id: projectId },
      data: {
        endCustomerId: endCustomer?.id ?? null,
        customerMarkup: input.customerMarkup ?? 0,
        customerSubtotal: priced.customerSubtotal,
        customerIva: priced.customerIva,
        customerTotal: priced.customerTotal,
        // El plazo de entrega corre desde la venta, no desde el borrador
        ...(existing ? {} : { estimatedDeliveryAt: null }),
      },
      include: projectInclude,
    });
    return { ok: true, project };
  } catch (e) {
    return { ok: false, status: 400, error: e instanceof Error ? e.message : 'No se pudo guardar el proyecto' };
  }
}

/** Recalcula un proyecto con los precios vigentes. Si el cliente final ya no existe, conserva
 *  los datos guardados en el documento. */
async function reprice(q: ProjectRow) {
  const [distributor, settings, endCustomer] = await Promise.all([
    getDistributor(q.clientId ?? ''),
    getSettings(),
    q.endCustomerId ? db.endCustomer.findUnique({ where: { id: q.endCustomerId } }) : null,
  ]);
  if (!distributor) throw new Error('El distribuidor ya no existe');
  if (q.items.some((it) => !it.furnitureId)) {
    throw new Error('Hay muebles que ya no existen en el catálogo: edita el proyecto antes de continuar');
  }
  const input: DistributorProjectInput = {
    endCustomerId: q.endCustomerId,
    title: q.title,
    notes: q.notes,
    finish: q.finish,
    countertopMaterialId: q.countertopMaterialId,
    countertopMlOverride: q.countertopMlOverride,
    customerMarkup: q.customerMarkup,
    items: q.items.map((it) => ({ furnitureId: it.furnitureId as string, qty: it.qty })),
  };
  const customer: CustomerSnapshot | null =
    endCustomer ?? { name: q.clientName, phone: q.clientPhone, email: q.clientEmail };
  const qi = quotationInputFor(distributor, settings, input, customer);
  const { totals } = await computeQuotation(qi);
  const listSubtotal = totals.furnitureSale + totals.countertopSale;
  return {
    qi,
    settings,
    now: {
      distributorTotal: round2(totals.distributorTotal),
      ...customerTotals(
        totals.perItem.map((it) => ({ unitPrice: it.unitPrice, qty: it.qty })),
        totals.countertopSale,
        listSubtotal,
        totals.ivaAmount,
        q.customerMarkup
      ),
    },
  };
}

/** Lo que costaría hoy el proyecto: avisa si los precios cambiaron desde que se cotizó */
export async function previewDistributorSale(
  distributorId: string,
  id: string
): Promise<ServiceResult<{ stored: MoneySummary; current: MoneySummary; pricesChanged: boolean }>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  const blocked = saleBlockReason(q);
  if (blocked) return { ok: false, status: 409, error: blocked };
  try {
    const { now } = await reprice(q);
    const stored = { distributorTotal: round2(q.distributorTotal), customerTotal: q.customerTotal ?? 0 };
    return {
      ok: true,
      value: {
        stored,
        current: { distributorTotal: now.distributorTotal, customerTotal: now.customerTotal },
        pricesChanged: !sameMoney(stored.distributorTotal, now.distributorTotal) || !sameMoney(stored.customerTotal, now.customerTotal),
      },
    };
  } catch (e) {
    return { ok: false, status: 409, error: e instanceof Error ? e.message : 'No se pudo calcular el proyecto' };
  }
}

interface MoneySummary {
  distributorTotal: number;
  customerTotal: number;
}

function saleBlockReason(q: ProjectRow): string | null {
  if (q.status === 'POR_APROBAR') return 'Este proyecto ya está enviado a la fábrica';
  if (q.orderCode || ['PRODUCCION', 'TERMINADO', 'ENTREGADA'].includes(q.status)) {
    return 'Este proyecto ya es un pedido en la fábrica';
  }
  // Cancelada nunca se vende: la propia se reactiva antes, la de fábrica ya tuvo su venta
  if (q.status === 'CANCELADA') {
    return q.submittedAt ? 'La fábrica canceló este pedido' : 'Este proyecto está cancelado: reactívalo para poder venderlo';
  }
  return null;
}

/* ---------- Bitácora en el CRM de la fábrica ---------- */

async function logToDistributorCrm(
  distributorId: string,
  entry: { type: 'COTIZACION' | 'NOTA'; subject: string; content: string; won?: boolean }
) {
  await db.$transaction([
    db.interaction.create({
      data: { clientId: distributorId, type: entry.type, subject: entry.subject, content: entry.content },
    }),
    db.client.update({
      where: { id: distributorId },
      data: { lastContactAt: new Date(), ...(entry.won ? { stage: 'GANADO' } : {}) },
    }),
  ]);
}

const projectName = (q: { title: string | null; folio: string; clientName: string }) =>
  `«${q.title?.trim() || q.folio}» para ${q.clientName}`;

const moneyText = (n: number) => n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------- Cambios de estatus del distribuidor ---------- */

/** Registra la venta: recalcula a precios de hoy y deja el proyecto Por aprobar en la fábrica */
export async function submitDistributorProject(
  distributorId: string,
  id: string,
  confirm: boolean
): Promise<ServiceResult<ProjectRow>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  const blocked = saleBlockReason(q);
  if (blocked) return { ok: false, status: 409, error: blocked };
  try {
    const { qi, settings, now } = await reprice(q);
    const stored = { distributorTotal: round2(q.distributorTotal), customerTotal: q.customerTotal ?? 0 };
    const pricesChanged =
      !sameMoney(stored.distributorTotal, now.distributorTotal) || !sameMoney(stored.customerTotal, now.customerTotal);
    if (pricesChanged && !confirm) {
      // Sin confirmación explícita no se vende a un precio distinto del que vio el distribuidor
      return {
        ok: false,
        status: 409,
        error: 'Los precios cambiaron desde que cotizaste. Revisa el importe actual y confirma la venta.',
      };
    }
    await updateQuotationFromInput(q.id, qi);
    const project = await db.quotation.update({
      where: { id: q.id },
      data: {
        status: 'POR_APROBAR',
        submittedAt: new Date(),
        sentAt: q.sentAt ?? new Date(),
        rejectedAt: null,
        rejectReason: null,
        cancelReason: null,
        customerSubtotal: now.customerSubtotal,
        customerIva: now.customerIva,
        customerTotal: now.customerTotal,
        estimatedDeliveryAt: new Date(Date.now() + Math.max(0, settings.deliveryDaysCocina) * 86400000),
      },
      include: projectInclude,
    });
    const units = project.items.reduce((a, it) => a + it.qty, 0);
    await logToDistributorCrm(distributorId, {
      type: 'COTIZACION',
      subject: `Venta del portal: ${project.folio} por aprobar`,
      content: `El distribuidor registró la venta del proyecto ${projectName(project)} desde el portal (${units} mueble${units === 1 ? '' : 's'}). Importe a la fábrica: ${moneyText(now.distributorTotal)} MXN con IVA. Pendiente de aprobación.`,
      won: true,
    });
    return { ok: true, value: project };
  } catch (e) {
    return { ok: false, status: 409, error: e instanceof Error ? e.message : 'No se pudo registrar la venta' };
  }
}

/** Retira una venta todavía no aprobada: el proyecto vuelve a Enviada */
export async function withdrawDistributorProject(distributorId: string, id: string): Promise<ServiceResult<ProjectRow>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  if (q.status !== 'POR_APROBAR') {
    return { ok: false, status: 409, error: 'Solo se puede retirar una venta que aún no haya sido aprobada' };
  }
  const project = await db.quotation.update({
    where: { id: q.id },
    data: { status: 'ENVIADA', submittedAt: null, rejectedAt: null, rejectReason: null, estimatedDeliveryAt: null },
    include: projectInclude,
  });
  await logToDistributorCrm(distributorId, {
    type: 'NOTA',
    subject: `Pedido retirado: ${q.folio}`,
    content: `El distribuidor retiró la venta del proyecto ${projectName(q)} antes de ser aprobada. Ya no está por aprobar.`,
  });
  return { ok: true, value: project };
}

/** Envía la cotización a su cliente final */
export async function sendDistributorProject(distributorId: string, id: string): Promise<ServiceResult<ProjectRow>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  if (q.submittedAt || q.status === 'CANCELADA') {
    return { ok: false, status: 409, error: 'Este proyecto ya no se puede enviar' };
  }
  const project = await db.quotation.update({
    where: { id: q.id },
    data: { status: 'ENVIADA', sentAt: q.sentAt ?? new Date() },
    include: projectInclude,
  });
  return { ok: true, value: project };
}

/** Cancela un proyecto antes de la venta, o uno rechazado por la fábrica (su otra salida
 *  aparte de corregirlo); el motivo alimenta el embudo de la fábrica */
export async function cancelDistributorProject(
  distributorId: string,
  id: string,
  reason: string | null
): Promise<ServiceResult<ProjectRow>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  const rejected = q.status === 'RECHAZADA';
  if ((q.submittedAt && !rejected) || !['BORRADOR', 'ENVIADA', 'RECHAZADA'].includes(q.status)) {
    return { ok: false, status: 409, error: 'Solo se puede cancelar un proyecto que aún no se venda' };
  }
  const clean = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
  const project = await db.quotation.update({
    where: { id: q.id },
    data: {
      status: 'CANCELADA',
      cancelReason: clean || null,
      // Una rechazada queda como cancelación propia (reactivable/borrable), no como pedido de fábrica
      ...(rejected ? { submittedAt: null, rejectedAt: null, rejectReason: null, estimatedDeliveryAt: null } : {}),
    },
    include: projectInclude,
  });
  if (rejected) {
    // La fábrica ya vio el rechazo: deja nota de que el distribuidor desistió
    await logToDistributorCrm(distributorId, {
      type: 'NOTA',
      subject: `Pedido rechazado cancelado: ${q.folio}`,
      content: `El distribuidor canceló el proyecto ${projectName(q)} tras el rechazo de la fábrica. Motivo: ${clean || 'sin motivo'}. No es un pedido en curso.`,
    });
  }
  return { ok: true, value: project };
}

/** Reactiva un proyecto cancelado antes de la venta */
export async function reopenDistributorProject(distributorId: string, id: string): Promise<ServiceResult<ProjectRow>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  if (q.status !== 'CANCELADA' || q.submittedAt) {
    return { ok: false, status: 409, error: 'Solo se puede reactivar un proyecto cancelado' };
  }
  const project = await db.quotation.update({
    where: { id: q.id },
    data: { status: 'BORRADOR', cancelReason: null },
    include: projectInclude,
  });
  return { ok: true, value: project };
}

/** El distribuidor entregó e instaló la cocina a su cliente */
export async function installDistributorProject(distributorId: string, id: string): Promise<ServiceResult<ProjectRow>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  if (!q.orderCode || !['TERMINADO', 'ENTREGADA'].includes(q.status)) {
    return { ok: false, status: 409, error: 'Aún no puedes marcar la instalación: la fábrica no ha terminado el proyecto' };
  }
  if (q.installedAt) return { ok: false, status: 409, error: 'Este proyecto ya está marcado como instalado' };
  const project = await db.quotation.update({
    where: { id: q.id },
    data: { installedAt: new Date() },
    include: projectInclude,
  });
  return { ok: true, value: project };
}

/** Elimina un proyecto que nunca se vendió; una rechazada también cuenta porque su
 *  venta nunca llegó a aprobarse */
export async function deleteDistributorProject(distributorId: string, id: string): Promise<ServiceResult<true>> {
  const q = await findOwnedProject(distributorId, id);
  if (!q) return { ok: false, status: 404, error: 'Proyecto no encontrado' };
  const rejected = q.status === 'RECHAZADA';
  if ((q.submittedAt && !rejected) || !['BORRADOR', 'ENVIADA', 'CANCELADA', 'RECHAZADA'].includes(q.status)) {
    return { ok: false, status: 409, error: 'Un proyecto ya vendido no se puede eliminar' };
  }
  await db.quotation.delete({ where: { id: q.id } });
  return { ok: true, value: true };
}

/* ---------- Lado de la fábrica ---------- */

/** Documentos que sí pertenecen al flujo interno: los proyectos de distribuidor entran
 *  cuando el distribuidor registra la venta; antes solo se ven en la pestaña Distribuidores. */
export const internalDocumentsWhere: Prisma.QuotationWhereInput = {
  OR: [{ source: { not: 'DISTRIBUIDOR' } }, { submittedAt: { not: null } }],
};

export interface DistributorSummaryDTO {
  client: ClientDTO;
  portalUser: { id: string; name: string; email: string | null; phone: string | null; active: boolean } | null;
  funnel: DistributorFunnel;
  /** Ventas registradas esperando aprobación */
  porAprobar: number;
  lastProjectAt: string | null;
}

const portalUserSelect = { id: true, name: true, email: true, phone: true, active: true } as const;
const crmInclude = {
  interactions: { orderBy: { occurredAt: 'desc' as const }, take: 1 },
  _count: { select: { quotations: true, interactions: true } },
} as const;

/** Lista de distribuidores con acceso al portal y embudo de sus proyectos */
export async function listDistributorSummaries(): Promise<DistributorSummaryDTO[]> {
  const [clients, projects] = await Promise.all([
    db.client.findMany({
      where: { kind: 'DISTRIBUIDOR' },
      include: { ...crmInclude, portalUser: { select: portalUserSelect } },
      orderBy: [{ updatedAt: 'desc' }],
    }),
    db.quotation.findMany({
      where: { source: 'DISTRIBUIDOR', kind: 'MUEBLE' },
      select: { clientId: true, status: true, submittedAt: true, installedAt: true, sentAt: true, distributorTotal: true, updatedAt: true },
    }),
  ]);
  return clients.map((c) => {
    const own = projects.filter((p) => p.clientId === c.id);
    return {
      client: serializeClient(c),
      portalUser: c.portalUser,
      funnel: distributorFunnel(own),
      porAprobar: own.filter((p) => p.status === 'POR_APROBAR').length,
      lastProjectAt: own.length ? new Date(Math.max(...own.map((p) => p.updatedAt.getTime()))).toISOString() : null,
    };
  });
}

/** Ficha de un distribuidor para la app interna con todos sus proyectos */
export async function getDistributorDetail(id: string) {
  const [client, projects] = await Promise.all([
    db.client.findFirst({
      where: { id, kind: 'DISTRIBUIDOR' },
      include: { ...crmInclude, portalUser: { select: portalUserSelect } },
    }),
    db.quotation.findMany({
      where: { source: 'DISTRIBUIDOR', kind: 'MUEBLE', clientId: id },
      include: projectInclude,
      orderBy: { updatedAt: 'desc' },
    }),
  ]);
  if (!client) return null;
  return { client, projects };
}

export type DistributorDetail = NonNullable<Awaited<ReturnType<typeof getDistributorDetail>>>;

/** Rechazo de la fábrica: el proyecto vuelve al distribuidor con el motivo */
export async function rejectDistributorOrder(id: string, reason: string, author: string): Promise<ServiceResult<ProjectRow>> {
  const q = await db.quotation.findUnique({ where: { id }, include: projectInclude });
  if (!q || q.source !== 'DISTRIBUIDOR') return { ok: false, status: 404, error: 'Pedido de distribuidor no encontrado' };
  if (q.status !== 'POR_APROBAR') return { ok: false, status: 409, error: 'Solo se puede rechazar un pedido que esté por aprobar' };
  const clean = reason.trim().slice(0, 500);
  if (!clean) return { ok: false, status: 400, error: 'Escribe el motivo del rechazo' };
  const project = await db.quotation.update({
    where: { id },
    data: { status: 'RECHAZADA', rejectedAt: new Date(), rejectReason: clean, estimatedDeliveryAt: null },
    include: projectInclude,
  });
  await logToDistributorCrm(q.clientId as string, {
    type: 'NOTA',
    subject: `Pedido rechazado: ${q.folio}`,
    content: `${author} rechazó el pedido ${projectName(q)}. Motivo: ${clean}. El distribuidor puede corregirlo y reenviarlo.`,
  });
  return { ok: true, value: project };
}

/** Bitácora al aprobarse un pedido de distribuidor (lo aprueba la ruta de pedido existente) */
export async function logDistributorOrderApproved(
  q: {
    folio: string;
    clientId: string | null;
    clientName: string;
    title: string | null;
    orderCode: string | null;
    distributorTotal: number;
    estimatedDeliveryAt: Date | null;
  },
  author: string
) {
  if (!q.clientId) return;
  const entrega = q.estimatedDeliveryAt
    ? q.estimatedDeliveryAt.toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })
    : 'sin fecha';
  await logToDistributorCrm(q.clientId, {
    type: 'COTIZACION',
    subject: `Pedido aprobado: ${q.orderCode ?? q.folio}`,
    content: `${author} aprobó el pedido ${projectName(q)}. Importe a la fábrica: ${moneyText(q.distributorTotal)} MXN con IVA. Entrega estimada: ${entrega}.`,
  });
}

/* ---------- Ayudas para las rutas del portal ---------- */

/** Resultado de una operación como respuesta JSON (200 con el valor, o el error con su estatus) */
export function toServiceResponse<T>(result: ServiceResult<T>, body: (value: T) => unknown = (value) => value) {
  return result.ok ? NextResponse.json(body(result.value)) : NextResponse.json({ error: result.error }, { status: result.status });
}

/** Proyecto serializado para el portal, con el nombre de su acabado */
export async function projectJson(project: ProjectRow) {
  return toDistributorProject(project, await finishNames());
}

export type ProjectAction = 'send' | 'submit' | 'withdraw' | 'cancel' | 'reopen' | 'install';

export const PROJECT_ACTIONS: ProjectAction[] = ['send', 'submit', 'withdraw', 'cancel', 'reopen', 'install'];

/** Cambios de estatus que puede hacer el distribuidor sobre su proyecto */
export async function applyProjectAction(
  distributorId: string,
  id: string,
  action: string,
  options: { confirm?: unknown; reason?: unknown }
): Promise<ServiceResult<ProjectRow>> {
  const reason = typeof options.reason === 'string' ? options.reason : null;
  switch (action as ProjectAction) {
    case 'send':
      return sendDistributorProject(distributorId, id);
    case 'submit':
      return submitDistributorProject(distributorId, id, options.confirm === true);
    case 'withdraw':
      return withdrawDistributorProject(distributorId, id);
    case 'cancel':
      return cancelDistributorProject(distributorId, id, reason);
    case 'reopen':
      return reopenDistributorProject(distributorId, id);
    case 'install':
      return installDistributorProject(distributorId, id);
    default:
      return { ok: false, status: 400, error: 'Acción no válida' };
  }
}
