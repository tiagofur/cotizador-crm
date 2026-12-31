/* Tipos compartidos entre cliente y servidor (DTOs serializables por JSON) */

import type { CutPlanConfig, CutPlanResult } from './optimizer';

/** Identificador de acabado: 'BLANCO'/'MADERADO' históricos o id de FinishProfile */
export type Finish = string;

export interface FinishProfileDTO {
  id: string;
  name: string;
  /** true (Blanco histórico): cada pieza usa su propio material del despiece */
  usePieceMaterials: boolean;
  bodyMaterialId: string | null;
  frontMaterialId: string | null;
  bodyMaterial: MaterialDTO | null;
  frontMaterial: MaterialDTO | null;
  active: boolean;
  order: number;
}

export type QuotationStatus =
  | 'SOLICITUD' | 'BORRADOR' | 'ENVIADA' | 'ACEPTADA' | 'RECHAZADA' // cotización (SOLICITUD = pre-cotización del portal)
  | 'POR_APROBAR' // venta de distribuidor recibida en la fábrica: pendiente de revisión
  | 'PRODUCCION' | 'TERMINADO' | 'ENTREGADA' // pedido (cocina y maquila comparten ciclo)
  | 'CANCELADA'; // ambos

/** Tipo de documento: cocina armada (MUEBLE) o servicio de maquila a carpinteros (MAQUILA) */
export type QuotationKind = 'MUEBLE' | 'MAQUILA';

/** Origen del documento: app interna, solicitud del cliente o proyecto del portal de distribuidores */
export type QuotationSource = 'TIENDA' | 'PORTAL' | 'DISTRIBUIDOR';

/* ---------- Usuarios y roles (mono-empresa) ---------- */

export type UserRole = 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR';

export const USER_ROLES: UserRole[] = ['ADMIN', 'TIENDA', 'CLIENTE', 'DISTRIBUIDOR'];

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'Administrador',
  TIENDA: 'Usuario de tienda',
  CLIENTE: 'Cliente (portal)',
  DISTRIBUIDOR: 'Distribuidor (portal)',
};

export interface SessionUserDTO {
  id: string;
  name: string;
  role: UserRole;
  email: string | null;
  phone: string | null;
  /** Solo CLIENTE y DISTRIBUIDOR: ficha CRM vinculada; filtra sus documentos */
  clientId: string | null;
  /** Contraseña temporal sin cambiar: el portal la pide antes de dejar trabajar */
  mustChangePassword: boolean;
}

/** Usuario para la administración (nunca incluye el hash de la contraseña) */
export interface UserDTO {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: UserRole;
  active: boolean;
  mustChangePassword: boolean;
  /** Ficha CRM vinculada (roles CLIENTE y DISTRIBUIDOR) */
  clientId: string | null;
  client: { id: string; name: string; kind: ClientKind } | null;
  createdAt: string;
  updatedAt: string;
}

/* ---------- CRM ---------- */

export type ClientKind = 'CARPINTERO' | 'DISTRIBUIDOR' | 'FABRICA' | 'PROSPECTO' | 'OTRO';

export const CLIENT_KINDS: ClientKind[] = ['CARPINTERO', 'DISTRIBUIDOR', 'FABRICA', 'PROSPECTO', 'OTRO'];

export const CLIENT_KIND_LABELS: Record<ClientKind, string> = {
  CARPINTERO: 'Carpintero',
  DISTRIBUIDOR: 'Distribuidor',
  FABRICA: 'Fábrica',
  PROSPECTO: 'Prospecto',
  OTRO: 'Otro',
};

export type ClientStage = 'NUEVO' | 'PROSPECTANDO' | 'CONTACTADO' | 'COTIZADO' | 'NEGOCIACION' | 'GANADO' | 'PERDIDO';

export const CLIENT_STAGES: ClientStage[] = ['NUEVO', 'PROSPECTANDO', 'CONTACTADO', 'COTIZADO', 'NEGOCIACION', 'GANADO', 'PERDIDO'];

