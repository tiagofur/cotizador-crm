import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { customerLine, customerTotals } from '@/lib/distributors';
import { distributorGuard, findOwnedProject, finishNames, getDistributor } from '@/lib/server/distributors';
import { buildDistributorQuotePdf } from '@/lib/server/distributor-pdf';

type Params = { params: Promise<{ id: string }> };

/** Cotización para el cliente final, a nombre del distribuidor y a su precio.
 *  ?mode=full (default) lista los muebles; ?mode=summary solo acabados y valores. */
export async function GET(req: NextRequest, { params }: Params) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const { id } = await params;
  const mode = new URL(req.url).searchParams.get('mode') === 'summary' ? 'summary' : 'full';

  const q = await findOwnedProject(g.distributorId, id);
  if (!q) return NextResponse.json({ error: 'Proyecto no encontrado' }, { status: 404 });
  const [distributor, names, profile] = await Promise.all([
    getDistributor(g.distributorId),
    finishNames(),
    db.finishProfile.findUnique({ where: { id: q.finish }, include: { bodyMaterial: true, frontMaterial: true } }),
  ]);
  if (!distributor) {
    return NextResponse.json({ error: 'Tu cuenta ya no pertenece a un distribuidor' }, { status: 403 });
  }

  const markup = q.customerMarkup;
  const listSubtotal = q.furnitureSale + q.countertopSale;
  const priced = customerTotals(q.items, q.countertopSale, listSubtotal, q.ivaAmount, markup);
  const buffer = await buildDistributorQuotePdf({
    mode,
    issuer: {
      name: distributor.company?.trim() || distributor.name,
      phone: distributor.phone,
      email: distributor.email,
      address: distributor.address,
    },
    customer: {
      name: q.endCustomer?.name ?? q.clientName,
      company: q.endCustomer?.company ?? null,
      phone: q.endCustomer?.phone ?? q.clientPhone,
      email: q.endCustomer?.email ?? q.clientEmail,
      address: q.endCustomer?.address ?? null,
      city: q.endCustomer?.city ?? null,
    },
    project: { folio: q.folio, title: q.title, notes: q.notes, date: q.updatedAt },
    finish: {
      name: names.get(q.finish) ?? q.finish,
      bodyMaterial: profile?.bodyMaterial?.name ?? null,
      frontMaterial: profile?.frontMaterial?.name ?? null,
    },
    countertop:
      q.countertopMaterial && q.countertopMl > 0
        ? { name: q.countertopMaterial.name, ml: q.countertopMl, amount: priced.countertop }
        : null,
    items: q.items
      .filter((it) => it.qty > 0)
      .map((it) => ({
        qty: it.qty,
        code: it.code,
        name: it.name,
        width: it.width,
        height: it.height,
        depth: it.depth,
        unitPrice: customerLine(it.unitPrice, it.qty, markup).unit,
        total: customerLine(it.unitPrice, it.qty, markup).total,
      })),
    totals: {
      furniture: priced.furniture,
      ivaRate: listSubtotal > 0 ? q.ivaAmount / listSubtotal : 0.16,
      iva: priced.customerIva,
      total: priced.customerTotal,
    },
  });

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${q.folio}-cotizacion-${mode === 'summary' ? 'resumida' : 'completa'}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
