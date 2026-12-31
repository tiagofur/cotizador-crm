export const BASE_URL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:3011').replace(/\/+$/, '');

const TEST_PASS = process.env.E2E_TEST_PASS;
if (!TEST_PASS) {
  throw new Error('E2E_TEST_PASS env var is required');
}

export const CREDENTIALS = {
  ADMIN: { identifier: 'e2e-admin@nahu.test', password: TEST_PASS },
  TIENDA: { identifier: 'e2e-tienda@nahu.test', password: TEST_PASS },
  CLIENTE: { identifier: 'e2e-cliente@nahu.test', password: TEST_PASS },
  DISTRIBUIDOR: { identifier: 'e2e-dist@nahu.test', password: TEST_PASS },
};

let passed = 0;
let failed = 0;

export function check(cond, msg, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failed++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

export function summarizeAndExit(label) {
  console.log(`\n${label}: ${passed} ok, ${failed} fallos`);
  process.exit(failed > 0 ? 1 : 0);
}

export async function apiJson(path, opts = {}) {
  const { method = 'GET', cookie = null, body } = opts;
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text, res };
}

export async function apiLogin(role) {
  const creds = CREDENTIALS[role];
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(creds),
  });
  if (!res.ok) {
    throw new Error(`Login failed for ${role}: HTTP ${res.status} ${await res.text()}`);
  }
  const rawSetCookie = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const match = rawSetCookie.join('; ').match(/nahu_session=[^;]+/);
  if (!match) throw new Error(`Missing nahu_session cookie for ${role}`);
  return match[0];
}

export function attachBrowserGuards(page) {
  const errors = {
    pageErrors: [],
    consoleErrors: [],
    serverErrors: [],
  };

  page.on('pageerror', (err) => {
    errors.pageErrors.push(err.message || String(err));
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      // Ignore intentional 401/403 resource logs during RBAC checks
      if (/Failed to load resource: the server responded with a status of (401|403|409)/.test(txt)) {
        return;
      }
      errors.consoleErrors.push(txt);
    }
  });

  page.on('response', (res) => {
    if (res.status() >= 500) {
      errors.serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  return errors;
}