export const CLIENT_STAGE_LABELS: Record<ClientStage, string> = {
  NUEVO: 'Nuevo',
  PROSPECTANDO: 'Prospectando',
  CONTACTADO: 'Contactado',
  COTIZADO: 'Cotizado',
  NEGOCIACION: 'Negociación',
  GANADO: 'Ganado',
  PERDIDO: 'Perdido',
};

/** Etapas que siguen vivas (no cerradas) */
export const ACTIVE_STAGES: ClientStage[] = ['NUEVO', 'PROSPECTANDO', 'CONTACTADO', 'COTIZADO', 'NEGOCIACION'];

export type InteractionType = 'LLAMADA' | 'WHATSAPP' | 'EMAIL' | 'VISITA' | 'COTIZACION' | 'NOTA';

export const INTERACTION_TYPES: InteractionType[] = ['LLAMADA', 'WHATSAPP', 'EMAIL', 'VISITA', 'COTIZACION', 'NOTA'];

export const INTERACTION_TYPE_LABELS: Record<InteractionType, string> = {
  LLAMADA: 'Llamada',
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Correo',
  VISITA: 'Visita',
  COTIZACION: 'Cotización',
  NOTA: 'Nota',
};

export interface ClientDTO {
  id: string;
  name: string;
  kind: ClientKind;
  stage: ClientStage;
  company: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  /** Descuento % propio (0-100); null = usar el base de Configuración */
  discountPercent: number | null;
  lastContactAt: string | null;
  nextFollowUpAt: string | null;
  ownerId?: string | null;
  ownerName?: string | null;
  quotationsCount: number;
  interactionsCount: number;
  lastInteraction: Pick<InteractionDTO, 'type' | 'subject' | 'occurredAt'> | null;
  createdAt: string;
  updatedAt: string;
}

export interface InteractionDTO {
  id: string;
  clientId: string;
  type: InteractionType;
  subject: string | null;
  content: string;
  occurredAt: string;
  createdAt: string;
}

export interface ClientInput {
  name: string;
  kind: ClientKind;
  stage: ClientStage;
  company?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  notes?: string | null;
  nextFollowUpAt?: string | null;
  ownerId?: string | null;
  /** Descuento % propio (0-100); null/undefined = usar el base */
  discountPercent?: number | null;
}

export interface InteractionInput {
  type: InteractionType;
  subject?: string | null;
  content: string;
  occurredAt?: string;
  stage?: ClientStage;
  nextFollowUpAt?: string | null;
}

export interface MaterialDTO {
  id: string;
  name: string;
  type: string; // TABLERO | CUBIERTA
  costPerM2: number | null;
  /** Costo/m² capturado originalmente (sin derivar de la hoja); costPerM2 ya viene con merma si hay hoja */
  baseCostPerM2?: number | null;
  costPerMl: number | null;
  edgeBandCostMl: number | null;
  edgeBandName: string | null;
  sheetWidth: number | null;
  sheetLength: number | null;
  sheetCost: number | null;
  thickness: string | null;
  notes: string | null;
  isMaderado: boolean;
  active: boolean;
}

export interface HardwareDTO {
  id: string;
  name: string;
  unit: string;
  unitCost: number;
  notes: string | null;
  active: boolean;
}

export interface PieceDTO {
  id: string;
  furnitureId: string;
  name: string;
  code: string | null;
  qty: number;
  length: number;
  width: number;
  lengthFormula: string | null;
  widthFormula: string | null;
  materialId: string | null;
  material: MaterialDTO | null;
  isFront: boolean;
  grain: boolean;
  bandLong1: boolean;
  bandLong2: boolean;
  bandShort1: boolean;
  bandShort2: boolean;
  order: number;
}

export interface FurnitureHardwareDTO {
  id: string;
  furnitureId: string;
  hardwareId: string;
  qty: number;
  hardware: HardwareDTO;
}

