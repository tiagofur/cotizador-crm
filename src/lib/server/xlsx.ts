/* Lightweight OOXML (.xlsx) writer & reader backed by fflate (zero xlsx/exceljs deps).
   Supports multiple sheets, inline strings, numbers, booleans, column widths,
   frozen header rows, bold/brand header styling, list data validations, formula reading,
   and RFC-4180 CSV fallback on import. */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export type XlsxCellValue = string | number | boolean | null | undefined;

export interface XlsxDataValidation {
  sqref: string;
  formula1: string;
  allowBlank?: boolean;
  errorTitle?: string;
  error?: string;
}

export interface XlsxSheet {
  name: string;
  rows: XlsxCellValue[][];
  widths?: number[];
  freezeHeader?: boolean;
  headerStyle?: 'default' | 'brand';
  dataValidations?: XlsxDataValidation[];
}

export interface ParsedCell {
  value: string | number | boolean | null;
  formula: string | null;
}

export interface ParsedSheet {
  name: string;
  rows: (string | number | boolean | null)[][];
  cells: Map<string, ParsedCell>;
  maxRow: number;
  maxCol: number;
}

export interface ParsedWorkbook {
  sheetNames: string[];
  sheets: Record<string, ParsedSheet>;
}

const INVALID_XML_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

function escXml(raw: string): string {
  return raw
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescXml(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Converts a 0-based column index to Excel column letters (0 -> A, 25 -> Z, 26 -> AA). */
export function indexToCol(col0: number): string {
  let n = col0 + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Converts Excel column letters to a 0-based column index (A -> 0, Z -> 25, AA -> 26). */
export function colToIndex(col: string): number {
  let idx = 0;
  for (let i = 0; i < col.length; i++) {
    const code = col.charCodeAt(i);
    const val = code >= 97 ? code - 96 : code - 64;
    idx = idx * 26 + val;
  }
  return idx - 1;
}

function sanitizeSheetName(raw: string, used: Set<string>): string {
  let base = raw.replace(/[\[\]:*?/\\]/g, ' ').trim();
  if (!base) base = 'Sheet';
  base = base.slice(0, 31).trim() || 'Sheet';
  let candidate = base;
  let suffix = 1;
  while (used.has(candidate)) {
    const tail = `_${suffix++}`;
    candidate = base.slice(0, Math.max(1, 31 - tail.length)) + tail;
  }
  used.add(candidate);
  return candidate;
}

function buildStylesXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="3">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFF3ECDB"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF2F5D46"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
    '</cellXfs>' +
    '</styleSheet>'
  );
}

function buildWorksheetXml(sheet: XlsxSheet): string {
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  ];

  if (sheet.freezeHeader) {
    parts.push(
      '<sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '</sheetView></sheetViews>'
    );
  }

  if (sheet.widths && sheet.widths.length > 0) {
    parts.push('<cols>');
    sheet.widths.forEach((w, i) => {
      const width = Number.isFinite(w) && w > 0 ? w : 12;
      parts.push(`<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`);
    });
    parts.push('</cols>');
  }

  parts.push('<sheetData>');
  const headerStyleIdx = sheet.headerStyle === 'brand' ? 2 : sheet.headerStyle === 'default' ? 1 : 0;

  for (let r = 0; r < sheet.rows.length; r++) {
    const row = sheet.rows[r] ?? [];
    const rowNum = r + 1;
    const styleIdx = r === 0 && headerStyleIdx > 0 ? headerStyleIdx : 0;
    const cellsXml: string[] = [];

    for (let c = 0; c < row.length; c++) {
      const v = row[c];
      if (v === null || v === undefined || v === '') continue;
      const ref = `${indexToCol(c)}${rowNum}`;
      const sAttr = styleIdx > 0 ? ` s="${styleIdx}"` : '';

      if (typeof v === 'number' && Number.isFinite(v)) {
        cellsXml.push(`<c r="${ref}"${sAttr}><v>${v}</v></c>`);
      } else if (typeof v === 'boolean') {
        cellsXml.push(`<c r="${ref}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`);
      } else {
        const str = String(v);
        const preserve = str.startsWith(' ') || str.endsWith(' ') || str.includes('\n') ? ' xml:space="preserve"' : '';
        cellsXml.push(`<c r="${ref}"${sAttr} t="inlineStr"><is><t${preserve}>${escXml(str)}</t></is></c>`);
      }
    }

    if (cellsXml.length > 0) {
      parts.push(`<row r="${rowNum}">${cellsXml.join('')}</row>`);
    }
  }
  parts.push('</sheetData>');

  if (sheet.dataValidations && sheet.dataValidations.length > 0) {
    parts.push(`<dataValidations count="${sheet.dataValidations.length}">`);
    for (const dv of sheet.dataValidations) {
      const allowBlank = dv.allowBlank === false ? '0' : '1';
      const showError = dv.error || dv.errorTitle ? '1' : '0';
      const errTitleAttr = dv.errorTitle ? ` errorTitle="${escXml(dv.errorTitle)}"` : '';
      const errAttr = dv.error ? ` error="${escXml(dv.error)}"` : '';
      const cleanFormula = dv.formula1.startsWith('=') ? dv.formula1.slice(1) : dv.formula1;
      parts.push(
        `<dataValidation type="list" allowBlank="${allowBlank}" showInputMessage="1" showErrorMessage="${showError}"` +
          `${errTitleAttr}${errAttr} sqref="${escXml(dv.sqref)}">` +
          `<formula1>${escXml(cleanFormula)}</formula1></dataValidation>`
      );
    }
    parts.push('</dataValidations>');
  }

  parts.push('</worksheet>');
  return parts.join('');
}

