import { NextRequest, NextResponse } from 'next/server';
import { publicBaseUrl } from '@/lib/server/mcp/oauth';

export async function GET(req: NextRequest) {
  const base = publicBaseUrl(req);
  return NextResponse.json(
    {
      resource: `${base}/api/mcp`,
      authorization_servers: [base],
      scopes_supported: ['mcp'],
      bearer_methods_supported: ['header'],
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