export interface FurnitureDTO {
  id: string;
  code: string;
  name: string;
  category: string;
  /** Línea de producto (nivel 1 del filtro); null en datos previos al backfill */
  lineId: string | null;
  width: number;
  height: number;
  depth: number;
  depthDeduction: number;
  imageUrl: string | null;
  notes: string | null;
  appliesCountertop: boolean;
  countertopWidthM: number;
  order: number;
  /** false = retirado del catálogo (no se ofrece al cotizar; las cotizaciones viejas lo conservan) */
  active: boolean;
  pieces: PieceDTO[];
  hardwareItems: FurnitureHardwareDTO[];
}

export interface SettingsDTO {
  id: string;
  companyName: string;
  companyPhone: string | null;
  companyEmail: string | null;
  companyAddress: string | null;
  saleFactor: number;
  ivaRate: number;
  distributorDiscount: number;
  maxTiendaDiscountPercent: number;
  laborPerUnit: number;
  countertopMultipleM: number;
  countertopFactor: number;
  currency: string;
  /** Días sin interacción para considerar estancado a un cliente (CRM) */
  stalledThresholdDays: number;
  /** Merma (multiplicador) al calcular costo/m² desde la hoja: estándar y maderado */
  wasteFactorStandard: number;
  wasteFactorMaderado: number;
  maderadoMaterialId: string | null;
  /** Tarifario de maquila: $/pasada de sierra y $/ml de encintado (servicio) */
  cutCostPerPass: number;
  edgeBandServiceCostMl: number;
  /** Portal: pasadas promedio por tablero para estimar cortes en solicitudes */
  avgCutsPerSheet: number;
  /** Parámetros del optimizador de corte (pestaña Optimización) */
  sawKerfMm: number;
  trimMarginMm: number;
  edgeBandThicknessMm: number;
  minRemnantWidthMm: number;
  minRemnantLengthMm: number;
  /** Plazos de entrega estimada (días naturales) al crear documentos */
  deliveryDaysCocina: number;
  deliveryDaysMaquila: number;
  quoteValidDays: number;
  /** Motor de tareas automáticas (#60) */
  taskRuleFollowup: boolean;
  taskRuleDraft: boolean;
  taskRuleExpiring: boolean;
  taskRulePortalRequest: boolean;
  taskRuleDistributorApproval: boolean;
  taskRulePaymentDue: boolean;
  taskRuleWarrantyOpen: boolean;
  taskRuleMeasure: boolean;
  taskDraftDays: number;
  taskExpiringDays: number;
  taskDefaultUserId: string | null;
  taskSinceDay: string | null;
}

export interface FurnitureLineDTO {
  id: string;
  name: string;
  order: number;
  active: boolean;
}

export interface CatalogData {
  furniture: FurnitureDTO[];
  lines: FurnitureLineDTO[];
  materials: MaterialDTO[];
  hardware: HardwareDTO[];
  finishProfiles: FinishProfileDTO[];
  settings: SettingsDTO;
}

export interface QuotationItemDTO {
  id: string;
  quotationId: string;
  furnitureId: string | null;
  qty: number;
  code: string;
  name: string;
  width: number;
  height: number;
  depth: number;
  unitCost: number;
  unitPrice: number;
}

/* ---------- Maquila ---------- */

export interface MaquilaLineDTO {
  id: string;
  quotationId: string;
  materialId: string;
  material: MaterialDTO | null;
  sheetsQty: number;
  edgeBandMl: number;
  unitSheetCost: number;
  unitBandCostMl: number;
  notes: string | null;
  order: number;
}

export interface MaquilaLineInput {
  materialId: string;
  sheetsQty: number;
  edgeBandMl: number;
  notes?: string | null;
}

export interface MaquilaPieceDTO {
  id: string;
  quotationId: string;
  name: string;
  qty: number;
  length: number;
  width: number;
  materialId: string | null;
  material: MaterialDTO | null;
  grain: boolean;
  bandL1: boolean;
  bandL2: boolean;
  bandA1: boolean;
  bandA2: boolean;
  notes: string | null;
  order: number;
}

