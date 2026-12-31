import { NextRequest, NextResponse } from 'next/server';
import { registerOAuthClient } from '@/lib/server/mcp/oauth';

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'invalid_client_metadata', error_description: 'JSON inválido' },
      { status: 400 }
    );
  }

  const res = await registerOAuthClient({
    clientName: body.client_name,
    redirectUris: body.redirect_uris,
    tokenEndpointAuthMethod: body.token_endpoint_auth_method,
    scope: body.scope,
  });
  if (!res.ok) {
    return NextResponse.json(
      { error: 'invalid_redirect_uri', error_description: res.error },
      { status: res.status }
    );
  }
  return NextResponse.json(res.client, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}
