/* Portal de distribuidores — tipos, etiquetas y cálculos compartidos (cliente y servidor).
   Un distribuidor es un cliente de la fábrica; sus proyectos son cotizaciones MUEBLE con
   source DISTRIBUIDOR. Cada proyecto tiene dos carriles: el estatus que mueve el
   distribuidor (stage) y el que mueve la fábrica después de la venta (factory). */
import { round2 } from './num';
import { roundUpTo } from './pricing';
import type { QuotationDTO, QuotationStatus } from './types';

/** Estatus que mueve el distribuidor en su portal */
export type DistributorStage = 'BORRADOR' | 'ENVIADA' | 'VENDIDA' | 'INSTALADA' | 'CANCELADA';

export const DISTRIBUTOR_STAGES: DistributorStage[] = ['BORRADOR', 'ENVIADA', 'VENDIDA', 'INSTALADA', 'CANCELADA'];

export const DISTRIBUTOR_STAGE_LABELS: Record<DistributorStage, string> = {
  BORRADOR: 'Borrador',
  ENVIADA: 'Enviada',
  VENDIDA: 'Vendida',
  INSTALADA: 'Instalada',
  CANCELADA: 'Cancelada',
};

/** Estatus que mueve la fábrica una vez registrada la venta */
export type FactoryStage = 'POR_APROBAR' | 'RECHAZADA' | 'PRODUCCION' | 'TERMINADO' | 'ENTREGADA' | 'CANCELADA';

export const FACTORY_STAGE_LABELS: Record<FactoryStage, string> = {
  POR_APROBAR: 'Por aprobar',
  RECHAZADA: 'Rechazado por fábrica',
  PRODUCCION: 'En producción',
  TERMINADO: 'Listo para recoger',
  ENTREGADA: 'Entregado por fábrica',
  CANCELADA: 'Cancelado por fábrica',
};

/** Motivos de cancelación opcionales del distribuidor: alimentan el embudo de la fábrica */
export const CANCEL_REASONS = ['Precio', 'Plazo de entrega', 'Eligió otra opción', 'Se pospuso', 'Otro'] as const;

/** Días sin cerrar una cotización enviada para contarla como "sin respuesta" */
export const STALE_QUOTE_DAYS = 7;

interface TrackSource {
  status: string;
  /** Venta registrada: el proyecto ya viajó a la fábrica */
  submittedAt?: Date | string | null;
  installedAt?: Date | string | null;
}

/** Los dos carriles de un proyecto. Acepta filas de Prisma (Date) o DTOs (string). */
export function projectTrack(q: TrackSource): { stage: DistributorStage; factory: FactoryStage | null } {
  const sold = !!q.submittedAt;
  if (q.status === 'CANCELADA') return { stage: 'CANCELADA', factory: sold ? 'CANCELADA' : null };
  if (sold) {
    const factory = q.status in FACTORY_STAGE_LABELS ? (q.status as FactoryStage) : 'POR_APROBAR';
    return { stage: q.installedAt ? 'INSTALADA' : 'VENDIDA', factory };
  }
  return { stage: q.status === 'ENVIADA' ? 'ENVIADA' : 'BORRADOR', factory: null };
}

export interface DistributorFunnel {
  borradores: number;
  enviadas: number;
  vendidas: number;
  instaladas: number;
  rechazadas: number;
  canceladas: number;
  /** Ventas ÷ proyectos enviados al cliente final (los borradores no cuentan); null si no hay enviados */
  cierre: number | null;
  /** Lo que las ventas representan para la fábrica: precio distribuidor con IVA */
  ventaAcumulada: number;
  ticketPromedio: number | null;
  /** Enviadas que llevan más de STALE_QUOTE_DAYS días sin cerrarse */
  sinRespuesta: number;
}