/** Pieza capturada pieza a pieza o importada del Excel de formato */
export interface MaquilaPieceInput {
  name: string;
  qty: number;
  length: number;
  width: number;
  materialId: string | null;
  grain?: boolean;
  bandL1?: boolean;
  bandL2?: boolean;
  bandA1?: boolean;
  bandA2?: boolean;
  notes?: string | null;
}

export interface QuotationRevisionDTO {
  id: string;
  rev: number;
  status: QuotationStatus;
  itemsJson: string;
  furnitureSale: number;
  totalWithIva: number;
  distributorTotal: number | null;
  note: string | null;
  createdAt: string;
}

export interface QuotationStatusLogDTO {
  id: string;
  fromStatus: string | null;
  toStatus: QuotationStatus;
  reason: string | null;
  byName: string | null;
  createdAt: string;
}

export type OrderDelayState = 'ATRASADO' | 'POR_VENCER' | 'EN_TIEMPO';

export interface OrderDelaySummary {
  state: OrderDelayState;
  commitmentDate: string;
  commitmentIsEstimated: boolean;
  daysLate: number;
  daysRemaining: number;
  daysOpen: number;
  queuePosition: number;
  label: string;
}

export interface QuotationOperationalSummary {
  paidNet: number;
  balance: number;
  paymentStatus: 'SIN_PAGOS' | 'PARCIAL' | 'PAGADO';
  overdueAmount: number;
  hasOverdueDue: boolean;
  deliveryStatus: 'SIN_ENTREGAS' | 'PARCIAL' | 'COMPLETA';
  deliveredQty: number;
  orderedQty: number;
  openCasesCount: number;
  installationStatus: 'NO_APLICA' | 'PENDIENTE_AGENDAR' | 'AGENDADA' | 'INSTALADA';
  installationScheduledAt: string | null;
  delay?: OrderDelaySummary | null;
}

export type DiscountApprovalStatus = 'PENDIENTE' | 'APROBADO' | 'RECHAZADO';

