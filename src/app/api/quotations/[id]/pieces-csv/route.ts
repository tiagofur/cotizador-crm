/* Descarga el listado de piezas de una cotización o pedido de maquila en CSV */
import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { buildMaquilaPiecesCsv } from '@/lib/maquila-csv';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;

  const q = await db.quotation.findUnique({
    where: { id },
    select: {
      folio: true,
      kind: true,
      maquilaPieces: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        include: {
          material: {
            select: { name: true, thickness: true },
          },
        },
      },
    },
  });
  if (!q) return NextResponse.json({ error: 'Documento no encontrado' }, { status: 404 });
  if (q.kind !== 'MAQUILA' || !q.maquilaPieces.length) {
    return NextResponse.json({ error: 'Este documento no tiene listado de piezas de maquila' }, { status: 400 });
  }

  const csv = buildMaquilaPiecesCsv(
    q.maquilaPieces.map((p) => ({
      name: p.name,
      qty: p.qty,
      length: p.length,
      width: p.width,
      materialName: p.material?.name ?? '',
      thickness: p.material?.thickness ?? '',
      grain: p.grain,
      bandL1: p.bandL1,
      bandL2: p.bandL2,
      bandA1: p.bandA1,
      bandA2: p.bandA2,
      notes: p.notes ?? '',
    }))
  );

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${q.folio}-piezas.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