/** Embudo de conversión de un distribuidor a partir de sus proyectos */
export function distributorFunnel(
  projects: (TrackSource & { sentAt?: Date | string | null; distributorTotal?: number })[],
  now = new Date()
): DistributorFunnel {
  const f: DistributorFunnel = {
    borradores: 0,
    enviadas: 0,
    vendidas: 0,
    instaladas: 0,
    rechazadas: 0,
    canceladas: 0,
    cierre: null,
    ventaAcumulada: 0,
    ticketPromedio: null,
    sinRespuesta: 0,
  };
  let enviadasAlCliente = 0;
  let cerradas = 0;
  const FUNNEL_KEY = {
    BORRADOR: 'borradores',
    ENVIADA: 'enviadas',
    VENDIDA: 'vendidas',
    INSTALADA: 'instaladas',
    CANCELADA: 'canceladas',
  } as const;
  for (const p of projects) {
    const { stage, factory } = projectTrack(p);
    // Llegó al cliente final si se envió o se vendió; una cancelación desde borrador no cuenta
    const llegoAlCliente = !!p.sentAt || !!p.submittedAt;
    if (llegoAlCliente) enviadasAlCliente += 1;
    if (factory === 'RECHAZADA') {
      f.rechazadas += 1;
      continue;
    }
    f[FUNNEL_KEY[stage]] += 1;
    if (stage === 'VENDIDA' || stage === 'INSTALADA') {
      cerradas += 1;
      f.ventaAcumulada += p.distributorTotal ?? 0;
    }
    if (stage === 'ENVIADA' && p.sentAt) {
      const t = typeof p.sentAt === 'string' ? new Date(p.sentAt).getTime() : p.sentAt.getTime();
      if (now.getTime() - t > STALE_QUOTE_DAYS * 86400000) f.sinRespuesta += 1;
    }
  }
  if (enviadasAlCliente > 0) f.cierre = cerradas / enviadasAlCliente;
  if (cerradas > 0) f.ticketPromedio = f.ventaAcumulada / cerradas;
  return f;
}

/* ---------- Clientes finales ---------- */