export interface QuotationDTO {
  id: string;
  folio: string;
  kind: QuotationKind;
  /** Revisión actual (los pedidos incrementan al editarse) */
  rev: number;
  /** Origen: TIENDA (app interna) | PORTAL (solicitud del cliente) | DISTRIBUIDOR (su portal) */
  source: QuotationSource;
  /** true = cutQty estimado (Σ hojas × promedio); la tienda lo reemplaza con pasadas reales */
  cutsEstimated: boolean;
  /** true = hojas por material derivadas del despiece (pendientes de optimización real) */
  sheetsEstimated: boolean;
  /** Nombre/referencia de la cotización (opcional) */
  title: string | null;
  /** Código de pedido PED-YYYY-NNNN cuando ya se convirtió en venta */
  orderCode: string | null;
  clientId: string | null;
  client?: {
    id: string;
    name: string;
    company?: string | null;
    phone?: string | null;
    email?: string | null;
    stage?: string;
  } | null;
  clientName: string;
  clientPhone: string | null;
  clientEmail: string | null;
  notes: string | null;
  finish: Finish;
  countertopMaterialId: string | null;
  countertopMaterial: MaterialDTO | null;
  countertopMlOverride: number | null;
  applyDistributor: boolean;
  distributorSnapshot: number | null;
  discountPercent?: number;
  discountApproval?: DiscountApprovalStatus | null;
  discountApprovalRequestedBy?: string | null;
  discountApprovalBy?: string | null;
  discountApprovalAt?: string | null;
  discountApprovalNote?: string | null;
  factorSnapshot: number;
  laborSnapshot: number;
  status: QuotationStatus;
  furnitureCost: number;
  furnitureSale: number;
  countertopMl: number;
  countertopCost: number;
  countertopSale: number;
  ivaAmount: number;
  totalWithIva: number;
  distributorFurniture: number;
  distributorCountertop: number;
  distributorIva: number;
  distributorTotal: number;
  // Resumen maquila
  cutQty: number;
  cutUnitCost: number;
  edgeBandMl: number;
  edgeBandUnitCost: number;
  materialsTotal: number;
  servicesTotal: number;
  /** Fecha estimada de entrega (ISO) o null */
  estimatedDeliveryAt: string | null;
  // ----- Proyecto de distribuidor (solo source DISTRIBUIDOR; opcionales por compatibilidad) -----
  /** Cliente final del distribuidor */
  endCustomerId?: string | null;
  /** Ajuste del distribuidor sobre el precio de lista para su cliente (0.10 = +10 %) */
  customerMarkup?: number;
  /** Precio a cliente final: subtotal sin IVA, IVA y total */
  customerSubtotal?: number | null;
  customerIva?: number | null;
  customerTotal?: number | null;
  /** Hitos: envío al cliente final, venta registrada, rechazo de fábrica, instalación */
  sentAt?: string | null;
  validUntil?: string | null;
  submittedAt?: string | null;
  rejectedAt?: string | null;
  rejectReason?: string | null;
  cancelReason?: string | null;
  installedAt?: string | null;
  // ----- Seguimiento de producción e instalación de fábrica -----
  productionStartedAt?: string | null;
  productionFinishedAt?: string | null;
  includesInstallation?: boolean;
  installationScheduledAt?: string | null;
  installationCompletedAt?: string | null;
  installerName?: string | null;
  installationNotes?: string | null;
  items: QuotationItemDTO[];
  maquilaLines: MaquilaLineDTO[];
  maquilaPieces: MaquilaPieceDTO[];
  revisions?: QuotationRevisionDTO[];
  statusLogs?: QuotationStatusLogDTO[];
  /** Resumen operativo ligero (solo pedidos) calculado en el servidor */
  summary?: QuotationOperationalSummary;
  createdAt: string;
  updatedAt: string;
}

/* ---------- Optimización de corte ---------- */

export type CutPlanStatus = 'BORRADOR' | 'APLICADO';

export interface CutPlanDTO {
  id: string;
  quotationId: string;
  version: number;
  status: CutPlanStatus;
  config: CutPlanConfig;
  result: CutPlanResult;
  fingerprint: string;
  sheetsTotal: number;
  passesTotal: number;
  wastePercent: number;
  appliedAt: string | null;
  createdAt: string;
}

/** Overrides del POST de optimización; trimMarginMm se expande a los 4 refilados */
export interface CutPlanConfigInput {
  sawKerfMm?: number;
  trimMarginMm?: number;
  deductEdgeBand?: boolean;
  edgeBandThicknessMm?: number;
  allowRotationNoGrain?: boolean;
  minRemnantWidthMm?: number;
  minRemnantLengthMm?: number;
}

export interface CutPlanStatusDTO {
  /** Último plan generado (BORRADOR o APLICADO); null si nunca se optimizó */
  plan: CutPlanDTO | null;
  /** true si el despiece actual difiere del fingerprint del último plan */
  stale: boolean;
  fingerprint: string;
  /** true si el plan vigente está APLICADO y sigue vigente (maquila) */
  applied: boolean;
  /** Herrajes agregados del documento (cocinas) para la lista de compras */
  hardware: CutPlanHardwareDTO[];
}

/** Renglón de herrajes para la lista de compras */
export interface CutPlanHardwareDTO {
  hardwareId: string;
  name: string;
  unit: string;
  qty: number;
}

export interface CutPlanApplyResultDTO {
  plan: CutPlanDTO;
  quotation: QuotationDTO;
}

export interface DashboardStats {
  furnitureCount: number;
  piecesCount: number;
  materialsCount: number;
  hardwareCount: number;
  quotationsCount: number;
  alerts: { level: 'error' | 'warning'; message: string; detail?: string }[];
}

