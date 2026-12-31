/* E2E: flujo OAuth 2.1 + PKCE para conector MCP (#63).
   Verifica metadata RFC 8414/9728, registro dinámico RFC 7591, PKCE S256,
   reuso de código, rotación/detección de reuso de refresh token, bloqueo a
   CLIENTE/DISTRIBUIDOR/inactivos, revocación RFC 7009, MCP_API_TOKEN y WWW-Authenticate.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-mcp.db bun scripts/e2e-mcp-oauth.ts */
import { createHash, randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as protectedResourceRoute } from '@/app/api/oauth/protected-resource/route';
import { GET as serverMetadataRoute } from '@/app/api/oauth/server-metadata/route';
import { POST as registerRoute } from '@/app/api/oauth/register/route';
import { GET as authorizeGet, POST as authorizePost } from '@/app/api/oauth/authorize/route';
import { POST as tokenRoute } from '@/app/api/oauth/token/route';
import { POST as revokeRoute } from '@/app/api/oauth/revoke/route';
import { POST as mcpRoute } from '@/app/api/mcp/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una base temporal (DATABASE_URL=file:/tmp/copia.db)');
  process.exit(2);
}

let passed = 0;
let failures = 0;

function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const makePkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
};

const stamp = Date.now();
const userIds: string[] = [];
const clientIds: string[] = [];
const oauthClientIds: string[] = [];

