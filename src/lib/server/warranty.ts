import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { coverageFor, type WarrantyKind } from '@/lib/warranty';

type Client = Prisma.TransactionClient | typeof db;

/** Tipo de garantía que corresponde a un documento: maquila o cocina (mueble) */
export const warrantyKindOf = (quotationKind: string): WarrantyKind => (quotationKind === 'MAQUILA' ? 'MAQUILA' : 'COCINA');

/** Versión vigente de la política de un tipo de trabajo; null = pendiente de configurar */
export async function currentPolicy(kind: WarrantyKind, client: Client = db) {
  return client.warrantyPolicy.findFirst({ where: { kind }, orderBy: { version: 'desc' } });
}

export const caseInclude = {
  evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  works: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  delivery: { select: { id: true, deliveredAt: true, mode: true, receiverName: true, installation: true } },
  policy: { select: { id: true, version: true, kind: true, startEvent: true, termDays: true } },
  quotation: { select: { id: true, orderCode: true, clientName: true, clientId: true, kind: true } },
} satisfies Prisma.WarrantyCaseInclude;

export type CaseRow = Prisma.WarrantyCaseGetPayload<{ include: typeof caseInclude }>;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Caso listo para mostrar: folio, lectura informativa de cobertura y costo interno vigente */
export function presentCase(row: CaseRow) {
  const activeWorks = row.works.filter((w) => !w.voidedAt);
  return {
    ...row,
    folio: `${row.quotation.orderCode ?? 'S/N'}-P${row.number}`,
    coverage: coverageFor(row.policy, row.delivery.deliveredAt),
    internalCostTotal: round2(activeWorks.reduce((s, w) => s + (w.internalCost ?? 0), 0)),
  };
}

export async function loadCase(id: string, client: Client = db) {
  const row = await client.warrantyCase.findUnique({ where: { id }, include: caseInclude });
  return row ? presentCase(row) : null;
}

export async function listCasesFor(quotationId: string, client: Client = db) {
  const rows = await client.warrantyCase.findMany({ where: { quotationId }, include: caseInclude, orderBy: { number: 'desc' } });
  return rows.map(presentCase);
}

export interface CaseFilter {
  status?: string;
  quotationId?: string;
  clientId?: string;
  q?: string;
}

export async function listCases(filter: CaseFilter, client: Client = db) {
  const q = filter.q?.trim();
  const where: Prisma.WarrantyCaseWhereInput = {
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.quotationId ? { quotationId: filter.quotationId } : {}),
    ...(filter.clientId ? { quotation: { clientId: filter.clientId } } : {}),
    ...(q
      ? {
          OR: [
            { lineLabel: { contains: q } },
            { problem: { contains: q } },
            { quotation: { clientName: { contains: q } } },
            { quotation: { orderCode: { contains: q } } },
          ],
        }
      : {}),
  };
  const rows = await client.warrantyCase.findMany({ where, include: caseInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 });
  return rows.map(presentCase);
}