/* Payloads de escritura */
export interface PieceInput {
  name: string;
  code?: string | null;
  qty: number;
  length: number;
  width: number;
  lengthFormula?: string | null;
  widthFormula?: string | null;
  materialId: string | null;
  isFront: boolean;
  grain: boolean;
  bandLong1: boolean;
  bandLong2: boolean;
  bandShort1: boolean;
  bandShort2: boolean;
}

export interface FurnitureInput {
  code: string;
  name: string;
  category: string;
  lineId?: string | null;
  width: number;
  height: number;
  depth: number;
  depthDeduction?: number;
  imageUrl?: string | null;
  notes?: string | null;
  appliesCountertop: boolean;
  countertopWidthM: number;
  /** Se envía solo cuando cambia; si viene undefined el mueble conserva su estado */
  active?: boolean;
  pieces: PieceInput[];
  hardware: { hardwareId: string; qty: number }[];
}

export interface QuotationInput {
  clientId?: string | null;
  clientName: string;
  title?: string | null;
  clientPhone?: string | null;
  clientEmail?: string | null;
  notes?: string | null;
  kind?: QuotationKind;
  finish: Finish;
  countertopMaterialId?: string | null;
  countertopMlOverride?: number | null;
  applyDistributor: boolean;
  discountPercent?: number;
  /** Descuento distribuidor efectivo (0-1); default: el de Configuración */
  distributorDiscount?: number;
  /** Nota para la bitácora de revisiones (solo pedidos) */
  revisionNote?: string | null;
  factor?: number;
  laborPerUnit?: number;
  items: { furnitureId: string; qty: number }[];
  /** Maquila: líneas de material, pasadas de corte y overrides de tarifario */
  maquilaLines?: MaquilaLineInput[];
  /** Despiece del cliente: el servidor estima hojas/cortes y deriva las líneas de material */
  maquilaPieces?: MaquilaPieceInput[];
  /** true cuando cutQty capturado es el real (p. ej. tras optimizar) */
  cutsAreReal?: boolean;
  /** false cuando la tienda ya fijó las hojas reales tras optimizar (solo modo despiece) */
  sheetsEstimated?: boolean;
  /** Configuración usada al optimizar en Maquila para persistir el CutPlan como APLICADO */
  cutPlanConfig?: CutPlanConfigInput | null;
  cutQty?: number;
  cutCostPerPass?: number;
  edgeBandServiceCostMl?: number;
  /** Fecha estimada de entrega (ISO o yyyy-MM-dd); si se omite se aplica el plazo por tipo */
  estimatedDeliveryAt?: string | null;
  /** true = venta directa de muebles con instalación a cargo de la fábrica */
  includesInstallation?: boolean;
  /** Portal: marca los cortes como estimados y crea el documento como SOLICITUD */
  source?: 'TIENDA' | 'PORTAL';
  cutsEstimated?: boolean;
  /** Al editar: 'keep' (default) conserva los precios guardados; 'current' recotiza con el catálogo de hoy */
  pricing?: 'keep' | 'current';
}

export const COTIZACION_STATUSES: QuotationStatus[] = ['SOLICITUD', 'BORRADOR', 'ENVIADA', 'ACEPTADA', 'RECHAZADA', 'POR_APROBAR', 'CANCELADA'];
/** Estados de pedido: cocina y maquila comparten ciclo (el taller hace corte y encintado) */
export const PEDIDO_STATUSES: QuotationStatus[] = ['PRODUCCION', 'TERMINADO', 'ENTREGADA', 'CANCELADA'];

export const STATUS_LABELS: Record<QuotationStatus, string> = {
  SOLICITUD: 'Solicitud',
  BORRADOR: 'Borrador',
  ENVIADA: 'Enviada',
  ACEPTADA: 'Aceptada',
  RECHAZADA: 'Rechazada',
  POR_APROBAR: 'Por aprobar',
  CANCELADA: 'Cancelada',
  PRODUCCION: 'En producción',
  TERMINADO: 'Terminado',
  ENTREGADA: 'Entregada',
};
