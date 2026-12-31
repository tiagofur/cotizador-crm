/* ============================================================
 * Motor de fórmulas paramétricas para piezas de muebles.
 * Sin eval ni Function: parser aritmético de descenso recursivo.
 *
 * Variables soportadas (insensible a mayúsculas/minúsculas):
 *   X | ANCHO   -> ancho total del mueble (mm)
 *   Y | ALTO    -> alto total del mueble (mm)
 *   D | FONDO   -> fondo total del mueble (mm)
 *   Z | FONDO_P -> max(0, fondo - resta de fondo) (mm)
 *   E | ESPESOR -> espesor del material de la pieza (mm, default 15.5)
 * ============================================================ */

export const DEFAULT_THICKNESS_MM = 15.5;

export interface FormulaContext {
  width: number;
  height: number;
  depth: number;
  depthDeduction: number;
  thicknessMm: number;
}

export type FormulaResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

/** Extrae el espesor numérico inicial en mm (p. ej. "15.5mm" → 15.5). */
export function parseMaterialThicknessMm(
  thickness: string | null | undefined,
  fallback = DEFAULT_THICKNESS_MM
): number {
  if (!thickness) return fallback;
  const match = thickness.trim().match(/^(\d+(?:[.,]\d+)?)/);
  if (!match) return fallback;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Limpia una fórmula: null si queda vacía; quita un "=" inicial si existe. */
export function normalizeFormula(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let trimmed = raw.trim();
  if (trimmed.startsWith('=')) trimmed = trimmed.slice(1).trim();
  return trimmed.length > 0 ? trimmed : null;
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'paren'; value: '(' | ')' };

function tokenize(input: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let start = i;
      let dotCount = 0;
      while (i < input.length && /[0-9.]/.test(input[i])) {
        if (input[i] === '.') dotCount++;
        i++;
      }
      if (dotCount > 1) {
        return { ok: false, error: `Número inválido: "${input.slice(start, i)}"` };
      }
      const rawNum = input.slice(start, i);
      const value = Number(rawNum);
      if (!Number.isFinite(value)) {
        return { ok: false, error: `Número inválido: "${rawNum}"` };
      }
      tokens.push({ type: 'num', value });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[A-Za-z0-9_]/.test(input[i])) i++;
      tokens.push({ type: 'ident', value: input.slice(start, i).toUpperCase() });
      continue;
    }

    return { ok: false, error: `Carácter no permitido: "${ch}"` };
  }

  return { ok: true, tokens };
}

function resolveVariable(name: string, ctx: FormulaContext): number | null {
  switch (name) {
    case 'X':
    case 'ANCHO':
      return ctx.width;
    case 'Y':
    case 'ALTO':
      return ctx.height;
    case 'D':
    case 'FONDO':
      return ctx.depth;
    case 'Z':
    case 'FONDO_P':
      return Math.max(0, ctx.depth - ctx.depthDeduction);
    case 'E':
    case 'ESPESOR':
      return ctx.thicknessMm;
    default:
      return null;
  }
}

/**
 * Evalúa una fórmula aritmética de pieza contra las dimensiones del mueble y espesor.
 * Redondea el resultado a 1 decimal (mm) y rechaza valores <= 0 o no finitos.
 */
export function evaluateFormula(formula: string, ctx: FormulaContext): FormulaResult {
  const normalized = normalizeFormula(formula);
  if (!normalized) {
    return { ok: false, error: 'Fórmula vacía' };
  }

  const lex = tokenize(normalized);
  if (!lex.ok) return lex;
  const tokens = lex.tokens;
  if (tokens.length === 0) {
    return { ok: false, error: 'Fórmula vacía' };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpression(): FormulaResult {
    let left = parseTerm();
    if (!left.ok) return left;

    while (pos < tokens.length) {
      const tok = peek();
      if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseTerm();
        if (!right.ok) return right;
        left = {
          ok: true,
          value: tok.value === '+' ? left.value + right.value : left.value - right.value,
        };
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): FormulaResult {
    let left = parseUnary();
    if (!left.ok) return left;

    while (pos < tokens.length) {
      const tok = peek();
      if (tok.type === 'op' && (tok.value === '*' || tok.value === '/')) {
        consume();
        const right = parseUnary();
        if (!right.ok) return right;
        if (tok.value === '/') {
          if (right.value === 0) {
            return { ok: false, error: 'División entre cero' };
          }
          left = { ok: true, value: left.value / right.value };
        } else {
          left = { ok: true, value: left.value * right.value };
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): FormulaResult {
    const tok = peek();
    if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const operand = parseUnary();
      if (!operand.ok) return operand;
      return { ok: true, value: tok.value === '-' ? -operand.value : operand.value };
    }
    return parsePrimary();
  }

  function parsePrimary(): FormulaResult {
    const tok = peek();
    if (!tok) {
      return { ok: false, error: 'Expresión incompleta' };
    }

    if (tok.type === 'num') {
      consume();
      return { ok: true, value: tok.value };
    }

    if (tok.type === 'ident') {
      consume();
      const val = resolveVariable(tok.value, ctx);
      if (val === null) {
        return { ok: false, error: `Variable desconocida: "${tok.value}"` };
      }
      return { ok: true, value: val };
    }

    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const inner = parseExpression();
      if (!inner.ok) return inner;
      const close = peek();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        return { ok: false, error: 'Falta paréntesis de cierre ")"' };
      }
      consume();
      return inner;
    }

    return { ok: false, error: `Token inesperado: "${String(tok.value)}"` };
  }

  const res = parseExpression();
  if (!res.ok) return res;

  if (pos < tokens.length) {
    const extra = tokens[pos];
    return { ok: false, error: `Sintaxis inesperada cerca de "${String(extra.value)}"` };
  }

  if (!Number.isFinite(res.value) || Number.isNaN(res.value)) {
    return { ok: false, error: 'El resultado no es un número válido' };
  }

  const rounded = Math.round(res.value * 10) / 10;
  if (rounded <= 0) {
    return { ok: false, error: `El resultado (${rounded} mm) debe ser mayor a 0` };
  }

  return { ok: true, value: rounded };
}

/**
 * Resuelve largo y ancho de una pieza usando sus fórmulas si están definidas.
 * Si una fórmula está vacía o falla, conserva el valor numérico de respaldo.
 */
export function resolvePieceDimensions(
  piece: {
    length: number;
    width: number;
    lengthFormula?: string | null;
    widthFormula?: string | null;
  },
  ctx: FormulaContext
): { length: number; width: number; lengthError?: string; widthError?: string } {
  let length = piece.length;
  let width = piece.width;
  let lengthError: string | undefined;
  let widthError: string | undefined;

  const lf = normalizeFormula(piece.lengthFormula);
  if (lf) {
    const r = evaluateFormula(lf, ctx);
    if (r.ok) length = r.value;
    else lengthError = r.error;
  }

  const wf = normalizeFormula(piece.widthFormula);
  if (wf) {
    const r = evaluateFormula(wf, ctx);
    if (r.ok) width = r.value;
    else widthError = r.error;
  }

  return { length, width, lengthError, widthError };
}
