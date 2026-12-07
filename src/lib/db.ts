import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
  pragmasConfigured?: boolean
}

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: [],
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db

// Los PRAGMAs de SQLite aplican POR CONEXIÓN: si la conexión física se recrea
// (p. ej. tras $disconnect/$connect al restaurar un snapshot), hay que volver a
// aplicarlos. Exportado como función reutilizable para el módulo de respaldos.
export async function applyDbPragmas(): Promise<void> {
  await db.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
  await db.$queryRawUnsafe('PRAGMA synchronous = NORMAL;');
  await db.$queryRawUnsafe('PRAGMA foreign_keys = ON;');
}

// Optimizar SQLite con WAL mode para máxima confiabilidad y cero corrupción
// (una sola vez al cargar el módulo, fire-and-forget para no bloquear el arranque)
if (!globalForPrisma.pragmasConfigured) {
  globalForPrisma.pragmasConfigured = true;
  void applyDbPragmas().catch(() => {});
}