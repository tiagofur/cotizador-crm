import { NextRequest, NextResponse } from 'next/server';
import { isReportPeriod, type ReportPeriod } from '@/lib/reports';
import { buildExecutiveReport, exportExecutiveReportXlsx } from '@/lib/server/reports';
import { requireInternalActor } from '@/lib/server/tasks/http';
import { todayIsoDate } from '@/lib/tasks';

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  const rawPeriod = req.nextUrl.searchParams.get('period') ?? 'month';
  if (!isReportPeriod(rawPeriod)) {
    return NextResponse.json(
      { error: 'Periodo inválido (usa month, quarter, year o all)' },
      { status: 400 }
    );
  }

  const report = await buildExecutiveReport({
    period: rawPeriod as ReportPeriod,
    showCosts: auth.user.role === 'ADMIN',
  });
  const bytes = exportExecutiveReportXlsx(report);
  const filename = `reporte-ejecutivo-${rawPeriod}-${todayIsoDate()}.xlsx`;

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
