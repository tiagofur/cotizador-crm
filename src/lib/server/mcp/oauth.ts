/* ============================================================
 * OAuth 2.1 + PKCE core for the embedded MCP server (#63).
 * - Dynamic client registration (RFC 7591)
 * - Authorization server metadata (RFC 8414 / OIDC) & protected resource metadata (RFC 9728)
 * - SHA-256 hashed authorization codes and rotating refresh tokens with reuse revocation
 * - HMAC-SHA256 access tokens (1h) and signed commercial PDF links (7 days)
 * - Static MCP_API_TOKEN fallback (first active ADMIN) for headless setups
 * ============================================================ */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { getAuthSecret, passwordVersion } from '@/lib/server/auth';
import type { SessionUserDTO, UserRole } from '@/lib/types';

export const MCP_ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
export const MCP_AUTH_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const MCP_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MCP_PDF_TOKEN_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

const INTERNAL_ROLES = new Set<string>(['ADMIN', 'TIENDA']);

const DEFAULT_REDIRECT_HOSTS = [
  'claude.ai',
  'claude.com',
  'chatgpt.com',
  'chat.openai.com',
  'gemini.google.com',
];

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function hmacSign(data: string): string {
  return createHmac('sha256', getAuthSecret()).update(data).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Resolves the public origin for OAuth metadata and signed PDF links. */
export function publicBaseUrl(req?: NextRequest): string {
  const configured = process.env.PUBLIC_BASE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (req) {
    const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const fwdHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    if (fwdHost) {
      return `${fwdProto || 'https'}://${fwdHost}`.replace(/\/+$/, '');
    }
    try {
      return new URL(req.url).origin.replace(/\/+$/, '');
    } catch {
      // fall through
    }
  }
  return 'http://localhost:3000';
}

function extraRedirectHosts(): string[] {
  return (process.env.MCP_EXTRA_REDIRECT_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function hostMatches(hostname: string, pattern: string): boolean {
  const h = hostname.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return h === suffix || h.endsWith(`.${suffix}`);
  }
  return h === p || h.endsWith(`.${p}`);
}

/** Validates redirect URIs for dynamic registration and authorization. */
export function isAllowedRedirectUri(rawUri: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUri);
  } catch {
    return false;
  }
  if (url.hash) return false;

  const host = url.hostname.toLowerCase();
  if (url.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]')) {
    return true;
  }
  if (url.protocol === 'https:' && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]')) {
    return true;
  }
  if (url.protocol !== 'https:') return false;

  const allowed = [...DEFAULT_REDIRECT_HOSTS, ...extraRedirectHosts()];
  return allowed.some((p) => hostMatches(host, p));
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!verifier || verifier.length < 43 || verifier.length > 128) return false;
  const computed = createHash('sha256').update(verifier).digest('base64url');
  return safeEqual(computed, challenge);
}

/* ---------- Signed MCP Access Tokens (HMAC-SHA256) ---------- */

interface McpAccessPayload {
  typ: 'mcp_access';
  uid: string;
  role: UserRole;
  gid: string;
  cid: string;
  pv: string;
  scope: string;
  exp: number; // epoch ms
}

export function signMcpAccessToken(input: {
  uid: string;
  role: UserRole;
  gid: string;
  cid: string;
  pv: string;
  scope: string;
  ttlSeconds?: number;
}): string {
  const payload: McpAccessPayload = {
    typ: 'mcp_access',
    uid: input.uid,
    role: input.role,
    gid: input.gid,
    cid: input.cid,
    pv: input.pv,
    scope: input.scope,
    exp: Date.now() + (input.ttlSeconds ?? MCP_ACCESS_TOKEN_TTL_SEC) * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmacSign(`mcp_access:${body}`)}`;
}

export function verifyMcpAccessToken(token: string): McpAccessPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expected = hmacSign(`mcp_access:${body}`);
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as McpAccessPayload;
    if (
      parsed.typ !== 'mcp_access' ||
      !parsed.uid ||
      !parsed.gid ||
      !parsed.pv ||
      !INTERNAL_ROLES.has(parsed.role) ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/* ---------- Signed Commercial PDF Links (7-day TTL) ---------- */

interface PdfTokenPayload {
  typ: 'mcp_pdf';
  qid: string;
  exp: number;
}

export function signPdfToken(quotationId: string, ttlSeconds = MCP_PDF_TOKEN_TTL_SEC): string {
  const payload: PdfTokenPayload = {
    typ: 'mcp_pdf',
    qid: quotationId,
    exp: Date.now() + ttlSeconds * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmacSign(`mcp_pdf:${body}`)}`;
}

