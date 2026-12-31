/* Genera la cotización en PDF (con o sin precios) */
import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { renderQuotationPdf } from '@/lib/server/quotation-pdf';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const showPrices = new URL(req.url).searchParams.get('prices') !== '0';

  const result = await renderQuotationPdf({ id, showPrices });
  if ('error' in result) {
    return NextResponse.json(
      { error: result.error, ...(result.code ? { code: result.code } : {}) },
      { status: result.status }
    );
  }

  return new NextResponse(new Uint8Array(result.buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${result.filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
