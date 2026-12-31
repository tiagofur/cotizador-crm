/* PDF de taller del plan de corte optimizado: carátula de requisición de
 * almacén + un plano por tablero con secuencia de corte. Sin precios. */
import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import PDFDocument from 'pdfkit';
import { db } from '@/lib/db';
import { getSettings } from '@/lib/server/queries';
import {
  buildCutInputRows,
  fingerprintRows,
  generateCutPlan,
  getMuebleHardware,
  persistAppliedCutPlan,
  type CutPlanHardwareItem,
} from '@/lib/server/cut-plans';
import type { CutPlanConfig, CutPlanResult, CutSheet } from '@/lib/optimizer';

type Params = { params: Promise<{ id: string }> };

const BRAND = {
  green: '#2f5d46',
  gold: '#b89858',
  cream: '#f3ecdb',
  ink: '#26241f',
  gray: '#5d5748',
  lightGray: '#d6d3d1',
  band: '#1e40af', // cantos
  remnant: '#16a34a', // retazos útiles
  firstCut: '#ea580c',
} as const;

function fmtDate(d: Date): string {
  return d.toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' });
}

const PHASE_LABEL: Record<number, string> = { 1: 'Refilado', 2: 'Longitudinal', 3: 'Transversal' };
const PHASE_COLOR: Record<number, string> = { 1: BRAND.gold, 2: BRAND.green, 3: BRAND.gray };

/** Trunca conservando la cola: el tipo de pieza va al final del nombre */
function clipTail(text: string, maxWidth: number, fontSize: number): string {
  const maxChars = Math.floor(maxWidth / (fontSize * 0.62));
  if (maxChars <= 1) return '';
  return text.length > maxChars ? `…${text.slice(text.length - maxChars + 1)}` : text;
}

