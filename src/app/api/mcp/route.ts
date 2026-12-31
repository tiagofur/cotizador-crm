import { NextRequest, NextResponse } from 'next/server';
import { authenticateMcpRequest } from '@/lib/server/mcp/oauth';
import { handleMcpRpc, type JsonRpcRequest } from '@/lib/server/mcp/protocol';
import { resolveMcpBaseUrl } from '@/lib/server/mcp/tools';

export async function POST(req: NextRequest) {
  const auth = await authenticateMcpRequest(req);
  if (!auth.ok) {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
    if (auth.wwwAuthenticate) headers['WWW-Authenticate'] = auth.wwwAuthenticate;
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
  }

  let body: JsonRpcRequest;
  try {
    body = (await req.json()) as JsonRpcRequest;
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } },
      { status: 400 }
    );
  }

  const response = await handleMcpRpc(body, {
    user: auth.user,
    baseUrl: resolveMcpBaseUrl(req),
  });

  if (response === null) {
    return new NextResponse(null, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json(response, { headers: { 'Cache-Control': 'no-store' } });
}
