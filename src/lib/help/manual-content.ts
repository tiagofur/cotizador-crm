/* Pure data & search helpers for the integrated Nahú Cocinas Help Center (/ayuda).
   No Node/DOM dependencies so it can run safely in browser, RSC, and Bun test scripts. */

export type HelpGroup = 'operacion' | 'cotizadores' | 'comercial' | 'admin';

export const HELP_GROUP_LABELS: Record<HelpGroup, string> = {
  operacion: 'Operación',
  cotizadores: 'Cotizadores',
  comercial: 'Comercial',
  admin: 'Administración',
};

export const HELP_GROUP_ORDER: HelpGroup[] = [
  'operacion',
  'cotizadores',
  'comercial',
  'admin',
];

export interface HelpSection {
  id: string;
  title: string;
  summary: string;
  steps?: string[];
  tips?: string[];
  keywords?: string[];
}

export interface HelpChapter {
  id: string;
  title: string;
  group: HelpGroup;
  summary: string;
  adminOnly?: boolean;
  sections: HelpSection[];
}

export interface HelpSearchMatch {
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  sectionTitle: string;
  snippet: string;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Normalizes text for accent-insensitive, case-insensitive matching. */
export function normalizeHelpText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCharWithMap(input: string): { normalized: string; starts: number[]; ends: number[] } {
  let normalized = '';
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const decomposed = ch.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (let j = 0; j < decomposed.length; j++) {
      normalized += decomposed[j];
      starts.push(i);
      ends.push(i + 1);
    }
  }
  return { normalized, starts, ends };
}

/** Splits `text` into plain/matched slices using accent-insensitive search. */
export function highlightRanges(text: string, query: string): HighlightSegment[] {
  const cleanQuery = normalizeHelpText(query);
  if (!cleanQuery || !text) return [{ text, match: false }];

  const { normalized, starts, ends } = normalizeCharWithMap(text);
  const terms = cleanQuery.split(' ').filter((t) => t.length >= 2);
  if (terms.length === 0) return [{ text, match: false }];

  const marked = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    let from = 0;
    while (from <= normalized.length - term.length) {
      const idx = normalized.indexOf(term, from);
      if (idx === -1) break;
      const origStart = starts[idx];
      const origEnd = ends[idx + term.length - 1];
      for (let k = origStart; k < origEnd; k++) marked[k] = true;
      from = idx + term.length;
    }
  }

  const segments: HighlightSegment[] = [];
  let i = 0;
  while (i < text.length) {
    const isMatch = marked[i];
    let j = i + 1;
    while (j < text.length && marked[j] === isMatch) j++;
    segments.push({ text: text.slice(i, j), match: isMatch });
    i = j;
  }
  return segments;
}