export function verifyPdfToken(token: string): { quotationId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expected = hmacSign(`mcp_pdf:${body}`);
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PdfTokenPayload;
    if (parsed.typ !== 'mcp_pdf' || !parsed.qid || Date.now() > parsed.exp) return null;
    return { quotationId: parsed.qid };
  } catch {
    return null;
  }
}

/* ---------- WWW-Authenticate helper (RFC 9728) ---------- */

export function mcpWwwAuthenticate(req: NextRequest): string {
  const base = publicBaseUrl(req);
  return `Bearer realm="mcp", resource_metadata="${base}/.well-known/oauth-protected-resource"`;
}

/* ---------- Request Authentication ---------- */

export type McpAuthResult =
  | { ok: true; user: SessionUserDTO; via: 'oauth' | 'api_token'; grantId: string | null }
  | { ok: false; status: 401 | 403; error: string; wwwAuthenticate?: string };

export async function authenticateMcpRequest(req: NextRequest): Promise<McpAuthResult> {
  const authHeader = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const bearer = match?.[1]?.trim();
  if (!bearer) {
    return {
      ok: false,
      status: 401,
      error: 'Bearer token requerido',
      wwwAuthenticate: mcpWwwAuthenticate(req),
    };
  }

  // Optional static MCP_API_TOKEN fallback (headless scripts / CLI testing)
  const staticToken = process.env.MCP_API_TOKEN?.trim();
  if (staticToken && safeEqual(bearer, staticToken)) {
    const admin = await db.user.findFirst({
      where: { active: true, role: 'ADMIN' },
      orderBy: { createdAt: 'asc' },
    });
    if (!admin) {
      return { ok: false, status: 403, error: 'No hay un usuario ADMIN activo disponible' };
    }
    return {
      ok: true,
      via: 'api_token',
      grantId: null,
      user: {
        id: admin.id,
        name: admin.name,
        role: admin.role as UserRole,
        email: admin.email,
        phone: admin.phone,
        clientId: admin.clientId,
        mustChangePassword: admin.mustChangePassword,
      },
    };
  }

  // OAuth 2.1 HMAC access token
  const payload = verifyMcpAccessToken(bearer);
  if (!payload) {
    return {
      ok: false,
      status: 401,
      error: 'Token inválido o expirado',
      wwwAuthenticate: mcpWwwAuthenticate(req),
    };
  }

  const [user, grant] = await Promise.all([
    db.user.findUnique({ where: { id: payload.uid } }),
    db.oAuthGrant.findUnique({ where: { id: payload.gid } }),
  ]);

  if (!user || !user.active || !INTERNAL_ROLES.has(user.role)) {
    return { ok: false, status: 403, error: 'Usuario sin acceso al conector MCP' };
  }
  if (payload.pv !== passwordVersion(user.passwordHash)) {
    return {
      ok: false,
      status: 401,
      error: 'La sesión MCP fue invalidada por cambio de contraseña',
      wwwAuthenticate: mcpWwwAuthenticate(req),
    };
  }
  if (!grant || grant.userId !== user.id || grant.revokedAt) {
    return {
      ok: false,
      status: 401,
      error: 'Autorización revocada',
      wwwAuthenticate: mcpWwwAuthenticate(req),
    };
  }

  return {
    ok: true,
    via: 'oauth',
    grantId: grant.id,
    user: {
      id: user.id,
      name: user.name,
      role: user.role as UserRole,
      email: user.email,
      phone: user.phone,
      clientId: user.clientId,
      mustChangePassword: user.mustChangePassword,
    },
  };
}

/* ---------- OAuth 2.1 DB Flows ---------- */

