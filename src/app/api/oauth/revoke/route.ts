import { NextRequest, NextResponse } from 'next/server';
import { revokeOAuthToken } from '@/lib/server/mcp/oauth';

export async function POST(req: NextRequest) {
  const ct = req.headers.get('content-type') ?? '';
  let token = '';
  if (ct.includes('application/json')) {
    const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    token = typeof json.token === 'string' ? json.token.trim() : '';
  } else {
    const text = await req.text().catch(() => '');
    token = (new URLSearchParams(text).get('token') ?? '').trim();
  }

  if (token) {
    await revokeOAuthToken(token);
  }
  return new NextResponse(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
}