export const HELP_CHAPTERS: HelpChapter[] = [
  {
    id: 'inicio',
    title: 'Inicio',
    group: 'operacion',
    summary:
      'Tablero diario con alertas de operación, pedidos atrasados en cola FIFO, vencimientos de cobro y accesos rápidos.',
    sections: [
      {
        id: 'panel-alertas',
        title: 'Alertas y cola FIFO de pedidos',
        summary:
          'Identifica de un vistazo los pedidos atrasados o por vencer según la hora de México (America/Mexico_City), seguimientos CRM vencidos y aprobaciones pendientes.',
        steps: [
          'Revisa primero la tarjeta de pedidos atrasados: se ordenan por fecha de entrada a producción (cola FIFO).',
          'Haz clic en un folio o cliente para abrir directamente su detalle con navegación por URL.',
          'Atiende las solicitudes del portal de clientes o ventas de distribuidores marcadas como POR_APROBAR.',
        ],
        tips: [
          'Usa el atajo Ctrl+K / ⌘K en el encabezado para saltar rápido a cualquier folio, pedido o cliente.',
        ],
        keywords: ['dashboard', 'alertas', 'fifo', 'atrasos', 'atajos', 'resumen'],
      },
      {
        id: 'navegacion-url',
        title: 'Navegación por URL y roles internos',
        summary:
          'Cada pestaña, cotización y cliente se refleja en la barra de direcciones (?tab=, ?cot=, ?cli=) para compartir enlaces internos.',
        steps: [
          'Copia la URL del navegador cuando quieras compartir un pedido o cliente con tu equipo.',
          'El sistema distingue dos roles internos: ADMIN (acceso total y costos) y TIENDA (operación comercial y taller sin costos ni configuración).',
          'Los usuarios CLIENTE y DISTRIBUIDOR solo acceden al portal externo (/portal).',
        ],
        keywords: ['url', 'roles', 'admin', 'tienda', 'portal', 'enlace'],
      },
    ],
  },
  {
    id: 'agenda',
    title: 'Calendario',
    group: 'operacion',
    summary:
      'Calendario unificado derivado en tiempo real con vistas Mes y Agenda, filtros por tipo y barra de atrasos.',
    sections: [
      {
        id: 'tipos-eventos',
        title: 'Eventos unificados del calendario',
        summary:
          'Reúne 12 fuentes vivas sin duplicar registros: tareas, seguimientos CRM, vencimientos de cotizaciones, entradas a producción, entregas compromiso, vencimientos de pago, cobros, entregas realizadas, instalaciones, levantamientos, compras (solo ADMIN) y posventa.',
        steps: [
          'Alterna entre la vista Mes y Agenda desde la barra superior.',
          'Usa los presets rápidos (Comercial, Cobros y entregas, Todo) o activa/desactiva chips individuales.',
          'Los eventos de compras a proveedor (COMPRA) únicamente son visibles para usuarios ADMIN.',
        ],
        tips: [
          'La barra de atrasos muestra pendientes vencidos aunque estés consultando un mes futuro.',
        ],
        keywords: ['calendario', 'agenda', 'mes', 'atrasos', 'instalacion', 'levantamiento', 'compra'],
      },
      {
        id: 'filtros-persistentes',
        title: 'Filtros guardados y acciones rápidas',
        summary:
          'Tus preferencias de vista, tipos visibles y responsable se conservan en el navegador.',
        steps: [
          'Como ADMIN puedes filtrar las tareas por persona responsable.',
          'Haz clic en cualquier evento para saltar al pedido, cliente, caso de garantía o tarea origen.',
        ],
        keywords: ['filtro', 'responsable', 'evento', 'vencido'],
      },
    ],
  },
  {
    id: 'tareas',
    title: 'Tareas',
    group: 'operacion',
    summary:
      'Gestión de pendientes del equipo con subtareas, prioridades, puente al CRM y 8 reglas automáticas idempotentes.',
    sections: [
      {
        id: 'tareas-manuales',
        title: 'Crear y dar seguimiento a tareas',
        summary:
          'Organiza llamadas, visitas, cotizaciones o pendientes internos ligándolos a un cliente o cotización.',
        steps: [
          'Pulsa Nueva tarea (o el botón + Tarea dentro de la ficha de un cliente o pedido).',
          'Define título, tipo, prioridad, fecha límite y responsable.',
          'Agrega subtareas internas y marca cada una conforme avance.',
          'Usa el puente al CRM al completar una tarea ligada a cliente para registrar la interacción en su historial.',
        ],
        keywords: ['tarea', 'subtarea', 'prioridad', 'crm', 'puente', 'completar'],
      },
      {
        id: 'reglas-automaticas',
        title: 'Motor de tareas automáticas (syncAutoTasks)',
        summary:
          'El sistema crea y cierra tareas automáticamente cuando detecta condiciones operativas pendientes.',
        steps: [
          'Seguimientos CRM vencidos o de hoy (FOLLOWUP).',
          'Cotizaciones en borrador sin enviar tras N días (DRAFT).',
          'Cotizaciones enviadas próximas a vencer (EXPIRING).',
          'Solicitudes del portal pendientes (PORTAL_REQUEST).',
          'Ventas de distribuidor por aprobar (DISTRIBUTOR_APPROVAL).',
          'Vencimientos de pago próximos o vencidos (PAYMENT_DUE).',
          'Casos de garantía abiertos sin cita programada (WARRANTY_OPEN).',
          'Levantamientos en obra programados sin realizar (MEASURE).',
        ],
        tips: [
          'Si un usuario cancela manualmente una tarea automática, el motor respeta esa decisión y no la vuelve a abrir.',
        ],
        keywords: ['automatica', 'sync', 'regla', 'followup', 'measure', 'garantia', 'vencimiento'],
      },
    ],
  },
  {
    id: 'cotizador',
    title: 'Cotizador de Cocinas',
    group: 'cotizadores',
    summary:
      'Cotizador en vivo de cocinas y muebles a medida con líneas de producto, acabados, cubiertas y control de descuentos.',
    sections: [
      {
        id: 'armar-cotizacion',
        title: 'Armar una cotización de muebles',
        summary:
          'Selecciona módulos del catálogo por línea (Cocinas, Closets, Lavamanos, etc.) y categoría, ajusta cantidades y define acabado y cubierta.',
        steps: [
          'Selecciona el cliente CRM (o captura los datos del cliente final).',
          'Elige el perfil de acabado (Blanco, Maderado u otros configurados) y, si aplica, el material de cubierta y metros lineales.',
          'Añade los módulos necesarios; el sistema calcula subtotal, IVA y total en MXN.',
          'Guarda la cotización para generar folio automático y poder emitir PDF o Excel.',
        ],
        keywords: ['cotizacion', 'mueble', 'cocina', 'acabado', 'cubierta', 'precio'],
      },
      {
        id: 'descuentos-aprobacion',
        title: 'Tope de descuento TIENDA y aprobación ADMIN',
        summary:
          'Protege los márgenes bloqueando descuentos altos capturados por usuarios TIENDA hasta que un ADMIN los autorice.',
        steps: [
          'El tope configurable vive en Configuración → Tope de descuento TIENDA.',
          'Si TIENDA aplica un descuento superior al tope, la cotización queda pendiente de aprobación: no permite emitir PDF ni convertir a pedido.',
          'Un ADMIN revisa el detalle y pulsa Aprobar descuento o Rechazar con nota opcional.',
        ],
        keywords: ['descuento', 'tope', 'aprobacion', 'margen', 'bloqueo'],
      },
    ],
  },
  {
    id: 'maquila',
    title: 'Maquila',
    group: 'cotizadores',
    summary:
      'Cotizador especializado de corte y encintado con captura de despiece en milímetros, veta y cantos.',
    sections: [
      {
        id: 'captura-despiece',
        title: 'Captura de piezas, veta y cantos',
        summary:
          'Registra las piezas del cliente indicando largo, ancho, material, orientación de veta y lados con cintilla (L1, L2, A1, A2).',
        steps: [
          'Captura cada pieza en milímetros con su cantidad exacta.',
          'Marca la casilla de veta cuando la pieza no deba rotarse al optimizar.',
          'Indica los cantos L1/L2 (largos) y A1/A2 (anchos) para sumar los metros lineales de cintilla.',
          'El sistema calcula tableros estimados, pasadas de corte y servicio de encintado.',
        ],
        tips: [
          'Si aún no optimizas el despiece, la cotización muestra una alerta de cortes/hojas estimados hasta aplicar el plan de corte.',
        ],
        keywords: ['maquila', 'despiece', 'corte', 'cintilla', 'veta', 'cantos', 'mm'],
      },
    ],
  },
  {
    id: 'optimizacion',
    title: 'Optimización y Plan de Corte',
    group: 'cotizadores',
    summary:
      'Motor de corte guillotina para maximizar el aprovechamiento de tableros, calcular retazos y generar la lista de compras.',
    sections: [
      {
        id: 'generar-plan',
        title: 'Generar y consultar planos de corte',
        summary:
          'Se abre desde «Plan y compras» dentro de Cotizaciones y Pedidos (tanto en Maquila como en Muebles).',
        steps: [
          'Abre el detalle o menú de acciones del documento y selecciona Plan de corte y compras.',
          'Ajusta parámetros si es necesario (kerf de sierra, refilado, grosor de canto y retazos mínimos).',
          'Revisa los tableros necesarios, porcentaje de aprovechamiento, merma y herrajes requeridos.',
          'Descarga el PDF de taller con los planos de corte y la lista de compras.',
        ],
        tips: [
          'En Maquila puedes aplicar el plan para actualizar hojas y pasadas reales; en Muebles el plan es informativo y alimenta la lista de compras y el consumo teórico.',
        ],
        keywords: ['optimizacion', 'plan', 'corte', 'guillotina', 'retazo', 'merma', 'kerf', 'compras'],
      },
    ],
  },
  {
    id: 'cotizaciones',
    title: 'Cotizaciones, Pedidos e Instalaciones',
    group: 'operacion',
    summary:
      'Ciclo completo desde la cotización con vigencia hasta el pedido congelado, tablero de instalaciones y consumo real en taller.',
    sections: [
      {
        id: 'vigencia-notas',
        title: 'Vigencia, notas internas y conversión a pedido',
        summary:
          'Al enviar una cotización se congela su fecha de vigencia (validUntil) y las notas internas quedan aisladas del PDF y portal.',
        steps: [
          'Cambia una cotización a ENVIADA para congelar su vigencia comercial.',
          'Si vence, usa Renovar vigencia antes de aceptarla o convertirla en pedido.',
          'Registra comentarios de equipo en Notas internas: nunca se imprimen en el PDF del cliente.',
          'Pulsa Convertir en pedido para asignar un folio consecutivo PED-YYYY-NNNN y congelar precios y despiece.',
        ],
        keywords: ['cotizacion', 'pedido', 'vigencia', 'validuntil', 'nota', 'interna', 'revision', 'congelado'],
      },
      {
        id: 'instalaciones-tablero',
        title: 'Tablero de instalaciones con fotos y firma',
        summary:
          'Disponible en la pestaña Instalaciones dentro de Cotizaciones y en el detalle de cada pedido MUEBLE directo (excluye Maquila y Distribuidores).',
        steps: [
          'Filtra los pedidos por cubeta: Sin agendar, Vencida, Hoy, Próxima y Completada.',
          'Agenda fecha, hora, cuadrilla y materiales necesarios.',
          'Al concluir, sube fotos ANTES y DESPUES, captura el nombre y la firma digital en pantalla y marca Completada.',
          'Todas las fotos y firmas se almacenan en ruta privada autenticada (/api/uploads).',
        ],
        keywords: ['instalacion', 'tablero', 'cuadrilla', 'foto', 'firma', 'antes', 'despues'],
      },
      {
        id: 'consumo-taller',
        title: 'Consumo real vs teórico en taller',
        summary:
          'Dentro del detalle del pedido, la pestaña Consumo compara materiales teóricos (CutPlan o snapshot) contra lo realmente usado en taller.',
        steps: [
          'Pulsa Cargar despiece teórico para poblar tableros, cintilla, cubierta y herrajes base.',
          'Ajusta las cantidades reales usadas y agrega materiales extra si hubo merma o retrabajo.',
          'TIENDA captura cantidades sin ver costos; ADMIN visualiza la desviación en pesos y porcentaje.',
          'Guardar el consumo nunca modifica el precio congelado ni la revisión del pedido vendido.',
        ],
        keywords: ['consumo', 'teorico', 'real', 'taller', 'merma', 'desviacion'],
      },
    ],
  },
  {
    id: 'cobros',
    title: 'Cobros y Cartera',
    group: 'operacion',
    summary:
      'Control de anticipos, vencimientos pactados, pagos recibidos, reversas auditadas y cartera vencida.',
    sections: [
      {
        id: 'registro-pagos',
        title: 'Vencimientos, cobros y reversas',
        summary:
          'Administra los saldos desde la pestaña Cobros o desde la sección Cobros dentro de cada pedido.',
        steps: [
          'Crea el calendario de vencimientos (anticipo, intermedios, liquidación).',
          'Registra cada cobro indicando monto, medio de pago, fecha y referencia.',
          'Para corregir un error, utiliza Revertir en lugar de borrar el movimiento: queda trazabilidad contable completa.',
          'Consulta los pedidos con saldo vencido y exporta el reporte de cobros.',
        ],
        keywords: ['cobro', 'pago', 'anticipo', 'vencimiento', 'reversa', 'saldo', 'cartera'],
      },
    ],
  },
  {
    id: 'posventa',
    title: 'Posventa y Garantías',
    group: 'operacion',
    summary:
      'Atención a incidencias posventa, pólizas de garantía, agenda de visitas técnicas y registro de trabajos correctivos.',
    sections: [
      {
        id: 'casos-garantia',
        title: 'Abrir y resolver casos de garantía',
        summary:
          'Vincula cada incidencia al pedido original, adjunta evidencia fotográfica y programa su atención.',
        steps: [
          'Abre un caso desde la pestaña Posventa o dentro del pedido afectado indicando pieza/línea y cantidad.',
          'Asigna fecha de visita programada para que aparezca en el Calendario y cierre la tarea automática de garantía.',
          'Registra trabajos correctivos y costo interno (visible solo para ADMIN en Reportes).',
          'Marca el caso como RESUELTO cuando quede validado por el cliente.',
        ],
        keywords: ['posventa', 'garantia', 'incidencia', 'poliza', 'correctivo', 'evidencia'],
      },
    ],
  },
  {
    id: 'reportes',
    title: 'Reportes Ejecutivos',
    group: 'operacion',
    summary:
      'Cinco bloques analíticos (ventas, márgenes, conversión, cartera y operación) más desviación de compras/consumo y exportación XLSX.',
    sections: [
      {
        id: 'bloques-reporte',
        title: 'Indicadores y exportación Excel (.xlsx)',
        summary:
          'Filtra por Este mes, Últimos 3 meses, Este año o Todo el histórico usando zona horaria de México.',
        steps: [
          'Revisa ventas por línea (Cocinas, Maquila, Distribuidores) y embudo de conversión por estado.',
          'Consulta flujo real de cobros (restando reversas), cartera viva y principales deudores.',
          'Monitorea atrasos FIFO, entregas parciales e incidencias posventa.',
          'Como ADMIN, revisa además márgenes brutos, costo correctivo y desviación de compras vs consumo real en taller.',
          'Pulsa Exportar XLSX para descargar el libro con 5 hojas formateadas (RESUMEN, VENTAS_LINEA, CONVERSION, CARTERA, OPERACION).',
        ],
        keywords: ['reporte', 'margen', 'excel', 'xlsx', 'venta', 'conversion', 'desviacion'],
      },
    ],
  },
  {
    id: 'clientes',
    title: 'Clientes (CRM)',
    group: 'comercial',
    summary:
      'Directorio de prospectos y clientes con embudo comercial, historial de interacciones, WhatsApp y levantamientos en obra.',
    sections: [
      {
        id: 'embudo-interacciones',
        title: 'Etapas, historial y plantillas de WhatsApp',
        summary:
          'Lleva el control desde Nuevo hasta Ganado o Perdido con recordatorios de seguimiento.',
        steps: [
          'Actualiza la etapa del cliente desde su ficha o vista comercial.',
          'Registra llamadas, WhatsApp, correos, visitas o notas; cada interacción recalcula el último contacto.',
          'Usa el botón WhatsApp para enviar mensajes con plantillas listas y dejar registro automático.',
        ],
        keywords: ['cliente', 'crm', 'etapa', 'interaccion', 'whatsapp', 'seguimiento'],
      },
      {
        id: 'levantamientos-obra',
        title: 'Levantamientos y mediciones en obra',
        summary:
          'Desde la ficha del cliente, el botón Levantamiento agenda visitas de medición, zonas en mm y fotos de obra.',
        steps: [
          'Captura fecha, hora, responsable y dirección de obra.',
          'Agrega tantas zonas medidas como necesites (ancho, alto y fondo en mm) y sube fotografías.',
          'Mientras siga abierta, la visita aparece en el Calendario y genera una tarea automática MEASURE.',
          'Al marcarla REALIZADA, la tarea se cierra automáticamente.',
        ],
        keywords: ['levantamiento', 'medicion', 'obra', 'foto', 'zona', 'mm'],
      },
    ],
  },
  {
    id: 'distribuidores',
    title: 'Distribuidores',
    group: 'comercial',
    summary:
      'Gestión de red de distribuidores, portal externo (/portal) completamente aislado y aprobación de pedidos POR_APROBAR.',
    sections: [
      {
        id: 'flujo-distribuidores',
        title: 'Precios fábrica vs cliente final y portal',
        summary:
          'Los distribuidores cotizan en /portal con su propio descuento sin ver costos internos de la fábrica.',
        steps: [
          'Crea la cuenta de distribuidor y asigna su porcentaje de descuento.',
          'El distribuidor gestiona sus propios clientes finales (EndCustomer) y genera cotizaciones con sobreprecio configurable.',
          'Cuando envía un pedido a fábrica, aparece en el panel interno con estado POR_APROBAR para revisión y autorización.',
        ],
        keywords: ['distribuidor', 'portal', 'descuento', 'aprobar', 'fabrica'],
      },
    ],
  },
  {
    id: 'muebles',
    title: 'Muebles (Catálogo de Módulos)',
    group: 'admin',
    adminOnly: true,
    summary:
      'Administración exclusiva de ADMIN para crear módulos por línea con despieces paramétricos y herrajes asociados.',
    sections: [
      {
        id: 'formulas-parametricas',
        title: 'Líneas de producto y fórmulas de piezas',
        summary:
          'Organiza módulos en líneas (Cocinas, Closets, Lavamanos, etc.) y categorías, usando medidas fijas o fórmulas.',
        steps: [
          'Define ancho, alto, fondo y resta de fondo (depthDeduction).',
          'En cada pieza puedes escribir fórmulas aritméticas seguras para largo y ancho que se evalúan al cotizar.',
          'Asocia herrajes y cantidades por módulo; los documentos ya vendidos conservan su snapshot congelado.',
        ],
        keywords: ['mueble', 'modulo', 'formula', 'parametrica', 'linea', 'herraje'],
      },
    ],
  },
  {
    id: 'catalogo',
    title: 'Catálogo de Materiales y Herrajes',
    group: 'admin',
    adminOnly: true,
    summary:
      'Alta y actualización de tableros, cubiertas, cintillas, herrajes y perfiles de acabado (solo ADMIN).',
    sections: [
      {
        id: 'materiales-perfiles',
        title: 'Tableros, cubiertas y perfiles de acabado',
        summary:
          'Controla costos por hoja, m² o metro lineal, dimensiones de tablero y costos de cintilla.',
        steps: [
          'Marca si un material es de tipo TABLERO o CUBIERTA.',
          'Configura medidas de hoja (largo y ancho en mm) para que el optimizador y el consumo teórico calculen correctamente.',
          'Agrupa combinaciones de cuerpo y frente en perfiles de acabado (FinishProfile).',
        ],
        keywords: ['catalogo', 'material', 'tablero', 'cubierta', 'cintilla', 'herraje', 'costo'],
      },
    ],
  },
  {
    id: 'compras',
    title: 'Compras a Proveedor',
    group: 'admin',
    adminOnly: true,
    summary:
      'Gestión exclusiva de ADMIN para proveedores, órdenes de compra CMP-YYYY-NNNN y comparación estimado vs real.',
    sections: [
      {
        id: 'ordenes-recepcion',
        title: 'Emitir y recibir órdenes de compra',
        summary:
          'Controla compras vinculadas a pedidos o para stock general con folios consecutivos y auditoría.',
        steps: [
          'Da de alta al proveedor en la pestaña Proveedores.',
          'Emite una nueva orden seleccionando partidas del catálogo o captura manual y fecha estimada de entrega.',
          'Las órdenes abiertas aparecen en el Calendario de ADMIN como eventos COMPRA (y se marcan vencidas si pasa la fecha).',
          'Al llegar el material, pulsa Recibir para ajustar cantidades y costos reales facturados; la desviación se refleja en Reportes.',
        ],
        keywords: ['compra', 'proveedor', 'orden', 'cmp', 'recepcion', 'factura', 'costo'],
      },
    ],
  },
  {
    id: 'config',
    title: 'Configuración y Auditoría',
    group: 'admin',
    adminOnly: true,
    summary:
      'Parámetros comerciales, reglas automáticas de tareas, usuarios, respaldos SQLite y bitácora AuditLog (solo ADMIN).',
    sections: [
      {
        id: 'parametros-generales',
        title: 'Precios, plazos, descuentos y reglas de tareas',
        summary:
          'Define factor de venta, IVA, tope de descuento TIENDA, tarifas de corte/encintado y plazos de entrega.',
        steps: [
          'Ajusta Factor de venta, IVA y tarifas de maquila según costos vigentes.',
          'Configura Tope de descuento TIENDA para controlar cuándo se requiere aprobación de ADMIN.',
          'Activa o desactiva cada regla del motor de tareas automáticas (incluida MEASURE para levantamientos).',
        ],
        keywords: ['configuracion', 'iva', 'factor', 'descuento', 'reglas', 'plazo', 'maquila'],
      },
      {
        id: 'usuarios-respaldos-auditoria',
        title: 'Usuarios, respaldos SQLite y AuditLog',
        summary:
          'Administra cuentas internas/portal, descarga respaldos consistentes y revisa la trazabilidad inmutable.',
        steps: [
          'Crea, edita o desactiva usuarios con su rol exacto (ADMIN, TIENDA, CLIENTE, DISTRIBUIDOR).',
          'Genera respaldos SQLite en caliente mediante VACUUM INTO con verificación de integridad.',
          'Consulta la bitácora AuditLog para revisar altas, aprobaciones, compras, consumo y acciones realizadas desde MCP.',
        ],
        keywords: ['configuracion', 'usuario', 'respaldo', 'backup', 'sqlite', 'auditoria', 'auditlog'],
      },
    ],
  },
];

