import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, verifyPassword } from '@/lib/server/auth';
import {
  createAuthorizationCode,
  findOAuthClient,
  isAllowedRedirectUri,
} from '@/lib/server/mcp/oauth';

const INTERNAL_ROLES = new Set(['ADMIN', 'TIENDA']);

function escHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function redirectWithParams(baseUri: string, params: Record<string, string>): NextResponse {
  const url = new URL(baseUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return NextResponse.redirect(url.toString(), { status: 302 });
}

function renderConsentHtml(opts: {
  clientName: string;
  clientId: string;
  redirectUri: string;
  state: string;
  scope: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  signedInUser: { name: string; role: string } | null;
  error?: string;
}): string {
  const errBlock = opts.error
    ? `<div style="background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:10px 12px;border-radius:8px;font-size:13px;margin-bottom:14px">${escHtml(opts.error)}</div>`
    : '';
  const loginBlock = opts.signedInUser
    ? `<div style="background:#f5f5f4;border:1px solid #e7e5e4;padding:10px 12px;border-radius:8px;font-size:13px;margin-bottom:14px">
        Sesión activa: <strong>${escHtml(opts.signedInUser.name)}</strong> (${escHtml(opts.signedInUser.role)})
       </div>`
    : `<div style="display:grid;gap:10px;margin-bottom:14px">
        <label style="font-size:12px;font-weight:600;color:#44403c">Correo
          <input name="email" type="email" required autocomplete="username"
            style="display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;border:1px solid #d6d3d1;border-radius:8px;font-size:14px"/>
        </label>
        <label style="font-size:12px;font-weight:600;color:#44403c">Contraseña
          <input name="password" type="password" required autocomplete="current-password"
            style="display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;border:1px solid #d6d3d1;border-radius:8px;font-size:14px"/>
        </label>
       </div>`;

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Autorizar asistente — Nahú Cocinas</title>
</head>
<body style="margin:0;background:#fafaf9;font-family:system-ui,-apple-system,sans-serif;color:#1c1917;display:grid;min-height:100vh;place-items:center;padding:16px">
  <form method="POST" action="/api/oauth/authorize" style="background:#fff;border:1px solid #e7e5e4;border-radius:14px;padding:28px;max-width:420px;width:100%;box-shadow:0 6px 24px rgba(0,0,0,0.06)">
    <div style="background:#2f5d46;color:#f3ecdb;padding:10px 14px;border-radius:8px;margin-bottom:18px;font-weight:700;font-size:15px">
      Nahú Cocinas · Conector MCP
    </div>
    <h1 style="font-size:18px;margin:0 0 8px">Autorizar acceso</h1>
    <p style="font-size:13px;color:#57534e;line-height:1.45;margin:0 0 16px">
      <strong>${escHtml(opts.clientName)}</strong> solicita acceso a las herramientas internas (alcance: <code>${escHtml(opts.scope)}</code>).
    </p>
    ${errBlock}
    ${loginBlock}
    <input type="hidden" name="client_id" value="${escHtml(opts.clientId)}"/>
    <input type="hidden" name="redirect_uri" value="${escHtml(opts.redirectUri)}"/>
    <input type="hidden" name="state" value="${escHtml(opts.state)}"/>
    <input type="hidden" name="scope" value="${escHtml(opts.scope)}"/>
    <input type="hidden" name="code_challenge" value="${escHtml(opts.codeChallenge)}"/>
    <input type="hidden" name="code_challenge_method" value="${escHtml(opts.codeChallengeMethod)}"/>
    <div style="display:flex;gap:10px">
      <button type="submit" name="decision" value="approve"
        style="flex:1;background:#2f5d46;color:#fff;border:0;border-radius:8px;padding:10px 14px;font-weight:600;cursor:pointer">
        Autorizar
      </button>
      <button type="submit" name="decision" value="deny" formnovalidate
        style="background:#fff;color:#57534e;border:1px solid #d6d3d1;border-radius:8px;padding:10px 14px;font-weight:600;cursor:pointer">
        Cancelar
      </button>
    </div>
  </form>
</body>
</html>`;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const clientId = sp.get('client_id')?.trim() ?? '';
  const redirectUri = sp.get('redirect_uri')?.trim() ?? '';
  const responseType = sp.get('response_type')?.trim() ?? '';
  const state = sp.get('state') ?? '';
  const scope = sp.get('scope')?.trim() || 'mcp';
  const codeChallenge = sp.get('code_challenge')?.trim() ?? '';
  const codeChallengeMethod = sp.get('code_challenge_method')?.trim() || 'S256';

  if (responseType !== 'code') {
    return NextResponse.json({ error: 'unsupported_response_type' }, { status: 400 });
  }
  const client = await findOAuthClient(clientId);
  if (!client || !client.redirectUriList.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
    return NextResponse.json({ error: 'invalid_client', error_description: 'client_id o redirect_uri inválido' }, { status: 400 });
  }
  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return NextResponse.json({ error: 'invalid_request', error_description: 'Se requiere PKCE S256' }, { status: 400 });
  }

  const sessionUser = await getAuthUser(req);
  const signedInInternal =
    sessionUser && INTERNAL_ROLES.has(sessionUser.role)
      ? { name: sessionUser.name, role: sessionUser.role }
      : null;

  return new NextResponse(
    renderConsentHtml({
      clientName: client.clientName,
      clientId,
      redirectUri,
      state,
      scope,
      codeChallenge,
      codeChallengeMethod,
      signedInUser: signedInInternal,
    }),
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const ct = req.headers.get('content-type') ?? '';
  let fields: Record<string, string> = {};
  if (ct.includes('application/json')) {
    const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(json)) fields[k] = typeof v === 'string' ? v : '';
  } else {
    const form = await req.formData().catch(() => null);
    if (form) {
      for (const [k, v] of form.entries()) fields[k] = typeof v === 'string' ? v : '';
    }
  }

  const clientId = (fields.client_id ?? '').trim();
  const redirectUri = (fields.redirect_uri ?? '').trim();
  const state = fields.state ?? '';
  const scope = (fields.scope ?? '').trim() || 'mcp';
  const codeChallenge = (fields.code_challenge ?? '').trim();
  const codeChallengeMethod = (fields.code_challenge_method ?? '').trim() || 'S256';
  const decision = (fields.decision ?? 'approve').trim();

  const client = await findOAuthClient(clientId);
  if (!client || !client.redirectUriList.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
    return NextResponse.json({ error: 'invalid_client', error_description: 'client_id o redirect_uri inválido' }, { status: 400 });
  }
  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return NextResponse.json({ error: 'invalid_request', error_description: 'Se requiere PKCE S256' }, { status: 400 });
  }

  if (decision === 'deny') {
    return redirectWithParams(redirectUri, {
      error: 'access_denied',
      ...(state ? { state } : {}),
    });
  }

  // Authenticate via active internal session cookie OR email+password
  let userId: string | null = null;
  const sessionUser = await getAuthUser(req);
  if (sessionUser) {
    if (!INTERNAL_ROLES.has(sessionUser.role)) {
      return redirectWithParams(redirectUri, {
        error: 'access_denied',
        error_description: 'Solo usuarios internos pueden autorizar el conector MCP',
        ...(state ? { state } : {}),
      });
    }
    userId = sessionUser.id;
  } else {
    const email = (fields.email ?? '').trim().toLowerCase();
    const password = fields.password ?? '';
    const dbUser = email ? await db.user.findUnique({ where: { email } }) : null;
    if (!dbUser || !dbUser.active || !(await verifyPassword(password, dbUser.passwordHash))) {
      return new NextResponse(
        renderConsentHtml({
          clientName: client.clientName,
          clientId,
          redirectUri,
          state,
          scope,
          codeChallenge,
          codeChallengeMethod,
          signedInUser: null,
          error: 'Correo o contraseña incorrectos, o cuenta inactiva.',
        }),
        { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }
    if (!INTERNAL_ROLES.has(dbUser.role)) {
      return redirectWithParams(redirectUri, {
        error: 'access_denied',
        error_description: 'Solo usuarios internos (ADMIN/TIENDA) pueden autorizar MCP',
        ...(state ? { state } : {}),
      });
    }
    userId = dbUser.id;
  }

  const code = await createAuthorizationCode({
    clientId,
    userId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    scope,
  });

  return redirectWithParams(redirectUri, {
    code,
    ...(state ? { state } : {}),
  });
}