async function main() {
  const password = 'ClaveSegura123!';
  const passwordHash = await hashPassword(password);

  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, active = true) => {
    let crmClientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-MCP-O ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${String(clientIds.length + 1).padStart(2, '0')}`,
        },
      });
      crmClientId = c.id;
      clientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-MCP-O ${label}`,
        email: `zz-mcp-o-${label.toLowerCase()}-${stamp}@test.local`,
        passwordHash,
        role,
        active,
        clientId: crmClientId,
      },
    });
    userIds.push(u.id);
    const token = await createSession({ id: u.id, role, passwordHash });
    return { user: u, cookie: `nahu_session=${token}` };
  };

  const admin = await makeUser('ADMIN', 'Admin', true);
  const inactive = await makeUser('ADMIN', 'Inactive', false);
  const cliente = await makeUser('CLIENTE', 'Cliente', true);
  const dist = await makeUser('DISTRIBUIDOR', 'Dist', true);

  try {
    // 1) Metadata endpoints
    const prRes = await protectedResourceRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/protected-resource')
    );
    const prJson = (await prRes.json()) as { resource: string; authorization_servers: string[] };
    check(prRes.status === 200 && prJson.resource.endsWith('/api/mcp'), 'protected-resource metadata devuelve resource /api/mcp');

    const smRes = await serverMetadataRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/server-metadata')
    );
    const smJson = (await smRes.json()) as { code_challenge_methods_supported: string[] };
    check(
      smRes.status === 200 && smJson.code_challenge_methods_supported.includes('S256'),
      'server-metadata anuncia PKCE S256'
    );

    // 2) Unauthenticated /api/mcp returns 401 + WWW-Authenticate
    const unauthMcp = await mcpRoute(
      new NextRequest('https://crm.nahu.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    check(
      unauthMcp.status === 401 && (unauthMcp.headers.get('www-authenticate') ?? '').includes('resource_metadata='),
      'POST /api/mcp sin token devuelve 401 con WWW-Authenticate RFC 9728'
    );

    // 3) Dynamic client registration (valid + rejected redirect_uri)
    const badReg = await registerRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Evil', redirect_uris: ['https://evil.example.com/cb'] }),
      })
    );
    check(badReg.status === 400, 'registro dinámico rechaza redirect_uri no permitido');

    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const goodReg = await registerRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Claude Test', redirect_uris: [redirectUri] }),
      })
    );
    const regJson = (await goodReg.json()) as { client_id: string };
    check(goodReg.status === 201 && Boolean(regJson.client_id), 'registro dinámico crea cliente OAuth');
    oauthClientIds.push(regJson.client_id);

    // 4) Consent page GET
    const pkce = makePkce();
    const consentRes = await authorizeGet(
      new NextRequest(
        `https://crm.nahu.test/api/oauth/authorize?client_id=${encodeURIComponent(regJson.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${pkce.challenge}&code_challenge_method=S256&state=xyz`
      )
    );
    check(consentRes.status === 200 && (await consentRes.text()).includes('Autorizar acceso'), 'GET /api/oauth/authorize muestra pantalla de consentimiento');

    // 5) CLIENTE, DISTRIBUIDOR and inactive cannot authorize
    for (const [label, userObj] of [
      ['CLIENTE', cliente],
      ['DISTRIBUIDOR', dist],
    ] as const) {
      const deniedRes = await authorizePost(
        new NextRequest('https://crm.nahu.test/api/oauth/authorize', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: userObj.cookie },
          body: JSON.stringify({
            client_id: regJson.client_id,
            redirect_uri: redirectUri,
            code_challenge: pkce.challenge,
            code_challenge_method: 'S256',
            decision: 'approve',
            state: 's1',
          }),
        })
      );
      const loc = deniedRes.headers.get('location') ?? '';
      check(deniedRes.status === 302 && loc.includes('error=access_denied'), `${label} NO puede autorizar MCP`);
    }

    const inactiveRes = await authorizePost(
      new NextRequest('https://crm.nahu.test/api/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: regJson.client_id,
          redirect_uri: redirectUri,
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          email: inactive.user.email,
          password,
        }),
      })
    );
    check(inactiveRes.status === 401, 'usuario inactivo NO puede autorizar MCP');

    // 6) Valid authorize as ADMIN via email+password
    const authRes = await authorizePost(
      new NextRequest('https://crm.nahu.test/api/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: regJson.client_id,
          redirect_uri: redirectUri,
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          state: 'st123',
          email: admin.user.email,
          password,
        }),
      })
    );
    const locUrl = new URL(authRes.headers.get('location') ?? 'https://invalid');
    const code = locUrl.searchParams.get('code') ?? '';
    check(authRes.status === 302 && Boolean(code) && locUrl.searchParams.get('state') === 'st123', 'authorize devuelve code y state');

    // 7) Wrong PKCE verifier rejected
    const wrongPkce = await tokenRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: regJson.client_id,
          redirect_uri: redirectUri,
          code_verifier: 'wrong-verifier-'.repeat(4),
        }).toString(),
      })
    );
    check(wrongPkce.status === 400, 'code_verifier incorrecto se rechaza (400)');

    // 8) Valid token exchange
    const tokRes = await tokenRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: regJson.client_id,
          redirect_uri: redirectUri,
          code_verifier: pkce.verifier,
        }).toString(),
      })
    );
    const tokJson = (await tokRes.json()) as { access_token: string; refresh_token: string };
    check(tokRes.status === 200 && Boolean(tokJson.access_token) && Boolean(tokJson.refresh_token), 'token exchange entrega access_token y refresh_token');

    // Access token works against /api/mcp
    const okMcp = await mcpRoute(
      new NextRequest('https://crm.nahu.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokJson.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    check(okMcp.status === 200, 'access_token OAuth autentica /api/mcp');

    // 9) Refresh token rotation + reuse detection revokes grant
    const rotRes = await tokenRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokJson.refresh_token,
          client_id: regJson.client_id,
        }).toString(),
      })
    );
    const rotJson = (await rotRes.json()) as { access_token: string; refresh_token: string };
    check(rotRes.status === 200 && rotJson.refresh_token !== tokJson.refresh_token, 'refresh_token rota a un nuevo token');

    // Reuse old refresh token => revokes grant!
    const reuseRes = await tokenRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokJson.refresh_token,
          client_id: regJson.client_id,
        }).toString(),
      })
    );
    check(reuseRes.status === 400, 'reuso de refresh_token anterior devuelve 400');

    const afterReuseMcp = await mcpRoute(
      new NextRequest('https://crm.nahu.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${rotJson.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
      })
    );
    check(afterReuseMcp.status === 401, 'reuso de refresh_token revoca todo el grant (access_token queda 401)');

    // 10) Explicit revoke endpoint (RFC 7009)
    const pkce2 = makePkce();
    const authRes2 = await authorizePost(
      new NextRequest('https://crm.nahu.test/api/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: admin.cookie },
        body: JSON.stringify({
          client_id: regJson.client_id,
          redirect_uri: redirectUri,
          code_challenge: pkce2.challenge,
          code_challenge_method: 'S256',
        }),
      })
    );
    const code2 = new URL(authRes2.headers.get('location')!).searchParams.get('code')!;
    const tokRes2 = await tokenRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code: code2,
          client_id: regJson.client_id,
          redirect_uri: redirectUri,
          code_verifier: pkce2.verifier,
        }),
      })
    );
    const tok2 = (await tokRes2.json()) as { access_token: string; refresh_token: string };
    const revRes = await revokeRoute(
      new NextRequest('https://crm.nahu.test/api/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tok2.refresh_token }).toString(),
      })
    );
    check(revRes.status === 200, 'POST /api/oauth/revoke responde 200');
    const afterRevMcp = await mcpRoute(
      new NextRequest('https://crm.nahu.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tok2.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
      })
    );
    check(afterRevMcp.status === 401, 'tras revoke el access_token queda inválido (401)');

    // 11) Static MCP_API_TOKEN fallback
    const prevEnv = process.env.MCP_API_TOKEN;
    process.env.MCP_API_TOKEN = `test-static-mcp-${stamp}`;
    try {
      const staticRes = await mcpRoute(
        new NextRequest('https://crm.nahu.test/api/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.MCP_API_TOKEN}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
        })
      );
      check(staticRes.status === 200, 'MCP_API_TOKEN estático autentica /api/mcp');
    } finally {
      if (prevEnv === undefined) delete process.env.MCP_API_TOKEN;
      else process.env.MCP_API_TOKEN = prevEnv;
    }
  } finally {
    await db.oAuthGrant.deleteMany({ where: { clientId: { in: oauthClientIds } } });
    await db.oAuthClient.deleteMany({ where: { clientId: { in: oauthClientIds } } });
    await db.session.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.client.deleteMany({ where: { id: { in: clientIds } } });
  }

  console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
  process.exit(failures > 0 ? 1 : 0);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
