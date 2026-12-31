import { NextRequest, NextResponse } from 'next/server';
import { verifyPdfToken } from '@/lib/server/mcp/oauth';
import { renderQuotationPdf } from '@/lib/server/quotation-pdf';

type Params = { params: Promise<{ token: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { token } = await params;
  const verified = verifyPdfToken(token);
  if (!verified) {
    return NextResponse.json(
      { error: 'Enlace de PDF inválido o expirado' },
      { status: 401 }
    );
  }

  const result = await renderQuotationPdf({
    id: verified.quotationId,
    showPrices: true,
  });
  if ('error' in result) {
    return NextResponse.json(
      { error: result.error, ...(result.code ? { code: result.code } : {}) },
      { status: result.status }
    );
  }

  return new NextResponse(new Uint8Array(result.buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${result.filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
