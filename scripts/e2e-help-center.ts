/* E2E (puro, sin BD): valida contenido, mapeo por pestaña, búsqueda sin acentos,
   resaltado seguro y datos de Asistente IA (MCP) del Centro de Ayuda (#66). */
import {
  HELP_CHAPTERS,
  TAB_TO_HELP_CHAPTER,
  highlightRanges,
  searchHelpManual,
} from '@/lib/help/manual-content';
import {
  MCP_CLIENTS,
  MCP_ENDPOINT_PATH,
  MCP_TOOL_GROUPS,
} from '@/lib/help/mcp-manual-data';

let passed = 0;
let failures = 0;

function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const EXPECTED_TABS = [
  'inicio',
  'agenda',
  'tareas',
  'cotizador',
  'maquila',
  'cotizaciones',
  'cobros',
  'posventa',
  'reportes',
  'clientes',
  'distribuidores',
  'muebles',
  'catalogo',
  'compras',
  'config',
];

const chapterIds = new Set(HELP_CHAPTERS.map((c) => c.id));

for (const tab of EXPECTED_TABS) {
  const mapped = TAB_TO_HELP_CHAPTER[tab];
  check(Boolean(mapped && chapterIds.has(mapped)), `Tab "${tab}" mapea a capítulo existente`, mapped ?? 'missing');
}

check(chapterIds.has('optimizacion'), 'Capítulo "optimizacion" existe en HELP_CHAPTERS');
check(HELP_CHAPTERS.length >= 16, 'HELP_CHAPTERS incluye los 16 capítulos de Nahú Cocinas', `${HELP_CHAPTERS.length}`);

// Accent-insensitive search
for (const [term, expectedCap] of [
  ['cotizacion', 'cotizador'],
  ['optimizacion', 'optimizacion'],
  ['configuracion', 'config'],
  ['catalogo', 'catalogo'],
  ['garantia', 'posventa'],
] as const) {
  const hits = searchHelpManual(term, HELP_CHAPTERS);
  check(hits.some((h) => h.chapterId === expectedCap), `Búsqueda sin acentos "${term}" encuentra "${expectedCap}"`, `hits=${hits.length}`);
}

// Highlight preserves exact original characters
const sample = 'Cotización de cocinas y optimización';
const segs = highlightRanges(sample, 'cotizacion');
const reconstructed = segs.map((s) => s.text).join('');
check(
  reconstructed === sample && segs.some((s) => s.match && s.text === 'Cotización'),
  'highlightRanges resalta "Cotización" preservando texto original'
);

// Non-ADMIN filtering omits adminOnly chapters
const tiendaChapters = HELP_CHAPTERS.filter((c) => !c.adminOnly);
check(
  !tiendaChapters.some((c) => c.id === 'compras' || c.id === 'config' || c.id === 'catalogo' || c.id === 'muebles'),
  'Capítulos adminOnly excluidos para TIENDA'
);

// MCP guide completeness
const clientIds = new Set(MCP_CLIENTS.map((c) => c.id));
check(
  MCP_ENDPOINT_PATH === '/api/mcp' &&
    clientIds.has('claude') &&
    clientIds.has('chatgpt') &&
    clientIds.has('gemini'),
  'MCP guide incluye Claude, ChatGPT y Gemini en /api/mcp'
);

const totalTools = MCP_TOOL_GROUPS.reduce((sum, g) => sum + g.tools.length, 0);
check(totalTools === 28, 'MCP guide lista las 28 herramientas reales', `count=${totalTools}`);

console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
process.exit(failures > 0 ? 1 : 0);
