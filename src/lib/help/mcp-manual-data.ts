/* Reference data for the AI Assistant (MCP + OAuth 2.1) help view inside /ayuda. */

export const MCP_ENDPOINT_PATH = '/api/mcp';

export const MCP_DISCOVERY_PATHS = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
] as const;

export interface McpClientGuide {
  id: 'claude' | 'claude-code' | 'chatgpt' | 'gemini';
  name: string;
  subtitle: string;
  steps: string[];
  commandTemplate?: string;
}

export const MCP_CLIENTS: McpClientGuide[] = [
  {
    id: 'claude',
    name: 'Claude (Web, Escritorio y Móvil)',
    subtitle: 'Conector HTTP remoto con OAuth 2.1 + PKCE',
    steps: [
      'Abre Settings → Connectors → Add custom connector.',
      'Pega la URL del servidor MCP de Nahú Cocinas (mostrada arriba).',
      'Guarda y completa el inicio de sesión con tu cuenta interna (ADMIN o TIENDA).',
      'Aprueba el consentimiento OAuth para habilitar las 28 herramientas.',
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code (CLI)',
    subtitle: 'Registro rápido por línea de comandos',
    commandTemplate: 'claude mcp add --transport http nahu-cocinas {{URL}}',
    steps: [
      'Ejecuta el comando inferior en tu terminal.',
      'Al usar la primera herramienta, Claude Code abrirá el navegador para completar OAuth 2.1.',
      'Inicia sesión con tu cuenta interna activa.',
    ],
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    subtitle: 'Conector MCP HTTP remoto (requiere plan con conectores personalizados)',
    steps: [
      'En Configuración → Conectores / Apps, agrega un servidor MCP personalizado.',
      'Introduce la URL HTTPS del endpoint /api/mcp.',
      'Completa la autorización OAuth 2.1 con tu cuenta interna (ADMIN o TIENDA).',
      'Una vez conectado, pide resúmenes de pedidos, clientes, tareas o saldos directamente en el chat.',
    ],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    subtitle: 'Integración mediante cliente MCP HTTP remoto',
    steps: [
      'Agrega un nuevo servidor MCP HTTP remoto en tu cliente compatible con Gemini (por ejemplo Gemini CLI o extensión).',
      'Usa la URL pública HTTPS del endpoint /api/mcp.',
      'Completa el flujo OAuth 2.1 PKCE (S256) con tu usuario interno activo.',
      'Verifica que aparezcan las herramientas de catálogo, clientes, tareas, cotizaciones y finanzas.',
    ],
  },
];

export const MCP_SECURITY_POINTS: string[] = [
  'Solo usuarios internos activos con rol ADMIN o TIENDA pueden autorizar y usar el conector.',
  'Las cuentas CLIENTE y DISTRIBUIDOR quedan bloqueadas automáticamente en OAuth y en /api/mcp.',
  'OAuth 2.1 con PKCE obligatorio (S256) y rotación de refresh tokens con detección de reuso.',
  'Todos los precios, vigencias, descuentos y transiciones se validan del lado del servidor.',
  'Los enlaces PDF generados desde el asistente caducan en 7 días y nunca exponen costos internos.',
  'Cada escritura queda registrada en AuditLog con el sufijo "desde asistente (MCP)".',
];

export interface McpToolGroup {
  title: string;
  tools: string[];
  examplePrompt: string;
}

export const MCP_TOOL_GROUPS: McpToolGroup[] = [
  {
    title: 'Catálogo',
    tools: ['ver_catalogo'],
    examplePrompt: '¿Qué tableros y herrajes tenemos activos para cotizar una cocina?',
  },
  {
    title: 'Clientes (CRM)',
    tools: [
      'buscar_clientes',
      'crear_cliente',
      'ver_cliente',
      'seguimientos_clientes',
      'registrar_seguimiento_cliente',
      'posponer_seguimiento_cliente',
    ],
    examplePrompt: 'Muéstrame los seguimientos CRM vencidos de esta semana.',
  },
  {
    title: 'Tareas',
    tools: [
      'crear_tarea',
      'mis_tareas',
      'listar_tareas',
      'completar_tarea',
      'actualizar_tarea',
      'enviar_tarea_crm',
    ],
    examplePrompt: 'Lista mis tareas pendientes de hoy y crea una para confirmar medidas.',
  },
  {
    title: 'Cotizaciones y pedidos',
    tools: [
      'crear_cotizacion',
      'listar_cotizaciones',
      'ver_cotizacion',
      'pdf_cotizacion',
      'cambiar_estado_cotizacion',
      'convertir_a_pedido',
      'aprobar_descuento',
    ],
    examplePrompt: 'Dame el enlace PDF de la última cotización enviada a María López.',
  },
  {
    title: 'Cobros, entregas y garantías',
    tools: [
      'registrar_pago',
      'ver_saldo_pedido',
      'ver_entregas_pedido',
      'listar_garantias',
    ],
    examplePrompt: '¿Cuál es el saldo y estado de entregas del pedido PED-2026-0001?',
  },
  {
    title: 'Resumen ejecutivo y cartera',
    tools: [
      'resumen_negocio',
      'pedidos_en_curso',
      'seguimiento_cotizaciones',
      'cuentas_por_cobrar',
    ],
    examplePrompt: 'Hazme un resumen de negocio de pedidos en curso y cuentas por cobrar.',
  },
];
