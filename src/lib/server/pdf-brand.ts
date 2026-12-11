/* Marca compartida de los PDF del sistema (paleta del folleto de Nahú Cocinas).
   Las fuentes estándar de PDFKit no traen todos los glifos: usar solo Latin-1 (·, ×, acentos). */
import path from 'node:path';

export const PDF_BRAND = {
  green: '#2f5d46', // banda del encabezado
  greenDark: '#274c3a',
  gold: '#b89858', // acentos (línea, totales)
  goldDark: '#8a6a33',
  cream: '#f3ecdb',
  bark: '#4a3b31', // pie
  barkDark: '#3a2e26',
  ink: '#26241f',
  gray: '#5d5748',
} as const;

export function pdfMoney(n: number): string {
  return '$' + (n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function pdfDate(d: Date): string {
  return d.toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' });
}

export function pdfLogoPath(): string {
  return path.join(process.cwd(), 'public', 'logo-nahu.png');
}

/** Banda del pie (café del folleto) con los datos de quien emite el documento */
export function drawPdfFooter(
  doc: PDFKit.PDFDocument,
  issuer: { name: string; phone: string | null; email: string | null; address: string | null },
  /** Leyenda a la derecha del pie; por omisión la de los documentos con precios. Vacía = sin leyenda */
  note: string = 'Precios en pesos mexicanos (MXN)'
) {
  const left = 40;
  const right = 555.28;
  const pageWidth = right - left;
  const footY = 770;
  doc.rect(0, footY, 612, 842 - footY).fill(PDF_BRAND.bark);
  doc.rect(0, footY, 612, 1.5).fill(PDF_BRAND.gold);
  const contact = [issuer.phone, issuer.email].filter(Boolean).join('  ·  ');
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#f3ecdb')
    .text(issuer.name, left, footY + 8, { width: 260, lineBreak: false, ellipsis: true, height: 10 });
  doc.font('Helvetica').fontSize(7.5).fillColor('#e6d8b8')
    .text(contact || '¡Con gusto te atendemos!', left, footY + 22, { width: 380, lineBreak: false, ellipsis: true, height: 10 });
  if (note) {
    doc.font('Helvetica').fontSize(7.5).fillColor('#e6d8b8')
      .text(note, right, footY + 22, { width: 0, align: 'right', lineBreak: false });
  }
  doc.font('Helvetica').fontSize(6.5).fillColor('#c9ab6f')
    .text(issuer.address || '', left, footY + 34, { width: pageWidth, lineBreak: false, ellipsis: true, height: 8 });
}