/** Builds a valid OOXML .xlsx buffer from one or more sheets using fflate. */
export function buildXlsx(sheets: XlsxSheet[]): Uint8Array {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [] }];
  const usedNames = new Set<string>();
  const normalized = safeSheets.map((s) => ({ ...s, name: sanitizeSheetName(s.name, usedNames) }));

  const files: Record<string, Uint8Array> = {};

  const contentOverrides = normalized
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  files['[Content_Types].xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      contentOverrides +
      '</Types>'
  );

  files['_rels/.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
  );

  const sheetDefs = normalized
    .map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  files['xl/workbook.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheetDefs}</sheets></workbook>`
  );

  const wbRels =
    normalized
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join('') +
    `<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      wbRels +
      '</Relationships>'
  );

  files['xl/styles.xml'] = strToU8(buildStylesXml());

  normalized.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(buildWorksheetXml(s));
  });

  return zipSync(files, { level: 6 });
}

/* ---------- Reader (OOXML .xlsx + RFC-4180 CSV fallback) ---------- */

function getAttr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? unescXml(m[1]) : null;
}

function extractTextRuns(xml: string): string {
  const out: string[] = [];
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    if (m[1] !== undefined) out.push(unescXml(m[1]));
  }
  return out.join('');
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    strings.push(extractTextRuns(m[1]));
  }
  return strings;
}

function parseWorkbookRels(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /<Relationship\b[^>]*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const id = getAttr(m[0], 'Id');
    const target = getAttr(m[0], 'Target');
    if (id && target) {
      const clean = target.replace(/^\//, '').replace(/^xl\//, '');
      map.set(id, `xl/${clean}`);
    }
  }
  return map;
}

function parseWorksheetXml(name: string, xml: string, sharedStrings: string[]): ParsedSheet {
  const cells = new Map<string, ParsedCell>();
  const rowMaps = new Map<number, Map<number, string | number | boolean | null>>();
  let maxRow = 0;
  let maxCol = 0;

  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m: RegExpExecArray | null;
  while ((m = cellRe.exec(xml)) !== null) {
    const attrs = m[1] ?? '';
    const inner = m[2] ?? '';
    const ref = getAttr(attrs, 'r');
    if (!ref) continue;

    const rm = /^([A-Za-z]+)(\d+)$/.exec(ref);
    if (!rm) continue;
    const col0 = colToIndex(rm[1]);
    const row1 = Number(rm[2]);
    if (!Number.isFinite(row1) || row1 < 1 || col0 < 0) continue;

    const type = getAttr(attrs, 't');
    const fm = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(inner);
    const formula = fm ? unescXml(fm[1]) : null;
    const vm = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
    const rawVal = vm ? unescXml(vm[1]) : null;

    let value: string | number | boolean | null = null;
    if (type === 's') {
      const idx = rawVal !== null ? Number(rawVal) : -1;
      value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : null;
    } else if (type === 'inlineStr') {
      const ism = /<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/.exec(inner);
      value = ism ? extractTextRuns(ism[1]) : extractTextRuns(inner);
    } else if (type === 'str') {
      value = rawVal ?? '';
    } else if (type === 'b') {
      value = rawVal === '1' || rawVal?.toLowerCase() === 'true';
    } else if (rawVal !== null && rawVal !== '') {
      const num = Number(rawVal);
      value = Number.isFinite(num) ? num : rawVal;
    }

    cells.set(ref.toUpperCase(), { value, formula });
    let rowMap = rowMaps.get(row1);
    if (!rowMap) {
      rowMap = new Map();
      rowMaps.set(row1, rowMap);
    }
    rowMap.set(col0, value);
    if (row1 > maxRow) maxRow = row1;
    if (col0 + 1 > maxCol) maxCol = col0 + 1;
  }

  const rows: (string | number | boolean | null)[][] = [];
  for (let r = 1; r <= maxRow; r++) {
    const rowMap = rowMaps.get(r);
    if (!rowMap) {
      rows.push([]);
      continue;
    }
    const maxInRow = Math.max(...rowMap.keys()) + 1;
    const arr: (string | number | boolean | null)[] = new Array(maxInRow).fill(null);
    for (const [c, v] of rowMap.entries()) arr[c] = v;
    rows.push(arr);
  }

  return { name, rows, cells, maxRow, maxCol };
}

function parseCsv(text: string): ParsedWorkbook {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semis = (firstLine.match(/;/g) ?? []).length;
  const delim = semis > commas ? ';' : ',';

  const rows: (string | number | boolean | null)[][] = [];
  let row: (string | number | boolean | null)[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field === '' ? null : field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field === '' ? null : field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field === '' ? null : field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field === '' ? null : field);
    rows.push(row);
  }

  const cells = new Map<string, ParsedCell>();
  let maxCol = 0;
  rows.forEach((r, rIdx) => {
    if (r.length > maxCol) maxCol = r.length;
    r.forEach((val, cIdx) => {
      cells.set(`${indexToCol(cIdx)}${rIdx + 1}`, { value: val, formula: null });
    });
  });

  const sheet: ParsedSheet = { name: 'CSV', rows, cells, maxRow: rows.length, maxCol };
  return { sheetNames: ['CSV'], sheets: { CSV: sheet } };
}

function isZipSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Reads an .xlsx ZIP buffer (or UTF-8 CSV buffer fallback) into dense rows and cell maps. */
export function readXlsx(input: Uint8Array | Buffer): ParsedWorkbook {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isZipSignature(bytes)) {
    return parseCsv(strFromU8(bytes));
  }

  const entries = unzipSync(bytes);
  const readEntry = (path: string): string | null => {
    const data = entries[path];
    return data ? strFromU8(data) : null;
  };

  const wbXml = readEntry('xl/workbook.xml');
  if (!wbXml) throw new Error('Archivo XLSX inválido: falta xl/workbook.xml');

  const relsXml = readEntry('xl/_rels/workbook.xml.rels') ?? '';
  const rels = parseWorkbookRels(relsXml);

  const sstXml = readEntry('xl/sharedStrings.xml');
  const sharedStrings = sstXml ? parseSharedStrings(sstXml) : [];

  const sheetNames: string[] = [];
  const sheets: Record<string, ParsedSheet> = {};

  const sheetRe = /<sheet\b[^>]*\/?>/g;
  let m: RegExpExecArray | null;
  let fallbackIdx = 1;
  while ((m = sheetRe.exec(wbXml)) !== null) {
    const name = getAttr(m[0], 'name');
    const rId = getAttr(m[0], 'r:id');
    if (!name) continue;
    const targetPath = (rId ? rels.get(rId) : null) ?? `xl/worksheets/sheet${fallbackIdx}.xml`;
    fallbackIdx++;
    const wsXml = readEntry(targetPath);
    if (!wsXml) continue;
    sheetNames.push(name);
    sheets[name] = parseWorksheetXml(name, wsXml, sharedStrings);
  }

  return { sheetNames, sheets };
}

/** Reads a 1-based cell value from a parsed sheet. */
export function getCellValue(sheet: ParsedSheet, row1: number, col1: number): string | number | boolean | null {
  return sheet.cells.get(`${indexToCol(col1 - 1)}${row1}`)?.value ?? null;
}

/** Reads a 1-based cell formula from a parsed sheet. */
export function getCellFormula(sheet: ParsedSheet, row1: number, col1: number): string | null {
  return sheet.cells.get(`${indexToCol(col1 - 1)}${row1}`)?.formula ?? null;
}
