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
};

export default nextConfig;