export async function registerOAuthClient(input: {
  clientName?: unknown;
  redirectUris?: unknown;
  tokenEndpointAuthMethod?: unknown;
  scope?: unknown;
}): Promise<{ ok: true; client: Record<string, unknown> } | { ok: false; error: string; status: number }> {
  const rawUris = Array.isArray(input.redirectUris) ? input.redirectUris : [];
  const redirectUris = rawUris
    .filter((u): u is string => typeof u === 'string')
    .map((u) => u.trim())
    .filter(Boolean);

  if (redirectUris.length === 0) {
    return { ok: false, error: 'Se requiere al menos un redirect_uri válido', status: 400 };
  }
  for (const uri of redirectUris) {
    if (!isAllowedRedirectUri(uri)) {
      return { ok: false, error: `redirect_uri no permitido: ${uri}`, status: 400 };
    }
  }

  const clientName =
    typeof input.clientName === 'string' && input.clientName.trim()
      ? input.clientName.trim().slice(0, 120)
      : 'Cliente MCP';
  const scope =
    typeof input.scope === 'string' && input.scope.trim() ? input.scope.trim().slice(0, 120) : 'mcp';
  const clientId = `nahu_${randomToken(18)}`;

  const created = await db.oAuthClient.create({
    data: {
      clientId,
      clientName,
      redirectUris: JSON.stringify(redirectUris),
      grantTypes: JSON.stringify(['authorization_code', 'refresh_token']),
      responseTypes: JSON.stringify(['code']),
      tokenEndpointAuthMethod: 'none',
      scope,
    },
  });

  return {
    ok: true,
    client: {
      client_id: created.clientId,
      client_name: created.clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: created.scope,
      client_id_issued_at: Math.floor(created.createdAt.getTime() / 1000),
    },
  };
}

export async function findOAuthClient(clientId: string) {
  const row = await db.oAuthClient.findUnique({ where: { clientId } });
  if (!row) return null;
  let redirectUris: string[] = [];
  try {
    const parsed = JSON.parse(row.redirectUris);
    if (Array.isArray(parsed)) redirectUris = parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    redirectUris = [];
  }
  return { ...row, redirectUriList: redirectUris };
}

export async function createAuthorizationCode(params: {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
}): Promise<string> {
  const code = randomToken(32);
  await db.oAuthGrant.create({
    data: {
      clientId: params.clientId,
      userId: params.userId,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      codeChallengeMethod: params.codeChallengeMethod || 'S256',
      scope: params.scope || 'mcp',
      authCodeHash: sha256Hex(code),
      authCodeExpiresAt: new Date(Date.now() + MCP_AUTH_CODE_TTL_MS),
    },
  });
  return code;
}

export type TokenResult =
  | {
      ok: true;
      access_token: string;
      token_type: 'Bearer';
      expires_in: number;
      refresh_token: string;
      scope: string;
    }
  | { ok: false; error: string; error_description: string; status: number };

