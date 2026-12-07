'use client';

import type { CutSheet } from '@/lib/optimizer';

const COLORS = {
  board: '#f5f5f4',
  ink: '#26241f',
  trim: '#b89858',
  cutLine: '#d6d3d1',
  remnantFill: '#dcfce7',
  remnant: '#16a34a',
  band: '#1e40af',
  firstCut: '#ea580c',
  gray: '#5d5748',
};

/* Canto marcado a escala (mm de hoja): ~4 px al tamaño habitual del visor */
const BAND_STROKE = 14;
const BAND_INSET = 10;

/** Trunca conservando la cola: el tipo de pieza va al final del nombre */
function clip(text: string, widthMm: number, fontSizeMm: number): string {
  const maxChars = Math.floor(widthMm / (fontSizeMm * 0.58));
  if (maxChars <= 1) return '';
  return text.length > maxChars ? `…${text.slice(text.length - maxChars + 1)}` : text;
}

/** Trunca conservando el inicio: en nombres planos (maquila) lo que identifica va primero */
function clipHead(text: string, widthMm: number, fontSizeMm: number): string {
  const maxChars = Math.floor(widthMm / (fontSizeMm * 0.58));
  if (maxChars <= 1) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** Etiqueta de pieza: si el "código · tipo" no cabe, prioriza el tipo */
function pieceLabel(index: number, name: string, widthMm: number, fontSizeMm: number): string {
  const full = `${index}. ${name}`;
  if (full.length * fontSizeMm * 0.58 <= widthMm) return full;
  const type = name.includes(' · ') ? name.split(' · ').pop()! : null;
  const candidate = type ? `${index}. ${type}` : full;
  if (candidate.length * fontSizeMm * 0.58 <= widthMm) return candidate;
  return type ? clip(candidate, widthMm, fontSizeMm) : clipHead(candidate, widthMm, fontSizeMm);
}

/* Visor 2D de un tablero del plan: usa mm reales en el viewBox, con
   non-scaling-stroke para que los trazos no engorden al escalar. */
export function CutBoardSvg({ sheet }: { sheet: CutSheet }) {
  const L = sheet.sheetLengthMm;
  const W = sheet.sheetWidthMm;
  const pad = 70;

  return (
    <svg
      viewBox={`${-pad} ${-pad} ${L + pad * 2} ${W + pad * 2}`}
      className="w-full h-auto select-none"
      role="img"
      aria-label={`Tablero ${sheet.index}: ${sheet.materialName}, ${sheet.pieces.length} piezas, ${sheet.passes} pasadas`}
    >
      {/* Hoja cruda */}
      <rect x={0} y={0} width={L} height={W} fill={COLORS.board} stroke={COLORS.ink} strokeWidth={8} vectorEffect="non-scaling-stroke" />

      {/* Zona útil tras el refilado */}
      <rect
        x={sheet.trim.leftMm}
        y={sheet.trim.topMm}
        width={Math.max(0, L - sheet.trim.leftMm - sheet.trim.rightMm)}
        height={Math.max(0, W - sheet.trim.topMm - sheet.trim.bottomMm)}
        fill="none"
        stroke={COLORS.trim}
        strokeWidth={4}
        strokeDasharray="16 10"
        vectorEffect="non-scaling-stroke"
      />

      {/* Retazos útiles */}
      {sheet.remnants.map((r, i) => (
        <rect
          key={`r${i}`}
          x={r.xMm}
          y={r.yMm}
          width={r.lengthMm}
          height={r.widthMm}
          fill={COLORS.remnantFill}
          stroke={COLORS.remnant}
          strokeWidth={4}
          strokeDasharray="12 8"
          vectorEffect="non-scaling-stroke"
        />
      ))}

      {/* Líneas de corte de despiece (referencia) */}
      {sheet.cutLines
        .filter((c) => c.phase !== 1)
        .map((c, i) =>
          c.orientation === 'H' ? (
            <line key={`c${i}`} x1={c.fromMm} y1={c.positionMm} x2={c.toMm} y2={c.positionMm} stroke={COLORS.cutLine} strokeWidth={3} vectorEffect="non-scaling-stroke" />
          ) : (
            <line key={`c${i}`} x1={c.positionMm} y1={c.fromMm} x2={c.positionMm} y2={c.toMm} stroke={COLORS.cutLine} strokeWidth={3} vectorEffect="non-scaling-stroke" />
          )
        )}

      {/* Piezas */}
      {sheet.pieces.map((p, i) => {
        const pw = p.lengthMm;
        const ph = p.widthMm;
        const fontSize = Math.max(30, Math.min(64, Math.min(pw, ph) * 0.17));
        const label = pieceLabel(i + 1, p.name, pw - 40, fontSize);
        const dims = `${p.lengthMm}×${p.widthMm}${p.rotated ? ' ⟳' : ''}`;
        return (
          <g key={p.ref}>
            <rect x={p.xMm} y={p.yMm} width={pw} height={ph} fill="#ffffff" stroke={COLORS.ink} strokeWidth={6} vectorEffect="non-scaling-stroke" />
            {/* Cantos por encintar: grosor en mm para no tapar la pieza al escalar */}
            {p.bandTop && <line x1={p.xMm} y1={p.yMm + BAND_INSET} x2={p.xMm + pw} y2={p.yMm + BAND_INSET} stroke={COLORS.band} strokeWidth={BAND_STROKE} />}
            {p.bandBottom && <line x1={p.xMm} y1={p.yMm + ph - BAND_INSET} x2={p.xMm + pw} y2={p.yMm + ph - BAND_INSET} stroke={COLORS.band} strokeWidth={BAND_STROKE} />}
            {p.bandLeft && <line x1={p.xMm + BAND_INSET} y1={p.yMm} x2={p.xMm + BAND_INSET} y2={p.yMm + ph} stroke={COLORS.band} strokeWidth={BAND_STROKE} />}
            {p.bandRight && <line x1={p.xMm + pw - BAND_INSET} y1={p.yMm} x2={p.xMm + pw - BAND_INSET} y2={p.yMm + ph} stroke={COLORS.band} strokeWidth={BAND_STROKE} />}
            {pw > 260 && ph > 130 ? (
              <>
                {label && (
                  <text x={p.xMm + 24} y={p.yMm + fontSize + 26} fontSize={fontSize} fontWeight="bold" fill={COLORS.ink}>
                    {label}
                  </text>
                )}
                <text x={p.xMm + 24} y={p.yMm + fontSize * 2 + 40} fontSize={fontSize * 0.85} fill={COLORS.gray}>
                  {dims}
                </text>
              </>
            ) : pw > 120 && ph > 60 ? (
              <text x={p.xMm + 12} y={p.yMm + ph / 2 + fontSize * 0.3} fontSize={fontSize * 0.85} fill={COLORS.gray}>
                {clip(dims, pw - 20, fontSize * 0.85)}
              </text>
            ) : null}
          </g>
        );
      })}

      {/* 1er corte */}
      {sheet.cutLines[0] && (() => {
        const c = sheet.cutLines[0];
        return c.orientation === 'H' ? (
          <line x1={c.fromMm} y1={c.positionMm} x2={c.toMm} y2={c.positionMm} stroke={COLORS.firstCut} strokeWidth={16} vectorEffect="non-scaling-stroke" />
        ) : (
          <line x1={c.positionMm} y1={c.fromMm} x2={c.positionMm} y2={c.toMm} stroke={COLORS.firstCut} strokeWidth={16} vectorEffect="non-scaling-stroke" />
        );
      })()}
      {sheet.cutLines[0] && (
        <text x={-pad + 12} y={-pad + 34} fontSize={44} fontWeight="bold" fill={COLORS.firstCut}>
          1er corte @ {Math.round(sheet.cutLines[0].positionMm)} mm
        </text>
      )}
    </svg>
  );
}