export interface EndCustomerDTO {
  id: string;
  name: string;
  company: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  /** false = archivado */
  active: boolean;
  projectsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EndCustomerInput {
  name: string;
  company?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  notes?: string | null;
  active?: boolean;
}

/* ---------- Proyectos ---------- */

export interface DistributorProjectItemDTO {
  furnitureId: string | null;
  code: string;
  name: string;
  width: number;
  height: number;
  depth: number;
  qty: number;
  /** Precio de lista por unidad */
  listUnitPrice: number;
  /** Precio al cliente final por unidad (lista + ajuste) */
  customerUnitPrice: number;
  customerTotal: number;
}

/** Proyecto tal como lo ve el distribuidor: precios, nunca costos */
export interface DistributorProjectDTO {
  id: string;
  folio: string;
  title: string | null;
  notes: string | null;
  /** Estatus crudo del documento; usa stage/factory para mostrarlo */
  status: QuotationStatus;
  stage: DistributorStage;
  factory: FactoryStage | null;
  endCustomer: EndCustomerDTO | null;
  clientName: string;
  clientPhone: string | null;
  clientEmail: string | null;
  finish: string;
  finishName: string;
  countertop: { id: string; name: string } | null;
  /** Metros lineales de cubierta que se cobran */
  countertopMl: number;
  /** Ajuste sobre el precio de lista (0.10 = +10 %) */
  customerMarkup: number;
  /** Precio de lista de referencia (con IVA) */
  listTotal: number;
  /** Lo que paga a la fábrica */
  distributorTotal: number;
  /** Precio a su cliente */
  customerSubtotal: number;
  customerIva: number;
  customerTotal: number;
  items: DistributorProjectItemDTO[];
  orderCode: string | null;
  estimatedDeliveryAt: string | null;
  sentAt: string | null;
  submittedAt: string | null;
  rejectedAt: string | null;
  rejectReason: string | null;
  cancelReason: string | null;
  installedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DistributorProjectInput {
  endCustomerId: string | null;
  title?: string | null;
  notes?: string | null;
  finish: string;
  countertopMaterialId?: string | null;
  countertopMlOverride?: number | null;
  /** Ajuste sobre lista como fracción (0.10 = +10 %) */
  customerMarkup?: number;
  items: { furnitureId: string; qty: number }[];
}

/** Proyecto como lo ve la fábrica: la cotización completa más sus carriles y su cliente final */
export interface DistributorProjectInternalDTO extends QuotationDTO {
  endCustomer: EndCustomerDTO | null;
  stage: DistributorStage;
  factory: FactoryStage | null;
  finishName: string;
}

/* ---------- Catálogo y totales del portal ---------- */

/** Mueble del catálogo sin despiece ni costos: solo identidad y precio de lista por acabado */
export interface DistributorFurnitureDTO {
  id: string;
  code: string;
  name: string;
  category: string;
  lineId: string | null;
  width: number;
  height: number;
  depth: number;
  imageUrl: string | null;
  appliesCountertop: boolean;
  countertopWidthM: number;
  order: number;
  /** Precio de lista por unidad, por id de acabado */
  listPrice: Record<string, number>;
}

export interface DistributorCatalogDTO {
  companyName: string;
  distributor: {
    id: string;
    name: string;
    company: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    /** Descuento sobre precio de lista como fracción (0.35 = 35 %) */
    discount: number;
  };
  furniture: DistributorFurnitureDTO[];
  /** Líneas de producto activas (nivel 1 del filtro del catálogo) */
  lines: { id: string; name: string }[];
  finishes: { id: string; name: string; bodyMaterial: string | null; frontMaterial: string | null }[];
  /** Cubiertas con precio de lista por metro lineal */
  countertops: { id: string; name: string; pricePerMl: number }[];
  countertopMultipleM: number;
  ivaRate: number;
  /** Plazo de entrega de cocinas en días: se muestra desde que se registra la venta */
  deliveryDays: number;
}

export interface DistributorTotalsInput {
  items: { furniture: DistributorFurnitureDTO; qty: number }[];
  finish: string;
  /** Cubierta elegida con su precio de lista por ml, u null si no lleva */
  countertop: DistributorCatalogDTO['countertops'][number] | null;
  countertopMlOverride: number | null;
  countertopMultipleM: number;
  discount: number;
  markup: number;
  ivaRate: number;
}

export interface DistributorTotals {
  units: number;
  furnitureList: number;
  countertopMl: number;
  countertopList: number;
  listSubtotal: number;
  listIva: number;
  listTotal: number;
  /** Lo que paga a la fábrica */
  distributorTotal: number;
  /** Precio a su cliente */
  customerSubtotal: number;
  customerIva: number;
  customerTotal: number;
}

/** Límites del ajuste de precio del distribuidor: de -90 % a +200 % sobre lista */
export const MARKUP_MIN = -0.9;
export const MARKUP_MAX = 2;

export { round2 };

/** Precio unitario al cliente final y su importe por línea: se redondea a centavos por unidad
 *  y luego se multiplica, igual en el cotizador, el detalle y el PDF. */
export function customerLine(listUnitPrice: number, qty: number, markup: number) {
  const unit = round2(listUnitPrice * (1 + markup));
  return { unit, total: round2(unit * qty) };
}

/** Importes al cliente final a partir de los precios de lista. `ivaAmount / listSubtotal`
 *  da la tasa de IVA efectiva del documento. */
export function customerTotals(
  items: { unitPrice: number; qty: number }[],
  countertopSale: number,
  listSubtotal: number,
  ivaAmount: number,
  markup: number
) {
  const furniture = round2(items.reduce((acc, it) => acc + customerLine(it.unitPrice, it.qty, markup).total, 0));
  const countertop = round2(countertopSale * (1 + markup));
  const subtotal = round2(furniture + countertop);
  const iva = round2(subtotal * (listSubtotal > 0 ? ivaAmount / listSubtotal : 0.16));
  return { furniture, countertop, customerSubtotal: subtotal, customerIva: iva, customerTotal: round2(subtotal + iva) };
}

/** Totales en vivo del cotizador del portal. Espejo aritmético del motor de la fábrica sobre
 *  precios de lista; al guardar manda el total que calcula el servidor. */
export function computeDistributorTotals(input: DistributorTotalsInput): DistributorTotals {
  const { items, finish, discount, markup, ivaRate } = input;
  let units = 0;
  let furnitureList = 0;
  let furnitureCustomer = 0;
  let mlReal = 0;
  for (const it of items) {
    units += it.qty;
    const list = it.furniture.listPrice[finish] ?? 0;
    furnitureList = round2(furnitureList + round2(list * it.qty));
    furnitureCustomer += customerLine(list, it.qty, markup).total;
    if (it.furniture.appliesCountertop) mlReal += it.furniture.countertopWidthM * it.qty;
  }
  const ml =
    input.countertop && (input.countertop.pricePerMl || 0) > 0
      ? roundUpTo(
          input.countertopMlOverride != null && input.countertopMlOverride > 0 ? input.countertopMlOverride : mlReal,
          input.countertopMultipleM
        )
      : 0;
  const countertopList = round2(ml * (input.countertop?.pricePerMl ?? 0));
  const listSubtotal = round2(furnitureList + countertopList);
  const listIva = round2(listSubtotal * ivaRate);
  const listTotal = round2(listSubtotal + listIva);
  const distFurniture = round2(furnitureList * (1 - discount));
  const distCountertop = round2(countertopList * (1 - discount));
  const distSubtotal = round2(distFurniture + distCountertop);
  const distIva = round2(distSubtotal * ivaRate);
  const distributorTotal = round2(distSubtotal + distIva);
  const customerSubtotal = round2(furnitureCustomer + round2(countertopList * (1 + markup)));
  const customerIva = round2(customerSubtotal * ivaRate);
  return {
    units,
    furnitureList,
    countertopMl: ml,
    countertopList,
    listSubtotal,
    listIva,
    listTotal,
    distributorTotal,
    customerSubtotal,
    customerIva,
    customerTotal: round2(customerSubtotal + customerIva),
  };
}
