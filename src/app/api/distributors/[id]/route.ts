import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { distributorFunnel } from '@/lib/distributors';
import { finishNames, getDistributorDetail, toInternalProject } from '@/lib/server/distributors';
import { serializeClient } from '@/lib/server/crm';

type Params = { params: Promise<{ id: string }> };

/** Ficha de un distribuidor: sus datos del CRM, su usuario del portal, todos sus proyectos
 *  (incluso los que aún no se venden) y el embudo de conversión. */
export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const detail = await getDistributorDetail(id);
  if (!detail) return NextResponse.json({ error: 'Distribuidor no encontrado' }, { status: 404 });
  const names = await finishNames();
  const projects = detail.projects.map((q) => toInternalProject(q, names));
  return NextResponse.json({
    client: serializeClient(detail.client),
    portalUser: detail.client.portalUser,
    projects,
    funnel: distributorFunnel(detail.projects),
    porAprobar: projects.filter((p) => p.status === 'POR_APROBAR').length,
  });
}
