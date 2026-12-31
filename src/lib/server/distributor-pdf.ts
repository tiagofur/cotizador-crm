/* PDF del portal de distribuidores: la cotización que el distribuidor le entrega a su
   cliente. Sale a nombre del distribuidor y solo muestra el precio que él le da: nunca
   costos, factor de la fábrica ni precio distribuidor. Dos documentos:
   - completa: lista de muebles, acabado, cubierta y totales
   - resumida: datos del cliente, acabados y valores, sin la lista de muebles */
import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import { PDF_BRAND as BRAND, drawPdfFooter, pdfDate, pdfLogoPath, pdfMoney as money } from '@/lib/server/pdf-brand';

export type DistributorPdfMode = 'full' | 'summary';

export interface DistributorQuotePdfData {
  issuer: { name: string; phone: string | null; email: string | null; address: string | null };
  customer: {
    name: string;
    company: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    city: string | null;
  };
  project: { folio: string; title: string | null; notes: string | null; date: Date };
  finish: { name: string; bodyMaterial: string | null; frontMaterial: string | null };
  countertop: { name: string; ml: number; amount: number } | null;
  items: {
    qty: number;
    code: string;
    name: string;
    width: number;
    height: number;
    depth: number;
    unitPrice: number;
    total: number;
  }[];
  totals: { furniture: number; ivaRate: number; iva: number; total: number };
  mode: DistributorPdfMode;
}

const left = 40;
const right = 555.28;
const pageWidth = right - left;

