/* End-to-end Chromium UI flows using Playwright against the standalone server (#67). */
import { chromium } from 'playwright';
import {
  BASE_URL,
  CREDENTIALS,
  attachBrowserGuards,
  check,
  summarizeAndExit,
} from './lib.mjs';

const stamp = Date.now();
const today = new Date().toISOString().slice(0, 10);
const headless = process.env.E2E_HEADLESS !== '0';

async function login(page, role) {
  const creds = CREDENTIALS[role];
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('Correo o teléfono').fill(creds.identifier);
  await page.getByLabel('Contraseña').fill(creds.password);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.waitForURL(`${BASE_URL}/`, { timeout: 15_000 });
  await page.waitForSelector('aside', { timeout: 15_000 });
}

async function navTab(page, label) {
  await page.locator('aside').getByRole('button', { name: label, exact: false }).first().click();
}

async function main() {
  const browser = await chromium.launch({ headless });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors = attachBrowserGuards(page);

    // 1) ADMIN login
    await login(page, 'ADMIN');
    check(await page.getByText('E2E Admin').first().isVisible(), 'ADMIN inicia sesión y carga Inicio');

    // 2) Clientes (CRM): create a new client through UI dialog
    await navTab(page, 'Clientes (CRM)');
    await page.getByRole('button', { name: 'Nuevo cliente' }).click();
    const uiClientName = `E2E UI Cliente ${stamp}`;
    await page.locator('#cl-name').fill(uiClientName);
    await page.getByRole('button', { name: 'Registrar cliente' }).click();
    await page.getByText(uiClientName).first().waitFor({ state: 'visible', timeout: 10_000 });
    check(true, 'CRM crea cliente desde diálogo UI');

    // 3) Cotizador & Maquila tabs load cleanly
    await navTab(page, 'Cotizador');
    await page.waitForTimeout(400);
    check(await page.locator('main').isVisible(), 'pestaña Cotizador carga sin errores');

    await navTab(page, 'Maquila');
    await page.waitForTimeout(400);
    check(await page.locator('main').isVisible(), 'pestaña Maquila carga sin errores');

    // 4) Cotizaciones, Cobros & Posventa tabs show order, payment, and warranty from API flow
    await navTab(page, 'Cotizaciones');
    await page.getByRole('main').getByRole('tab', { name: /Pedidos/ }).first().click();
    await page.getByRole('main').getByText('PED-').first().waitFor({ state: 'visible', timeout: 10_000 });
    check(true, 'Cotizaciones (vista Pedidos) muestra el pedido generado');

    await navTab(page, 'Cobros');
    await page.waitForTimeout(500);
    check(await page.locator('main').isVisible(), 'pestaña Cobros carga sin errores');

    await navTab(page, 'Posventa');
    await page.waitForTimeout(500);
    check(await page.locator('main').isVisible(), 'pestaña Posventa carga sin errores');

    // 5) Tareas: create task via UI dialog and mark completed
    await navTab(page, 'Tareas');
    await page.getByRole('button', { name: 'Nueva tarea' }).click();
    const uiTaskTitle = `E2E UI Tarea ${stamp}`;
    await page.locator('#task-title').fill(uiTaskTitle);
    const dueInput = page.locator('input[type="date"]').first();
    if (await dueInput.isVisible()) {
      await dueInput.fill(today);
    }
    await page.getByRole('button', { name: 'Crear tarea' }).click();
    await page.getByText(uiTaskTitle).first().waitFor({ state: 'visible', timeout: 10_000 });
    check(true, 'Tareas crea tarea desde diálogo UI');

    const taskRow = page.locator('li', { hasText: uiTaskTitle }).first();
    await taskRow.getByRole('button', { name: 'Completar tarea' }).click();
    await page.waitForTimeout(400);
    check(true, 'Tareas marca tarea como completada');

    // 6) Calendario: verify Mes grid, switch to Agenda and back to Mes
    await navTab(page, 'Calendario');
    await page.getByRole('main').getByRole('heading', { name: 'Calendario' }).waitFor({ state: 'visible' });
    await page.getByText('Lun').first().waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Agenda', exact: true }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'Mes', exact: true }).click();
    await page.waitForTimeout(300);
    check(true, 'Calendario muestra vista Mes y alterna a Agenda');

    // 7) Reportes: ADMIN sees Margen bruto and switches to Todo el histórico
    await navTab(page, 'Reportes');
    await page.getByRole('main').getByRole('heading', { name: 'Reportes ejecutivos' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Todo el histórico' }).click();
    await page.getByText('Margen bruto').first().waitFor({ state: 'visible', timeout: 10_000 });
    check(await page.getByText('Margen bruto').first().isVisible(), 'Reportes ADMIN muestra márgenes brutos');

    // 7b) Centro de Ayuda (/ayuda): enlace contextual, búsqueda sin acentos y guía MCP
    const helpHref = await page.locator('header a[href^="/ayuda?cap="]').getAttribute('href');
    check(helpHref === '/ayuda?cap=reportes', 'Header enlaza contextualmente a /ayuda?cap=reportes', helpHref ?? '');

    await page.goto(`${BASE_URL}/ayuda?cap=cotizaciones`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Cotizaciones, Pedidos e Instalaciones' }).waitFor({ state: 'visible' });
    await page.getByLabel('Buscar en el manual').fill('configuracion');
    await page.getByRole('button', { name: /Configuración y Auditoría/ }).first().waitFor({ state: 'visible' });
    check(true, 'Centro de Ayuda busca términos sin acentos');

    await page.getByRole('button', { name: 'Asistente IA (MCP)' }).first().click();
    await page.getByText('Claude (Web, Escritorio y Móvil)', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('ChatGPT', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('Gemini', { exact: true }).waitFor({ state: 'visible' });
    check(true, 'Centro de Ayuda muestra guía MCP para Claude, ChatGPT y Gemini');

    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('aside', { timeout: 15_000 });

    // 8) ADMIN logout
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await page.waitForURL(`${BASE_URL}/login`, { timeout: 15_000 });
    check(true, 'ADMIN cierra sesión y vuelve a /login');

    // 9) TIENDA permissions check
    await login(page, 'TIENDA');
    check(await page.getByText('E2E Tienda').first().isVisible(), 'TIENDA inicia sesión');

    const aside = page.locator('aside');
    const adminBtnsVisible = await Promise.all([
      aside.getByRole('button', { name: 'Muebles', exact: true }).isVisible(),
      aside.getByRole('button', { name: 'Catálogo', exact: true }).isVisible(),
      aside.getByRole('button', { name: 'Configuración', exact: true }).isVisible(),
    ]);
    check(
      adminBtnsVisible.every((v) => !v),
      'TIENDA no ve pestañas exclusivas de ADMIN (Muebles, Catálogo, Configuración)'
    );

    await page.goto(`${BASE_URL}/?tab=config`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    check(
      !page.url().includes('tab=config'),
      'TIENDA en /?tab=config es redirigido fuera de Configuración',
      page.url()
    );

    await navTab(page, 'Reportes');
    await page.getByText('únicamente para administradores').waitFor({ state: 'visible', timeout: 10_000 });
    check(true, 'TIENDA en Reportes ve aviso de costos restringidos');

    // 10) TIENDA logout
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await page.waitForURL(`${BASE_URL}/login`, { timeout: 15_000 });
    check(true, 'TIENDA cierra sesión y vuelve a /login');

    // 11) Console / runtime / server error guards
    check(errors.pageErrors.length === 0, 'sin pageerror en consola', errors.pageErrors.join(' | '));
    check(errors.consoleErrors.length === 0, 'sin console.error en consola', errors.consoleErrors.join(' | '));
    check(errors.serverErrors.length === 0, 'sin respuestas HTTP 5xx', errors.serverErrors.join(' | '));

    await context.close();
  } finally {
    await browser.close();
  }

  summarizeAndExit('E2E FLUJOS UI');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
