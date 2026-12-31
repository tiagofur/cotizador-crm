/* Shared DTOs, status constants, and grouping helpers for site measurements
   and scheduled kitchen installations (#64). Pure module safe for client & server. */

export const MEASUREMENT_STATUSES = ['PROGRAMADA', 'REALIZADA', 'CANCELADA'] as const;
export type MeasurementStatus = (typeof MEASUREMENT_STATUSES)[number];

export const MEASUREMENT_STATUS_LABELS: Record<MeasurementStatus, string> = {
  PROGRAMADA: 'Programada',
  REALIZADA: 'Realizada',
  CANCELADA: 'Cancelada',
};

export const INSTALLATION_STATUSES = [
  'SIN_AGENDAR',
  'AGENDADA',
  'EN_PROGRESO',
  'COMPLETADA',
  'CANCELADA',
] as const;
export type InstallationStatus = (typeof INSTALLATION_STATUSES)[number];

export const INSTALLATION_STATUS_LABELS: Record<InstallationStatus, string> = {
  SIN_AGENDAR: 'Sin agendar',
  AGENDADA: 'Agendada',
  EN_PROGRESO: 'En progreso',
  COMPLETADA: 'Completada',
  CANCELADA: 'Cancelada',
};

export interface MediaPhoto {
  url: string;
  caption?: string | null;
  stage?: 'ANTES' | 'DESPUES' | 'OBRA';
}

export interface MeasurementItemDTO {
  id: string;
  measurementId: string;
  zone: string;
  widthMm: number | null;
  heightMm: number | null;
  depthMm: number | null;
  notes: string | null;
  photoUrl: string | null;
  order: number;
}

export interface MeasurementDTO {
  id: string;
  clientId: string;
  clientName?: string;
  title: string;
  address: string | null;
  scheduledDate: string | null;
  scheduledTime: string | null;
  assigneeName: string | null;
  status: MeasurementStatus;
  notes: string | null;
  photos: MediaPhoto[];
  items: MeasurementItemDTO[];
  completedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InstallationDTO {
  id: string;
  quotationId: string;
  scheduledDate: string | null;
  scheduledTime: string | null;
  crew: string | null;
  status: InstallationStatus;
  materials: string | null;
  notes: string | null;
  photos: MediaPhoto[];
  signatureUrl: string | null;
  signedBy: string | null;
  signedAt: string | null;
  completedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InstallationBoardItemDTO {
  quotationId: string;
  folio: string;
  orderCode: string;
  clientName: string;
  clientPhone: string | null;
  orderStatus: string;
  installation: InstallationDTO | null;
  bucket: InstallationBucket;
}

export type InstallationBucket = 'SIN_AGENDAR' | 'VENCIDA' | 'HOY' | 'PROXIMA' | 'COMPLETADA';

export const INSTALLATION_BUCKET_LABELS: Record<InstallationBucket, string> = {
  SIN_AGENDAR: 'Sin agendar',
  VENCIDA: 'Vencida',
  HOY: 'Hoy',
  PROXIMA: 'Próxima',
  COMPLETADA: 'Completada',
};

export function parsePhotosJson(raw: string | null | undefined): MediaPhoto[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p): p is MediaPhoto => Boolean(p && typeof p === 'object' && typeof p.url === 'string' && p.url.trim()))
      .map((p) => ({
        url: p.url.trim(),
        caption: typeof p.caption === 'string' ? p.caption : null,
        stage: p.stage === 'ANTES' || p.stage === 'DESPUES' || p.stage === 'OBRA' ? p.stage : undefined,
      }));
  } catch {
    return [];
  }
}

export function classifyInstallationBucket(
  inst: { status: string; scheduledDate: string | null } | null,
  today: string
): InstallationBucket {
  if (!inst || inst.status === 'SIN_AGENDAR' || !inst.scheduledDate) {
    return 'SIN_AGENDAR';
  }
  if (inst.status === 'COMPLETADA') return 'COMPLETADA';
  if (inst.status === 'CANCELADA') return 'SIN_AGENDAR';
  if (inst.scheduledDate < today) return 'VENCIDA';
  if (inst.scheduledDate === today) return 'HOY';
  return 'PROXIMA';
}

export function groupInstallationsForBoard(
  items: InstallationBoardItemDTO[]
): Record<InstallationBucket, InstallationBoardItemDTO[]> {
  const groups: Record<InstallationBucket, InstallationBoardItemDTO[]> = {
    SIN_AGENDAR: [],
    VENCIDA: [],
    HOY: [],
    PROXIMA: [],
    COMPLETADA: [],
  };
  for (const item of items) {
    groups[item.bucket].push(item);
  }
  for (const bucket of ['VENCIDA', 'HOY', 'PROXIMA'] as const) {
    groups[bucket].sort((a, b) =>
      (a.installation?.scheduledDate ?? '9999-99-99').localeCompare(
        b.installation?.scheduledDate ?? '9999-99-99'
      )
    );
  }
  return groups;
}