/** Maps every internal TabId in src/app/page.tsx to its corresponding help chapter. */
export const TAB_TO_HELP_CHAPTER: Record<string, string> = {
  inicio: 'inicio',
  agenda: 'agenda',
  tareas: 'tareas',
  cotizador: 'cotizador',
  maquila: 'maquila',
  cotizaciones: 'cotizaciones',
  cobros: 'cobros',
  posventa: 'posventa',
  reportes: 'reportes',
  clientes: 'clientes',
  distribuidores: 'distribuidores',
  muebles: 'muebles',
  catalogo: 'catalogo',
  compras: 'compras',
  config: 'config',
};

/** Accent-insensitive full-text search across visible chapters and sections. */
export function searchHelpManual(query: string, chapters: HelpChapter[]): HelpSearchMatch[] {
  const clean = normalizeHelpText(query);
  if (clean.length < 2) return [];
  const terms = clean.split(' ').filter((t) => t.length >= 2);
  if (terms.length === 0) return [];

  const matches: HelpSearchMatch[] = [];
  for (const ch of chapters) {
    const chapterHay = normalizeHelpText(`${ch.title} ${ch.summary}`);
    for (const sec of ch.sections) {
      const textParts = [
        sec.summary,
        ...(sec.steps ?? []),
        ...(sec.tips ?? []),
      ];
      const sectionHay = normalizeHelpText(
        `${sec.title} ${textParts.join(' ')} ${(sec.keywords ?? []).join(' ')}`
      );
      const combined = `${chapterHay} ${sectionHay}`;
      if (terms.every((t) => combined.includes(t))) {
        const bestText =
          textParts.find((p) => terms.some((t) => normalizeHelpText(p).includes(t))) ?? sec.summary;
        const snippet = bestText.length > 150 ? `${bestText.slice(0, 147)}…` : bestText;
        matches.push({
          chapterId: ch.id,
          chapterTitle: ch.title,
          sectionId: sec.id,
          sectionTitle: sec.title,
          snippet,
        });
      }
    }
  }
  return matches.slice(0, 20);
}
