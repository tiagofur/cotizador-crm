# Conector MCP + OAuth 2.1 embebido — Nahú Cocinas

Este servidor expone las 28 herramientas operativas y comerciales de Nahú Cocinas directamente en `/api/mcp` (Streamable HTTP, JSON-RPC 2.0 sin estado), protegido con **OAuth 2.1 + PKCE (S256)** y registro dinámico de clientes (RFC 7591 / 8414 / 9728).

No requiere microservicios separados ni consume tokens de LLM en el servidor.

## Variables de entorno

```env
# Origen público HTTPS (se usa en metadata OAuth y enlaces firmados de PDF)
PUBLIC_BASE_URL=https://crm.nahucocinas.mx

# Secreto HMAC-SHA256 para cookies, access tokens MCP y enlaces PDF (generar con: openssl rand -hex 32)
AUTH_SECRET=...

# Opcional: token estático para pruebas CLI/headless (actúa como el primer ADMIN activo)
MCP_API_TOKEN=

# Opcional: dominios HTTPS extra permitidos para redirect_uri (separados por coma)
MCP_EXTRA_REDIRECT_HOSTS=
```

## Reverse proxy HTTPS (Caddy)

```caddyfile
crm.nahucocinas.mx {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Forwarded-Proto https
        header_up X-Forwarded-Host {host}
    }
}
```

## Endpoints publicados

- `/.well-known/oauth-protected-resource` → `/api/oauth/protected-resource`
- `/.well-known/oauth-authorization-server` → `/api/oauth/server-metadata`
- `/.well-known/openid-configuration` → `/api/oauth/server-metadata`
- `POST /api/oauth/register` (registro dinámico RFC 7591)
- `GET|POST /api/oauth/authorize` (consentimiento + login + PKCE S256)
- `POST /api/oauth/token` (`authorization_code` y `refresh_token` rotativo)
- `POST /api/oauth/revoke` (RFC 7009)
- `POST /api/mcp` (Streamable HTTP JSON-RPC 2.0)
- `GET /api/mcp/pdf/[token]` (PDF comercial firmado con caducidad de 7 días, sin costos internos)

## Conexión desde clientes IA

### Claude (Web / Escritorio / Móvil)
1. Ve a **Settings → Connectors → Add custom connector**.
2. URL del servidor MCP: `https://crm.nahucocinas.mx/api/mcp`.
3. Inicia sesión con una cuenta interna (`ADMIN` o `TIENDA`) y aprueba el acceso.

### Claude Code
```bash
claude mcp add --transport http nahu-cocinas https://crm.nahucocinas.mx/api/mcp
```

### ChatGPT / Gemini
Agrega un conector MCP HTTP remoto apuntando a `https://crm.nahucocinas.mx/api/mcp` y completa el flujo OAuth 2.1 con una cuenta interna activa.

## Modelo de seguridad

- **Roles permitidos:** únicamente usuarios activos con rol `ADMIN` o `TIENDA`. Las cuentas `CLIENTE` y `DISTRIBUIDOR` quedan bloqueadas en `/api/oauth/authorize`, `/api/oauth/token` y `/api/mcp`.
- **PKCE obligatorio:** solo se acepta `code_challenge_method=S256`.
- **Rotación y detección de reuso:** los códigos y refresh tokens se almacenan como hashes SHA-256. Reutilizar un código o un refresh token ya rotado revoca todo el `OAuthGrant`.
- **Precios y reglas del servidor:** todos los cálculos usan `queries.ts` / `pricing.ts` / `maquila-pricing.ts`, respetando tope de descuento de `TIENDA`, vigencia (`validUntil`) y transiciones válidas.
- **Trazabilidad:** toda escritura deja registro en `AuditLog` con el sufijo `"desde asistente (MCP)"`.
