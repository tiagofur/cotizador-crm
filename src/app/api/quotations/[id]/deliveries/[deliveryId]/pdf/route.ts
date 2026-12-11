/* Documento de entrega (PDF): pedido y revisión, quién recibe, lo entregado en este documento y lo
   pendiente del pedido a la fecha. No lleva precios ni costos. Ver docs/ENTREGAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import PDFDocument from 'pdfkit';
import fs from 'fs';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server/auth';
import { getSettings } from '@/lib/server/queries';
import { progressFor } from '@/lib/server/deliveries';
import { DELIVERY_MODE_LABELS, DELIVERY_STATUS_LABELS, type DeliveryMode } from '@/lib/deliveries';
import { PDF_BRAND as BRAND, drawPdfFooter, pdfDate, pdfLogoPath } from '@/lib/server/pdf-brand';

type Params = { params: Promise<{ id: string; deliveryId: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, deliveryId } = await params;
  const delivery = await db.delivery.findFirst({
    where: { id: deliveryId, quotationId: id },
    include: { lines: { orderBy: { label: 'asc' } }, adjusts: { select: { deliveredAt: true } } },
  });
  if (!delivery) return NextResponse.json({ error: 'Entrega no encontrada' }, { status: 404 });
  const q = await db.quotation.findUniqueOrThrow({
    where: { id },
    select: { folio: true, orderCode: true, rev: true, clientName: true, title: true },
  });
  const settings = await getSettings();
  const progress = await progressFor(id);
  const isAdjustment = delivery.kind === 'AJUSTE';

  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Entrega ${q.orderCode ?? q.folio}`, Author: settings.companyName } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const left = 40;
  const right = 555.28;
  const pageWidth = right - left;

  /* ---------- Encabezado ---------- */
  doc.rect(0, 0, 612, 86).fill(BRAND.green);
  doc.rect(0, 86, 612, 2.5).fill(BRAND.gold);
  let textX = left;
  const logo = pdfLogoPath();
  if (fs.existsSync(logo)) {
    try {
      doc.image(logo, left, 14, { height: 56 });
      textX = left + 70;
    } catch {
      /* sin logo, el texto ocupa su lugar */
    }
  }
  doc.font('Helvetica-Bold').fontSize(19).fillColor('#faf7ef').text(settings.companyName || 'Nahú Cocinas', textX, 22, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(9).fillColor(BRAND.gold)
    .text(isAdjustment ? 'AJUSTE DE ENTREGA' : 'CONSTANCIA DE ENTREGA', textX, 48, { lineBreak: false });
  doc.font('Helvetica').fontSize(8.5).fillColor('#e6d8b8').text(`Pedido ${q.orderCode ?? q.folio}  ·  Revisión ${delivery.orderRev}`, textX, 62, { lineBreak: false });

  /* ---------- Datos de la entrega ---------- */
  let y = 108;
  const field = (label: string, value: string, x: number, w: number, yy: number) => {
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#78716c').text(label.toUpperCase(), x, yy, { width: w, lineBreak: false });
    doc.font('Helvetica').fontSize(10).fillColor(BRAND.ink).text(value || '—', x, yy + 11, { width: w, height: 26, ellipsis: true });
  };
  const mid = left + pageWidth / 2;
  field('Cliente', q.clientName, left, pageWidth / 2 - 10, y);
  field('Fecha', pdfDate(delivery.deliveredAt), mid, pageWidth / 2, y);
  y += 40;
  field('Recibe', delivery.receiverName ?? '', left, pageWidth / 2 - 10, y);
  field('Modalidad', DELIVERY_MODE_LABELS[delivery.mode as DeliveryMode] ?? delivery.mode, mid, pageWidth / 2, y);
  y += 40;
  if (delivery.mode === 'DOMICILIO') {
    field('Dirección', delivery.address ?? '', left, pageWidth - 10, y);
    y += 40;
  }
  if (delivery.installation) {
    field('Instalación', 'Incluida en esta entrega', left, pageWidth / 2 - 10, y);
    y += 40;
  }
  if (isAdjustment) {
    field('Motivo del ajuste', delivery.reason ?? '', left, pageWidth - 10, y);
    y += 40;
    doc.font('Helvetica').fontSize(8).fillColor(BRAND.gray)
      .text('Este documento anula la entrega anterior: lo que aparece abajo vuelve a quedar pendiente.', left, y - 6, { width: pageWidth });
    y += 14;
  }
  if (delivery.notes) {
    field('Observaciones', delivery.notes, left, pageWidth - 10, y);
    y += 40;
  }
  doc.moveTo(left, y).lineTo(right, y).lineWidth(0.75).strokeColor('#e6d8b8').stroke();
  y += 12;

  /* ---------- Tablas ---------- */
  const rowH = 20;
  const ensure = (h: number) => {
    if (y + h > 740) {
      doc.addPage();
      y = 50;
    }
  };
  const header = (cols: { text: string; w: number; align?: 'left' | 'right' | 'center' }[]) => {
    ensure(rowH + 20);
    doc.rect(left, y, pageWidth, 18).fill(BRAND.green);
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#f3ecdb');
    let x = left + 6;
    for (const c of cols) {
      doc.text(c.text, x, y + 5, { width: c.w - 8, align: c.align ?? 'left', lineBreak: false });
      x += c.w;
    }
    y += 18;
  };
  const row = (cells: { text: string; w: number; align?: 'left' | 'right' | 'center'; bold?: boolean }[], zebra: boolean) => {
    ensure(rowH);
    doc.rect(left, y, pageWidth, rowH).fill(zebra ? '#faf7ef' : '#ffffff');
    let x = left + 6;
    for (const c of cells) {
      doc.font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(BRAND.ink)
        .text(c.text, x, y + 6, { width: c.w - 8, align: c.align ?? 'left', lineBreak: false, ellipsis: true, height: 10 });
      x += c.w;
    }
    y += rowH;
  };

  doc.font('Helvetica-Bold').fontSize(10).fillColor(BRAND.greenDark).text(isAdjustment ? 'Anulado en este ajuste' : 'Entregado en este documento', left, y);
  y += 16;
  const qtyW = 70;
  header([{ text: 'DESCRIPCIÓN', w: pageWidth - qtyW }, { text: 'CANTIDAD', w: qtyW, align: 'right' }]);
  delivery.lines.forEach((l, i) => row([{ text: l.label, w: pageWidth - qtyW }, { text: String(l.qty), w: qtyW, align: 'right', bold: true }], i % 2 === 1));
  y += 18;

  ensure(60);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(BRAND.greenDark)
    .text(`Estado del pedido a la fecha · ${DELIVERY_STATUS_LABELS[progress.status]}`, left, y);
  y += 16;
  const colW = 64;
  const descW = pageWidth - colW * 3;
  header([
    { text: 'DESCRIPCIÓN', w: descW },
    { text: 'PEDIDO', w: colW, align: 'right' },
    { text: 'ENTREGADO', w: colW, align: 'right' },
    { text: 'PENDIENTE', w: colW, align: 'right' },
  ]);
  progress.lines.forEach((l, i) =>
    row(
      [
        { text: l.label, w: descW },
        { text: String(l.ordered), w: colW, align: 'right' },
        { text: String(Math.min(l.delivered, l.ordered)), w: colW, align: 'right' },
        { text: String(l.pending), w: colW, align: 'right', bold: l.pending > 0 },
      ],
      i % 2 === 1
    )
  );
  y += 10;
  doc.font('Helvetica').fontSize(7.5).fillColor(BRAND.gray)
    .text('El estado se calcula con las entregas registradas hasta hoy; no refleja pagos ni garantías.', left, y, { width: pageWidth });

  // El documento de entrega no lleva precios: sin la leyenda «Precios en pesos mexicanos»
  drawPdfFooter(doc, { name: settings.companyName, phone: settings.companyPhone, email: settings.companyEmail, address: settings.companyAddress }, '');
  doc.end();
  const buffer = await done;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${q.orderCode ?? q.folio}-${isAdjustment ? 'ajuste-entrega' : 'entrega'}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