function drawHeader(doc: PDFKit.PDFDocument, data: DistributorQuotePdfData) {
  const bandH = 86;
  doc.rect(0, 0, 612, bandH).fill(BRAND.green);
  doc.rect(0, bandH, 612, 2.5).fill(BRAND.gold);

  let textX = left;
  const logo = pdfLogoPath();
  if (fs.existsSync(logo)) {
    try {
      doc.image(logo, left, 14, { height: 56 });
      textX = left + 70;
    } catch {
      /* si falla la imagen, el texto ocupa su lugar */
    }
  }
  const textW = right - 190 - textX;
  doc.font('Helvetica-Bold').fontSize(17).fillColor('#faf7ef')
    .text(data.issuer.name, textX, 20, { width: textW, height: 20, lineBreak: false, ellipsis: true });
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(BRAND.gold)
    .text('COTIZACIÓN DE PROYECTO', textX, 44, { lineBreak: false });
  const contact = [data.issuer.phone, data.issuer.email].filter(Boolean).join('  ·  ');
  doc.font('Helvetica').fontSize(7.2).fillColor('#dce8de')
    .text(contact, textX, 58, { width: textW, height: 14, ellipsis: true, lineBreak: false });

  doc.font('Helvetica-Bold').fontSize(13).fillColor(BRAND.gold)
    .text('COTIZACIÓN', right - 160, 18, { width: 160, align: 'right', lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#faf7ef')
    .text(data.project.folio, right - 160, 36, { width: 160, align: 'right', lineBreak: false });
  doc.font('Helvetica').fontSize(8.5).fillColor('#dce8de')
    .text(pdfDate(data.project.date), right - 160, 52, { width: 160, align: 'right', lineBreak: false });
  return bandH + 18;
}

function drawCustomer(doc: PDFKit.PDFDocument, data: DistributorQuotePdfData, y: number) {
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#78716c').text('CLIENTE', left, y);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#1c1917')
    .text(data.customer.name, left, y + 13, { width: 290, lineBreak: false, ellipsis: true, height: 12 });
  let cy = y + 27;
  if (data.customer.company) {
    doc.font('Helvetica-Oblique').fontSize(9).fillColor('#57534e')
      .text(data.customer.company, left, cy, { width: 290, lineBreak: false, ellipsis: true, height: 11 });
    cy += 12;
  }
  const contact = [data.customer.phone, data.customer.email].filter(Boolean).join('  ·  ');
  if (contact) {
    doc.font('Helvetica').fontSize(8.5).fillColor('#78716c')
      .text(contact, left, cy, { width: 290, lineBreak: false, ellipsis: true, height: 10 });
    cy += 11;
  }
  const address = [data.customer.address, data.customer.city].filter(Boolean).join(', ');
  if (address) {
    doc.font('Helvetica').fontSize(8.5).fillColor('#78716c')
      .text(address, left, cy, { width: 290, lineBreak: false, ellipsis: true, height: 10 });
    cy += 11;
  }

  const metaX = right - 220;
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#78716c').text('PROYECTO', metaX, y);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#1c1917')
    .text(data.project.title?.trim() || 'Proyecto de muebles', metaX, y + 13, { width: 220, lineBreak: false, ellipsis: true, height: 12 });
  return Math.max(cy, y + 28);
}

/** Acabados: el bloque central de la cotización resumida */
function drawFinishes(doc: PDFKit.PDFDocument, data: DistributorQuotePdfData, y: number) {
  const units = data.items.reduce((a, it) => a + it.qty, 0);
  const rows: [string, string][] = [
    ['Acabado', data.finish.name],
    ['Cuerpo', data.finish.bodyMaterial || '—'],
    ['Frentes', data.finish.frontMaterial || '—'],
    [
      'Cubierta',
      data.countertop ? `${data.countertop.name} · ${data.countertop.ml.toFixed(2)} m` : 'Sin cubierta',
    ],
    ['Muebles', `${units} ${units === 1 ? 'pieza' : 'piezas'} en ${data.items.length} ${data.items.length === 1 ? 'línea' : 'líneas'}`],
  ];
  const rowH = 15;
  // Renglones en dos columnas: etiqueta y valor a la izquierda, el siguiente a la derecha
  const boxH = 28 + Math.ceil(rows.length / 2) * rowH + 6;
  doc.roundedRect(left, y, pageWidth, boxH, 6).fill('#faf7ef');
  doc.roundedRect(left, y, pageWidth, boxH, 6).lineWidth(0.75).strokeColor('#e6d8b8').stroke();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(BRAND.goldDark).text('ACABADOS', left + 12, y + 9);
  let ry = y + 28;
  const colW = pageWidth / 2;
  rows.forEach(([label, value], i) => {
    if (i > 0) {
      doc.moveTo(left + 12, ry - 4).lineTo(right - 12, ry - 4).lineWidth(0.4).strokeColor('#e6d8b8').stroke();
    }
    const x = left + 12 + (i % 2) * colW;
    doc.font('Helvetica').fontSize(8).fillColor('#78716c').text(label, x, ry, { width: 60, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#1c1917')
      .text(value, x + 62, ry - 1, { width: colW - 80, height: 11, lineBreak: false, ellipsis: true });
    if (i % 2 === 1) ry += rowH;
  });
  return y + boxH + 12;
}

function drawItemsTable(doc: PDFKit.PDFDocument, data: DistributorQuotePdfData, y: number) {
  const colQty = 38;
  const colCode = 78;
  const colDims = 92;
  const colUnit = 66;
  const colTotal = 76;
  const colDesc = pageWidth - colQty - colCode - colDims - colUnit - colTotal;
  const rowH = 26;
  const headerH = 20;

  const drawTableHeader = (at: number) => {
    doc.rect(left, at, pageWidth, headerH).fill(BRAND.green);
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#f3ecdb');
    let x = left + 6;
    doc.text('CANT.', x, at + 6, { width: colQty - 8, align: 'center' });
    x += colQty;
    doc.text('CÓDIGO', x, at + 6, { width: colCode - 8 });
    x += colCode;
    doc.text('MUEBLE', x, at + 6, { width: colDesc - 8 });
    x += colDesc;
    doc.text('DIMENSIONES (mm)', x, at + 6, { width: colDims - 4 });
    x += colDims;
    doc.text('P. UNIT.', x, at + 6, { width: colUnit - 4, align: 'right' });
    x += colUnit;
    doc.text('TOTAL', x, at + 6, { width: colTotal - 4, align: 'right' });
    return at + headerH;
  };

  y = drawTableHeader(y);
  let zebra = false;
  for (const it of data.items) {
    if (it.qty <= 0) continue;
    if (y + rowH > 720) {
      doc.addPage();
      y = drawTableHeader(50);
    }
    doc.rect(left, y, pageWidth, rowH).fill(zebra ? '#faf7ef' : '#ffffff');
    doc.rect(left, y, pageWidth, 0.5).fill('#e6d8b8');
    zebra = !zebra;
    let x = left + 6;
    doc.font('Helvetica').fontSize(8.5).fillColor('#1c1917');
    doc.text(String(it.qty), x, y + 9, { width: colQty - 8, align: 'center' });
    x += colQty;
    doc.font('Helvetica').fontSize(7.5).fillColor('#57534e').text(it.code, x, y + 9, { width: colCode - 8, lineBreak: false });
    x += colCode;
    doc.font('Helvetica').fontSize(8.5).fillColor('#1c1917')
      .text(it.name, x, y + 9, { width: colDesc - 10, height: rowH - 4, ellipsis: true, lineBreak: false });
    x += colDesc;
    doc.font('Helvetica').fontSize(7.5).fillColor('#57534e')
      .text(`${it.width} × ${it.height} × ${it.depth}`, x, y + 9, { width: colDims - 4, lineBreak: false });
    x += colDims;
    doc.font('Helvetica').fontSize(8.5).fillColor('#1c1917')
      .text(money(it.unitPrice), x, y + 9, { width: colUnit - 4, align: 'right', lineBreak: false });
    x += colUnit;
    doc.font('Helvetica-Bold').fontSize(8.5)
      .text(money(it.total), x, y + 9, { width: colTotal - 4, align: 'right', lineBreak: false });
    y += rowH;
  }
  return y;
}

function drawTotals(doc: PDFKit.PDFDocument, data: DistributorQuotePdfData, y: number) {
  const blockW = 230;
  const bx = right - blockW;
  const row = (label: string, value: string) => {
    doc.font('Helvetica').fontSize(9).fillColor('#44403c').text(label, bx, y, { width: blockW - 80, align: 'left' });
    doc.font('Helvetica').fontSize(9).fillColor('#1c1917').text(value, bx, y, { width: blockW, align: 'right' });
    y += 15;
  };
  row('Muebles', money(data.totals.furniture));
  if (data.countertop && data.countertop.amount > 0) row('Cubierta', money(data.countertop.amount));
  row('Subtotal', money(data.totals.total - data.totals.iva));
  row(`IVA (${(data.totals.ivaRate * 100).toFixed(0)}%)`, money(data.totals.iva));
  doc.rect(bx - 8, y - 2, blockW + 8, 24).fill(BRAND.gold);
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#ffffff').text('TOTAL', bx, y + 4, { width: blockW - 90 });
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#ffffff').text(money(data.totals.total), bx, y + 4, { width: blockW, align: 'right' });
  return y + 34;
}

function drawNotes(doc: PDFKit.PDFDocument, notes: string | null, y: number) {
  if (!notes?.trim()) return;
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(BRAND.goldDark).text('NOTAS', left, y);
  doc.font('Helvetica').fontSize(8.5).fillColor('#44403c')
    .text(notes.trim(), left, y + 13, { width: pageWidth, height: 72, ellipsis: true });
}

/** Genera el PDF y lo devuelve como buffer */
export async function buildDistributorQuotePdf(data: DistributorQuotePdfData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    info: { Title: `Cotización ${data.project.folio}`, Author: data.issuer.name },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  // En las hojas siguientes (tablas largas) se repite el pie
  doc.on('pageAdded', () => drawPdfFooter(doc, data.issuer));

  let y = drawHeader(doc, data);
  y = drawCustomer(doc, data, y) + 6;
  doc.moveTo(left, y).lineTo(right, y).lineWidth(0.75).strokeColor('#e6d8b8').stroke();
  y += 14;
  y = drawFinishes(doc, data, y);

  if (data.mode === 'full') {
    y = drawItemsTable(doc, data, y);
  }
  if (y + 130 > 720) {
    doc.addPage();
    y = 50;
  }
  y = drawTotals(doc, data, y + 10);
  if (y < 690) drawNotes(doc, data.project.notes, y + 6);

  drawPdfFooter(doc, data.issuer);
  doc.end();
  return done;
}
