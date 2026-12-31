import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Red de seguridad: los datos y secretos locales nunca entran a la salida standalone
  outputFileTracingExcludes: {
    "*": ["db/**", "backups/**", "upload/**", ".env*", ".auth-secret", "*.log", "tool-results/**"],
  },
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // Solo en `npm run dev`: orígenes extra (p. ej. la IP de la máquina para probar desde el celular)
  // que pueden usar los recursos de desarrollo. DEV_ORIGINS="10.1.1.156,mi-mac.local" en .env
  allowedDevOrigins: (process.env.DEV_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/oauth/protected-resource",
      },
      {
        source: "/.well-known/oauth-protected-resource/:path*",
        destination: "/api/oauth/protected-resource",
      },
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/api/oauth/server-metadata",
      },
      {
        source: "/.well-known/oauth-authorization-server/:path*",
        destination: "/api/oauth/server-metadata",
      },
      {
        source: "/.well-known/openid-configuration",
        destination: "/api/oauth/server-metadata",
      },
    ];
  },
};

export default nextConfig;
