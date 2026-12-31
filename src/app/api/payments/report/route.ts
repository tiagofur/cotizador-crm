/* Reporte de cobros por periodo y cliente, con las fechas reales de cada movimiento.
   GET /api/payments/report?from=yyyy-MM-dd&to=yyyy-MM-dd&clientId=…&format=xlsx
   Sin format devuelve JSON. Ver docs/COBROS.md. */
import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server/auth';
import { PAYMENT_METHOD_LABELS, buildPaymentReport, type PaymentMethod } from '@/lib/payments';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  const from = sp.get('from');
  const to = sp.get('to');
  const clientId = sp.get('clientId') || null;
  const format = sp.get('format');

  for (const [label, v] of [['inicial', from], ['final', to]] as const) {
    if (v && (!DAY.test(v) || Number.isNaN(new Date(`${v}T12:00:00Z`).getTime()) || new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) !== v)) {
      return NextResponse.json({ error: `La fecha ${label} no es válida (usa aaaa-mm-dd)` }, { status: 400 });
    }
  }
  if (from && to && from > to) return NextResponse.json({ error: 'La fecha inicial no puede ser posterior a la final' }, { status: 400 });
  if (format && format !== 'xlsx') return NextResponse.json({ error: 'Formato no soportado' }, { status: 400 });

  // Los días son días UTC completos: las fechas sin hora se guardan a mediodía UTC
  const paidAt = {
    ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
    ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
  };
  const rows = await db.payment.findMany({
    where: { ...(from || to ? { paidAt } : {}), ...(clientId ? { quotation: { clientId } } : {}) },
    include: {
      quotation: {
        select: {
          folio: true,
          orderCode: true,
          source: true,
          clientId: true,
          clientName: true,
          client: { select: { name: true, company: true } },
        },
      },
    },
    orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }],
  });
  const movements = rows.map((p) => {
    const payerName =
      p.quotation.source === 'DISTRIBUIDOR' && p.quotation.client
        ? (p.quotation.client.company || p.quotation.client.name)
        : p.quotation.clientName;
    return {
      id: p.id,
      kind: p.kind,
      amount: p.amount,
      method: p.method,
      paidAt: p.paidAt.toISOString(),
      reference: p.reference,
      note: p.note,
      reason: p.reason,
      createdByName: p.createdByName,
      quotationId: p.quotationId,
      folio: p.quotation.folio,
      orderCode: p.quotation.orderCode,
      clientId: p.quotation.clientId,
      clientName: payerName,
    };
  });
  const report = buildPaymentReport(movements);
  const filters = { from, to, clientId };

  if (format === 'xlsx') {
    const wb = XLSX.utils.book_new();
    const resumen: (string | number)[][] = [
      ['REPORTE DE COBROS'],
      ['Periodo', `${from ?? 'inicio'} a ${to ?? 'hoy'}`],
      ['Cliente', clientId ? (movements[0]?.clientName ?? clientId) : 'Todos'],
      ['Nota', 'Cada movimiento cuenta en la fecha en que ocurrió; una reversa resta en su propia fecha'],
      [],
      ['', 'Cobrado', 'Revertido', 'Neto', 'Movimientos'],
      ['TOTAL', report.totals.collected, report.totals.reversed, report.totals.net, report.totals.count],
      [],
      ['POR MEDIO DE PAGO'],
      ['Medio', 'Cobrado', 'Revertido', 'Neto', 'Movimientos'],
      ...report.byMethod.map((m) => [PAYMENT_METHOD_LABELS[m.method], m.collected, m.reversed, m.net, m.count]),
      [],
      ['POR CLIENTE'],
      ['Cliente', 'Cobrado', 'Revertido', 'Neto', 'Movimientos'],
      ...report.byClient.map((c) => [c.clientName, c.collected, c.reversed, c.net, c.count]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumen), 'RESUMEN');
    const detalle: (string | number)[][] = [
      ['Fecha', 'Pedido', 'Folio', 'Cliente', 'Tipo', 'Medio', 'Referencia', 'Importe', 'Motivo / nota', 'Capturó'],
      ...movements.map((m) => [
        m.paidAt.slice(0, 10),
        m.orderCode ?? '',
        m.folio,
        m.clientName,
        m.kind === 'REVERSA' ? 'Reversa' : 'Cobro',
        PAYMENT_METHOD_LABELS[m.method as PaymentMethod] ?? m.method,
        m.reference ?? '',
        m.kind === 'REVERSA' ? -m.amount : m.amount,
        m.reason ?? m.note ?? '',
        m.createdByName ?? '',
      ]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detalle), 'MOVIMIENTOS');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="cobros-${from ?? 'inicio'}_${to ?? 'hoy'}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  return NextResponse.json({ filters, ...report, movements });
}
