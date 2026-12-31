import { NextRequest, NextResponse } from 'next/server';
import { exchangeAuthCode, rotateRefreshToken } from '@/lib/server/mcp/oauth';

export async function POST(req: NextRequest) {
  const ct = req.headers.get('content-type') ?? '';
  let fields: Record<string, string> = {};
  if (ct.includes('application/json')) {
    const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(json)) fields[k] = typeof v === 'string' ? v : '';
  } else {
    const text = await req.text().catch(() => '');
    const sp = new URLSearchParams(text);
    for (const [k, v] of sp.entries()) fields[k] = v;
  }

  const grantType = (fields.grant_type ?? '').trim();
  if (grantType === 'authorization_code') {
    const code = (fields.code ?? '').trim();
    const clientId = (fields.client_id ?? '').trim();
    const redirectUri = (fields.redirect_uri ?? '').trim();
    const codeVerifier = (fields.code_verifier ?? '').trim();
    if (!code || !clientId || !redirectUri || !codeVerifier) {
      return NextResponse.json(
        { error: 'invalid_request', error_description: 'Faltan parámetros requeridos para authorization_code' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const result = await exchangeAuthCode({ code, clientId, redirectUri, codeVerifier });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, error_description: result.error_description },
        { status: result.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      {
        access_token: result.access_token,
        token_type: result.token_type,
        expires_in: result.expires_in,
        refresh_token: result.refresh_token,
        scope: result.scope,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (grantType === 'refresh_token') {
    const refreshToken = (fields.refresh_token ?? '').trim();
    if (!refreshToken) {
      return NextResponse.json(
        { error: 'invalid_request', error_description: 'Falta refresh_token' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const result = await rotateRefreshToken({
      refreshToken,
      clientId: fields.client_id?.trim() || null,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, error_description: result.error_description },
        { status: result.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      {
        access_token: result.access_token,
        token_type: result.token_type,
        expires_in: result.expires_in,
        refresh_token: result.refresh_token,
        scope: result.scope,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { error: 'unsupported_grant_type', error_description: 'Solo authorization_code y refresh_token están soportados' },
    { status: 400, headers: { 'Cache-Control': 'no-store' } }
  );
}