export async function exchangeAuthCode(params: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<TokenResult> {
  const codeHash = sha256Hex(params.code);
  const grant = await db.oAuthGrant.findUnique({
    where: { authCodeHash: codeHash },
    include: { user: true },
  });

  if (!grant) {
    return { ok: false, error: 'invalid_grant', error_description: 'Código inválido', status: 400 };
  }

  // Auth code replay detection: revoke the entire grant immediately
  if (grant.authCodeUsedAt) {
    await db.oAuthGrant.update({
      where: { id: grant.id },
      data: { revokedAt: new Date(), refreshTokenHash: null },
    });
    return {
      ok: false,
      error: 'invalid_grant',
      error_description: 'Código ya utilizado; autorización revocada por seguridad',
      status: 400,
    };
  }

  if (grant.revokedAt) {
    return { ok: false, error: 'invalid_grant', error_description: 'Autorización revocada', status: 400 };
  }
  if (!grant.authCodeExpiresAt || grant.authCodeExpiresAt.getTime() < Date.now()) {
    return { ok: false, error: 'invalid_grant', error_description: 'Código expirado', status: 400 };
  }
  if (grant.clientId !== params.clientId || grant.redirectUri !== params.redirectUri) {
    return {
      ok: false,
      error: 'invalid_grant',
      error_description: 'client_id o redirect_uri no coinciden',
      status: 400,
    };
  }
  if (grant.codeChallengeMethod !== 'S256' || !verifyPkceS256(params.codeVerifier, grant.codeChallenge)) {
    return { ok: false, error: 'invalid_grant', error_description: 'code_verifier inválido', status: 400 };
  }
  if (!grant.user.active || !INTERNAL_ROLES.has(grant.user.role)) {
    return {
      ok: false,
      error: 'access_denied',
      error_description: 'Usuario sin acceso interno',
      status: 403,
    };
  }

  const refreshToken = randomToken(32);
  const refreshHash = sha256Hex(refreshToken);

  await db.oAuthGrant.update({
    where: { id: grant.id },
    data: {
      authCodeUsedAt: new Date(),
      refreshTokenHash: refreshHash,
      refreshExpiresAt: new Date(Date.now() + MCP_REFRESH_TTL_MS),
    },
  });

  const accessToken = signMcpAccessToken({
    uid: grant.user.id,
    role: grant.user.role as UserRole,
    gid: grant.id,
    cid: grant.clientId,
    pv: passwordVersion(grant.user.passwordHash),
    scope: grant.scope,
  });

  return {
    ok: true,
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: MCP_ACCESS_TOKEN_TTL_SEC,
    refresh_token: refreshToken,
    scope: grant.scope,
  };
}

export async function rotateRefreshToken(params: {
  refreshToken: string;
  clientId?: string | null;
}): Promise<TokenResult> {
  const hash = sha256Hex(params.refreshToken);

  // First check active grants
  const grant = await db.oAuthGrant.findUnique({
    where: { refreshTokenHash: hash },
    include: { user: true },
  });

  if (!grant) {
    // Reuse detection: check if this hash was already rotated out of any grant
    const candidates = await db.oAuthGrant.findMany({
      where: { usedRefreshHashes: { contains: hash }, revokedAt: null },
      select: { id: true },
    });
    if (candidates.length > 0) {
      await db.oAuthGrant.updateMany({
        where: { id: { in: candidates.map((c) => c.id) } },
        data: { revokedAt: new Date(), refreshTokenHash: null },
      });
    }
    return {
      ok: false,
      error: 'invalid_grant',
      error_description: 'Refresh token inválido, expirado o reutilizado',
      status: 400,
    };
  }

  if (grant.revokedAt) {
    return { ok: false, error: 'invalid_grant', error_description: 'Autorización revocada', status: 400 };
  }
  if (params.clientId && grant.clientId !== params.clientId) {
    return { ok: false, error: 'invalid_grant', error_description: 'client_id no coincide', status: 400 };
  }
  if (!grant.refreshExpiresAt || grant.refreshExpiresAt.getTime() < Date.now()) {
    return { ok: false, error: 'invalid_grant', error_description: 'Refresh token expirado', status: 400 };
  }
  if (!grant.user.active || !INTERNAL_ROLES.has(grant.user.role)) {
    return { ok: false, error: 'access_denied', error_description: 'Usuario sin acceso interno', status: 403 };
  }

  let usedList: string[] = [];
  try {
    const parsed = JSON.parse(grant.usedRefreshHashes);
    if (Array.isArray(parsed)) usedList = parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    usedList = [];
  }
  usedList.push(hash);

  const nextRefresh = randomToken(32);
  const nextRefreshHash = sha256Hex(nextRefresh);

  await db.oAuthGrant.update({
    where: { id: grant.id },
    data: {
      refreshTokenHash: nextRefreshHash,
      refreshExpiresAt: new Date(Date.now() + MCP_REFRESH_TTL_MS),
      usedRefreshHashes: JSON.stringify(usedList.slice(-30)),
    },
  });

  const accessToken = signMcpAccessToken({
    uid: grant.user.id,
    role: grant.user.role as UserRole,
    gid: grant.id,
    cid: grant.clientId,
    pv: passwordVersion(grant.user.passwordHash),
    scope: grant.scope,
  });

  return {
    ok: true,
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: MCP_ACCESS_TOKEN_TTL_SEC,
    refresh_token: nextRefresh,
    scope: grant.scope,
  };
}

export async function revokeOAuthToken(token: string): Promise<void> {
  if (!token) return;
  const hash = sha256Hex(token);
  await db.oAuthGrant.updateMany({
    where: {
      OR: [{ refreshTokenHash: hash }, { authCodeHash: hash }],
      revokedAt: null,
    },
    data: { revokedAt: new Date(), refreshTokenHash: null },
  });
}