/** Trunca conservando el inicio: en nombres planos (maquila) lo que identifica va primero */
function clipHead(text: string, maxWidth: number, fontSize: number): string {
  const maxChars = Math.floor(maxWidth / (fontSize * 0.62));
  if (maxChars <= 1) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** Etiqueta de pieza: si el "código · tipo" no cabe, prioriza el tipo de pieza */
function pieceLabel(index: number, name: string, maxWidth: number, fontSize: number): string {
  const full = `${index}. ${name}`;
  if (full.length * fontSize * 0.62 <= maxWidth) return full;
  const type = name.includes(' · ') ? name.split(' · ').pop()! : null;
  const candidate = type ? `${index}. ${type}` : full;
  if (candidate.length * fontSize * 0.62 <= maxWidth) return candidate;
  return type ? clipTail(candidate, maxWidth, fontSize) : clipHead(candidate, maxWidth, fontSize);
}

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const M = 32;

function headerBand(doc: PDFKit.PDFDocument, company: string, folio: string, orderCode: string | null, planVersion: number, date: Date) {
  const bandH = 56;
  doc.rect(0, 0, PAGE_W, bandH).fill(BRAND.green);
  doc.rect(0, bandH, PAGE_W, 2.5).fill(BRAND.gold);
  doc.font('Helvetica-Bold').fontSize(15).fillColor('#faf7ef')
    .text(`${company || 'Nahú Cocinas'} · PLAN DE CORTE`, M, 15, { lineBreak: false });
  doc.font('Helvetica').fontSize(7.5).fillColor('#dce8de')
    .text('REQUISICIÓN DE ALMACÉN Y DESPIECE POR TABLERO · HOJA DE TALLER SIN PRECIOS', M, 36, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(12).fillColor(BRAND.gold)
    .text(folio, PAGE_W - M - 240, 13, { width: 240, align: 'right', lineBreak: false });
  doc.font('Helvetica').fontSize(8).fillColor('#dce8de')
    .text(`Plan v${planVersion} · ${fmtDate(date)}${orderCode ? ` · PEDIDO ${orderCode}` : ''}`, PAGE_W - M - 240, 31, { width: 240, align: 'right', lineBreak: false });
}

function kpiCard(doc: PDFKit.PDFDocument, x: number, y: number, w: number, label: string, value: string) {
  const h = 44;
  doc.roundedRect(x, y, w, h, 4).fillAndStroke(BRAND.cream, '#e6d8b8');
  doc.font('Helvetica-Bold').fontSize(6.5).fillColor(BRAND.gray).text(label.toUpperCase(), x + 8, y + 7, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(14).fillColor(BRAND.ink).text(value, x + 8, y + 18, { lineBreak: false, ellipsis: true, width: w - 16 });
}

/** Carátula: KPIs, requisición por material, parámetros de corte y piezas excluidas */
function renderCover(doc: PDFKit.PDFDocument, data: {
  clientName: string; title: string | null; kindLabel: string;
  config: CutPlanConfig; result: CutPlanResult; planVersion: number; generatedAt: Date;
}) {
  const pageW = PAGE_W - M * 2;
  let y = 74;

  doc.font('Helvetica-Bold').fontSize(9).fillColor(BRAND.gray).text('CLIENTE', M, y, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(11).fillColor(BRAND.ink).text(data.clientName || 'Público General', M, y + 12, { lineBreak: false });
  const sub: string[] = [data.kindLabel];
  if (data.title) sub.push(data.title);
  doc.font('Helvetica').fontSize(8).fillColor(BRAND.gray).text(sub.join('  ·  '), M, y + 27, { lineBreak: false });

  doc.font('Helvetica-Bold').fontSize(9).fillColor(BRAND.gray)
    .text(`PLAN DE CORTE 2D · GUILLOTINA`, PAGE_W - M - 260, y, { width: 260, align: 'right', lineBreak: false });
  doc.font('Helvetica').fontSize(8).fillColor(BRAND.gray)
    .text(`Versión ${data.planVersion} · generada el ${fmtDate(data.generatedAt)}`, PAGE_W - M - 260, y + 12, { width: 260, align: 'right', lineBreak: false });
  y += 44;

  /* KPIs */
  const t = data.result.totals;
  const gap = 10;
  const cardW = (pageW - gap * 4) / 5;
  kpiCard(doc, M, y, cardW, 'Tableros completos', String(t.sheets));
  kpiCard(doc, M + (cardW + gap), y, cardW, 'Piezas', String(t.pieces));
  kpiCard(doc, M + (cardW + gap) * 2, y, cardW, 'Pasadas de sierra', String(t.passes));
  kpiCard(doc, M + (cardW + gap) * 3, y, cardW, 'Merma', `${t.wastePercent.toFixed(1)}%`);
  kpiCard(doc, M + (cardW + gap) * 4, y, cardW, 'Retazos útiles', `${t.usableRemnantAreaM2.toFixed(2)} m²`);
  y += 58;

  /* Requisición por material */
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(BRAND.green).text('REQUISICIÓN DE TABLEROS POR MATERIAL', M, y, { lineBreak: false });
  y += 14;
  const cols = [
    { label: 'MATERIAL', w: 205 },
    { label: 'TABLEROS', w: 62 },
    { label: 'PIEZAS', w: 56 },
    { label: 'PASADAS', w: 62 },
    { label: 'M² NETOS', w: 66 },
    { label: 'APROVECH.', w: 66 },
    { label: 'RETAZOS M²', w: 72 },
    { label: 'CINTILLA ML', w: 66 },
  ];
  const totalW = cols.reduce((a, c) => a + c.w, 0);
  let x = M;
  doc.rect(M, y, totalW, 16).fill(BRAND.cream);
  for (const c of cols) {
    const align = c.w > 100 ? 'left' : 'right';
    doc.font('Helvetica-Bold').fontSize(6.8).fillColor(BRAND.gray)
      .text(c.label, align === 'left' ? x + 6 : x, y + 5, { width: align === 'left' ? c.w - 10 : c.w - 6, align, lineBreak: false });
    x += c.w;
  }
  y += 16;
  for (const s of data.result.stats) {
    const vals = [s.materialName, String(s.sheets), String(s.piecesCount), String(s.passes), s.netAreaM2.toFixed(2), `${s.yieldPercent.toFixed(1)}%`, s.usableRemnantAreaM2.toFixed(2), s.edgeBandMl.toFixed(1)];
    let vx = M;
    doc.font('Helvetica').fontSize(7.8).fillColor(BRAND.ink);
    cols.forEach((c, i) => {
      const align = c.w > 100 ? 'left' : 'right';
      doc.font(i === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(i === 0 ? 7.8 : 8).fillColor(i === 0 ? BRAND.ink : BRAND.gray)
        .text(vals[i], align === 'left' ? vx + 6 : vx, y + 4, { width: align === 'left' ? c.w - 10 : c.w - 6, align, lineBreak: false, ellipsis: true });
      vx += c.w;
    });
    y += 15;
    doc.moveTo(M, y).lineTo(M + totalW, y).lineWidth(0.4).strokeColor('#eee7d3').stroke();
  }
  // Totales
  y += 4;
  const tvals = ['TOTAL', String(t.sheets), String(t.pieces), String(t.passes), t.netAreaM2.toFixed(2), `${t.yieldPercent.toFixed(1)}%`, t.usableRemnantAreaM2.toFixed(2), ''];
  let vx = M;
  cols.forEach((c, i) => {
    const align = c.w > 100 ? 'left' : 'right';
    doc.font('Helvetica-Bold').fontSize(8).fillColor(BRAND.green)
      .text(tvals[i], align === 'left' ? vx + 6 : vx, y, { width: align === 'left' ? c.w - 10 : c.w - 6, align, lineBreak: false });
    vx += c.w;
  });
  y += 20;
  doc.moveTo(M, y).lineTo(M + totalW, y).lineWidth(1.2).strokeColor(BRAND.gold).stroke();
  y += 14;

  /* Parámetros de corte */
  const boxW = 400;
  const cfg = data.config;
  const paramLines: [string, string][] = [
    ['Disco (kerf)', `${cfg.sawKerfMm} mm`],
    ['Refilado por lado', `sup ${cfg.trim.topMm} · inf ${cfg.trim.bottomMm} · izq ${cfg.trim.leftMm} · der ${cfg.trim.rightMm} mm`],
    ['Cintilla en crudo', cfg.deductEdgeBand ? `descontada (${cfg.edgeBandThicknessMm} mm por lado con canto)` : 'no descontada (pre-fresado)'],
    ['Giro de piezas', cfg.allowRotationNoGrain ? 'libre 90° solo sin veta' : 'sin giro'],
    ['Retazo útil', `min. ${Math.max(cfg.minRemnantWidthMm, cfg.minRemnantLengthMm)} × ${Math.min(cfg.minRemnantWidthMm, cfg.minRemnantLengthMm)} mm (cualquier orientación)`],
  ];
  const boxH = 22 + paramLines.length * 12;
  doc.roundedRect(M, y, boxW, boxH, 4).fillAndStroke('#faf7ef', '#e6d8b8');
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(BRAND.gray).text('PARÁMETROS TÉCNICOS DE CORTE', M + 10, y + 8, { lineBreak: false });
  paramLines.forEach(([k, v], i) => {
    const ly = y + 22 + i * 12;
    doc.font('Helvetica').fontSize(7.5).fillColor(BRAND.gray).text(k, M + 10, ly, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(BRAND.ink).text(v, M + 120, ly, { lineBreak: false, ellipsis: true, width: boxW - 130 });
  });

  /* Piezas excluidas (issues) */
  if (data.result.issues.length) {
    const ix = M + boxW + 16;
    const iw = pageW - boxW - 16;
    let iy = y;
    doc.roundedRect(ix, iy, iw, boxH, 4).fillAndStroke('#fdf2f2', '#fecaca');
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#b91c1c').text('NO ENTRARON AL PLAN', ix + 10, iy + 8, { lineBreak: false });
    let lines = 0;
    for (const issue of data.result.issues) {
      if (lines >= paramLines.length) break;
      // El motivo va antes de la lista: si la línea se trunca, se pierde el final de la lista y no el porqué
      const motivo = issue.kind === 'NO_MATERIAL' ? 'sin material asignado' : issue.kind === 'NO_SHEET_DIMS' ? `material sin medidas de hoja` : 'no cabe en la hoja útil';
      doc.font('Helvetica').fontSize(7.2).fillColor('#7f1d1d')
        .text(`· ${issue.materialName} — ${motivo}: ${issue.pieceNames.slice(0, 3).join(', ')}${issue.pieceNames.length > 3 ? ` y ${issue.pieceNames.length - 3} más` : ''}`, ix + 10, iy + 22 + lines * 12, { lineBreak: false, ellipsis: true, width: iw - 20 });
      lines++;
    }
  }

  doc.font('Helvetica').fontSize(7).fillColor(BRAND.gray)
    .text(`Generado por ${data.kindLabel} · la secuencia de corte de cada tablero es de referencia para la sierra.`, M, PAGE_H - 26, { lineBreak: false });
}

/** Un plano por tablero: diagrama a escala + secuencia de corte */
function renderSheetPage(doc: PDFKit.PDFDocument, sheet: CutSheet, totalSheets: number) {
  doc.addPage({ size: 'A4', layout: 'landscape', margin: 32 });

  doc.font('Helvetica-Bold').fontSize(13).fillColor(BRAND.green)
    .text(`TABLERO ${sheet.index} DE ${totalSheets}`, M, 26, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(BRAND.gold)
    .text(sheet.materialName, M + 150, 30, { lineBreak: false, ellipsis: true, width: 300 });
  doc.font('Helvetica').fontSize(8).fillColor(BRAND.gray)
    .text(`${sheet.sheetLengthMm} × ${sheet.sheetWidthMm} mm`, M + 150, 44, { lineBreak: false });
  const summary = `${sheet.pieces.length} piezas · ${sheet.passes} pasadas · aprovech. ${sheet.yieldPercent.toFixed(1)}% · merma ${sheet.wastePercent.toFixed(1)}%`;
  doc.font('Helvetica').fontSize(8).fillColor(BRAND.gray).text(summary, PAGE_W - M - 340, 32, { width: 340, align: 'right', lineBreak: false });
  doc.moveTo(M, 58).lineTo(PAGE_W - M, 58).lineWidth(1).strokeColor(BRAND.gold).stroke();

  /* Diagrama */
  const maxW = 545;
  const maxH = PAGE_H - 84 - 30;
  const scale = Math.min(maxW / sheet.sheetLengthMm, maxH / sheet.sheetWidthMm);
  const ox = M;
  const oy = 70;
  const dw = sheet.sheetLengthMm * scale;
  const dh = sheet.sheetWidthMm * scale;

  doc.rect(ox, oy, dw, dh).fillAndStroke('#f5f5f4', BRAND.ink);

  // Rectángulo de refilado (zona útil)
  doc.save();
  doc.dash(3, { width: 0.7 });
  doc.rect(ox + sheet.trim.leftMm * scale, oy + sheet.trim.topMm * scale, dw - (sheet.trim.leftMm + sheet.trim.rightMm) * scale, dh - (sheet.trim.topMm + sheet.trim.bottomMm) * scale)
    .strokeColor(BRAND.gold).lineWidth(0.8).stroke();
  doc.restore();

  // Retazos útiles
  for (const r of sheet.remnants) {
    doc.save();
    doc.rect(ox + r.xMm * scale, oy + r.yMm * scale, r.lengthMm * scale, r.widthMm * scale).fillAndStroke('#dcfce7', BRAND.remnant);
    doc.restore();
  }

  // Líneas de corte (fases 2 y 3, referencia gráfica)
  doc.save();
  for (const c of sheet.cutLines) {
    if (c.phase === 1) continue;
    doc.lineWidth(0.5).strokeColor(BRAND.lightGray);
    if (c.orientation === 'H') {
      doc.moveTo(ox + c.fromMm * scale, oy + c.positionMm * scale).lineTo(ox + c.toMm * scale, oy + c.positionMm * scale).stroke();
    } else {
      doc.moveTo(ox + c.positionMm * scale, oy + c.fromMm * scale).lineTo(ox + c.positionMm * scale, oy + c.toMm * scale).stroke();
    }
  }
  doc.restore();

  // Piezas: rect blanco + etiqueta + cantos azul cobalto
  sheet.pieces.forEach((p, i) => {
    const px = ox + p.xMm * scale;
    const py = oy + p.yMm * scale;
    const pw = p.lengthMm * scale;
    const ph = p.widthMm * scale;
    doc.rect(px, py, pw, ph).fillAndStroke('#ffffff', BRAND.ink);

    const bandLines: [number, number, number, number][] = [];
    if (p.bandTop) bandLines.push([px, py, px + pw, py]);
    if (p.bandBottom) bandLines.push([px, py + ph, px + pw, py + ph]);
    if (p.bandLeft) bandLines.push([px, py, px, py + ph]);
    if (p.bandRight) bandLines.push([px + pw, py, px + pw, py + ph]);
    doc.save();
    doc.lineWidth(1.6).strokeColor(BRAND.band);
    for (const [x1, y1, x2, y2] of bandLines) {
      const inset = 1;
      const dx = y1 === y2 ? 0 : (x1 === px ? inset : -inset);
      const dy = x1 === x2 ? 0 : (y1 === py ? inset : -inset);
      doc.moveTo(x1 + dx, y1 + dy).lineTo(x2 + dx, y2 + dy).stroke();
    }
    doc.restore();

    // Etiqueta: nombre + medidas si cabe; si es chica, solo medidas.
    // Sin width en doc.text: el único truncado es pieceLabel (pdfkit cortaría por la derecha).
    // 90° en vez de ⟳: las fuentes estándar de pdfkit no traen ese glifo
    if (pw >= 52 && ph >= 24) {
      doc.font('Helvetica-Bold').fontSize(6.5).fillColor(BRAND.ink)
        .text(pieceLabel(i + 1, p.name, pw - 6, 6.5), px + 3, py + 4, { lineBreak: false });
      doc.font('Helvetica').fontSize(5.8).fillColor(BRAND.gray)
        .text(`${p.lengthMm}×${p.widthMm}${p.rotated ? ' · 90°' : ''}`, px + 3, py + 13, { lineBreak: false });
    } else if (pw >= 26 && ph >= 12) {
      doc.font('Helvetica').fontSize(5.6).fillColor(BRAND.gray)
        .text(clipTail(`${p.lengthMm}×${p.widthMm}`, pw - 4, 5.6), px + 2, py + 2, { lineBreak: false });
    }
  });

  // 1er corte (primera pasada de la secuencia)
  const first = sheet.cutLines[0];
  if (first) {
    doc.save();
    doc.lineWidth(2).strokeColor(BRAND.firstCut);
    if (first.orientation === 'H') {
      doc.moveTo(ox + first.fromMm * scale, oy + first.positionMm * scale).lineTo(ox + first.toMm * scale, oy + first.positionMm * scale).stroke();
    } else {
      doc.moveTo(ox + first.positionMm * scale, oy + first.fromMm * scale).lineTo(ox + first.positionMm * scale, oy + first.toMm * scale).stroke();
    }
    doc.restore();
    doc.font('Helvetica-Bold').fontSize(7).fillColor(BRAND.firstCut)
      .text('1ER CORTE', ox + 4, oy + dh + 4, { lineBreak: false });
  }

  /* Columna derecha: secuencia de corte */
  const sx = ox + maxW + 18;
  const sw = PAGE_W - M - sx;
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(BRAND.green).text('SECUENCIA DE CORTE', sx, oy, { lineBreak: false });
  doc.font('Helvetica').fontSize(6.8).fillColor(BRAND.gray).text('(referencia para la sierra)', sx, oy + 12, { lineBreak: false });
  let sy = oy + 28;
  const maxSteps = Math.floor((PAGE_H - 40 - sy) / 12);
  sheet.cutLines.slice(0, maxSteps).forEach((c) => {
    doc.font('Helvetica-Bold').fontSize(7).fillColor(PHASE_COLOR[c.phase])
      .text(`#${c.order}`, sx, sy, { lineBreak: false });
    doc.font('Helvetica').fontSize(7).fillColor(BRAND.ink)
      .text(`${PHASE_LABEL[c.phase]} ${c.orientation} @ ${Math.round(c.positionMm)} mm`, sx + 26, sy, { lineBreak: false, ellipsis: true, width: sw - 26 });
    sy += 12;
  });
  if (sheet.cutLines.length > maxSteps) {
    doc.font('Helvetica-Oblique').fontSize(6.8).fillColor(BRAND.gray)
      .text(`… y ${sheet.cutLines.length - maxSteps} cortes de despiece más`, sx, sy + 2, { lineBreak: false });
  }

  // Leyenda del plano
  let ly = PAGE_H - 30;
  doc.rect(ox, ly + 2, 8, 8).fillAndStroke('#dcfce7', BRAND.remnant);
  doc.font('Helvetica').fontSize(6.8).fillColor(BRAND.gray).text('retazo útil', ox + 12, ly + 3, { lineBreak: false });
  let lx = ox + 78;
  doc.lineWidth(1.6).strokeColor(BRAND.band);
  doc.moveTo(lx, ly + 6).lineTo(lx + 14, ly + 6).stroke();
  doc.font('Helvetica').fontSize(6.8).fillColor(BRAND.gray).text('canto por encintar', lx + 18, ly + 3, { lineBreak: false });
  lx += 112;
  doc.save();
  doc.lineWidth(0.8).strokeColor(BRAND.gold);
  doc.dash(3, { width: 0.8 });
  doc.moveTo(lx, ly + 6).lineTo(lx + 14, ly + 6).stroke();
  doc.restore();
  doc.font('Helvetica').fontSize(6.8).fillColor(BRAND.gray).text('refilado', lx + 18, ly + 3, { lineBreak: false });
  lx += 62;
  doc.save();
  doc.lineWidth(2).strokeColor(BRAND.firstCut);
  doc.moveTo(lx, ly + 6).lineTo(lx + 14, ly + 6).stroke();
  doc.restore();
  doc.font('Helvetica').fontSize(6.8).fillColor(BRAND.gray).text('1er corte', lx + 18, ly + 3, { lineBreak: false });
}

/** Página de lista de compras (cocinas): tableros, cintilla y herrajes */
function renderShoppingPage(doc: PDFKit.PDFDocument, data: { result: CutPlanResult; hardware: CutPlanHardwareItem[] }) {
  doc.addPage({ size: 'A4', layout: 'landscape', margin: 32 });

  doc.font('Helvetica-Bold').fontSize(13).fillColor(BRAND.green).text('LISTA DE COMPRAS', M, 26, { lineBreak: false });
  doc.font('Helvetica').fontSize(8).fillColor(BRAND.gray)
    .text('Cantidades exactas del despiece, sin margen de compra · el plan de muebles es informativo y no cambia la cotización', M, 44, { lineBreak: false });
  doc.moveTo(M, 58).lineTo(PAGE_W - M, 58).lineWidth(1).strokeColor(BRAND.gold).stroke();

  const sheetDimsByMaterial = new Map(data.result.sheets.map((s) => [s.materialId, `${s.sheetLengthMm} × ${s.sheetWidthMm} mm`]));
  let y = 74;

  const table = (title: string, cols: { label: string; w: number }[], rows: string[][]) => {
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(BRAND.green).text(title, M, y, { lineBreak: false });
    y += 14;
    const totalW = cols.reduce((a, c) => a + c.w, 0);
    let x = M;
    doc.rect(M, y, totalW, 16).fill(BRAND.cream);
    for (const c of cols) {
      const align = c.w > 120 ? 'left' : 'right';
      doc.font('Helvetica-Bold').fontSize(6.8).fillColor(BRAND.gray)
        .text(c.label, align === 'left' ? x + 6 : x, y + 5, { width: align === 'left' ? c.w - 10 : c.w - 6, align, lineBreak: false });
      x += c.w;
    }
    y += 16;
    for (const r of rows) {
      let vx = M;
      cols.forEach((c, i) => {
        const align = c.w > 120 ? 'left' : 'right';
        doc.font(i === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(i === 0 ? BRAND.ink : BRAND.gray)
          .text(r[i], align === 'left' ? vx + 6 : vx, y + 4, { width: align === 'left' ? c.w - 10 : c.w - 6, align, lineBreak: false, ellipsis: true });
        vx += c.w;
      });
      y += 15;
      doc.moveTo(M, y).lineTo(M + totalW, y).lineWidth(0.4).strokeColor('#eee7d3').stroke();
    }
    y += 22;
  };

  table(
    'TABLEROS',
    [{ label: 'MATERIAL', w: 320 }, { label: 'HOJAS', w: 80 }, { label: 'MEDIDA DE HOJA', w: 130 }],
    data.result.stats.map((s) => [s.materialName, String(s.sheets), sheetDimsByMaterial.get(s.materialId) ?? '—'])
  );
  table(
    'CINTILLA',
    [{ label: 'MATERIAL', w: 320 }, { label: 'METROS', w: 80 }],
    data.result.stats.map((s) => [s.materialName, `${s.edgeBandMl.toFixed(1)} m`])
  );
  if (data.hardware.length) {
    table(
      'HERRAJES',
      [{ label: 'HERRAJE', w: 380 }, { label: 'CANTIDAD', w: 90 }, { label: 'UNIDAD', w: 90 }],
      data.hardware.map((h) => [h.name, String(Math.round(h.qty * 100) / 100), h.unit])
    );
  }

  doc.font('Helvetica').fontSize(7).fillColor(BRAND.gray)
    .text('Compra sugerida: redondea hacia arriba según la presentación del proveedor; los retazos útiles del plan pueden cubrir parte de otro proyecto.', M, PAGE_H - 26, { lineBreak: false });
}

/** GET: PDF del plan de corte (última versión o ?version=N) */
export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;

  const q = await db.quotation.findUnique({
    where: { id },
    select: {
      folio: true,
      kind: true,
      clientName: true,
      title: true,
      orderCode: true,
      sheetsEstimated: true,
      cutsEstimated: true,
      _count: { select: { maquilaPieces: true, items: true } },
    },
  });
  if (!q) return NextResponse.json({ error: 'Documento no encontrado' }, { status: 404 });

  const versionParam = new URL(req.url).searchParams.get('version');
  let plan = versionParam
    ? await db.cutPlan.findUnique({ where: { quotationId_version: { quotationId: id, version: Number(versionParam) } } })
    : await db.cutPlan.findFirst({ where: { quotationId: id }, orderBy: { version: 'desc' } });

  // Si no se pidió una versión específica, generar (o refrescar si cambió un proyecto de muebles) al vuelo
  if (!versionParam) {
    try {
      if (!plan && q.kind === 'MAQUILA' && q._count.maquilaPieces > 0) {
        if (!q.sheetsEstimated && !q.cutsEstimated) {
          await persistAppliedCutPlan(id);
        } else {
          await generateCutPlan(id);
        }
        plan = await db.cutPlan.findFirst({ where: { quotationId: id }, orderBy: { version: 'desc' } });
      } else if (q.kind !== 'MAQUILA' && q._count.items > 0) {
        let shouldGenerate = !plan;
        if (plan) {
          const { rows } = await buildCutInputRows(id);
          shouldGenerate = rows.length > 0 && fingerprintRows(rows) !== plan.fingerprint;
        }
        if (shouldGenerate) {
          await generateCutPlan(id);
          plan = await db.cutPlan.findFirst({ where: { quotationId: id }, orderBy: { version: 'desc' } });
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : 'No se pudo generar el plan de corte';
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }
  if (!plan) return NextResponse.json({ error: 'El documento no tiene despiece para generar un plan de corte' }, { status: 404 });

  const settings = await getSettings();
  const result = JSON.parse(plan.planJson) as CutPlanResult;
  const config = JSON.parse(plan.configJson) as CutPlanConfig;

  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, info: { Title: `Plan de corte v${plan.version} · ${q.folio}`, Author: settings.companyName } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  headerBand(doc, settings.companyName, q.folio, q.orderCode, plan.version, plan.createdAt);
  renderCover(doc, {
    clientName: q.clientName,
    title: q.title,
    kindLabel: q.kind === 'MAQUILA' ? 'Maquila' : 'Muebles',
    config,
    result,
    planVersion: plan.version,
    generatedAt: plan.createdAt,
  });
  result.sheets.forEach((sheet) => renderSheetPage(doc, sheet, result.sheets.length));
  if (q.kind !== 'MAQUILA') {
    const hardware = await getMuebleHardware(id);
    renderShoppingPage(doc, { result, hardware });
  }

  doc.end();
  const buffer = await done;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${q.folio}-optimizacion-v${plan.version}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
