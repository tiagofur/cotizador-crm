import fs from 'fs';
import path from 'path';
import { Prisma } from '@prisma/client';
import { db, applyDbPragmas } from '@/lib/db';

const DB_REL_PATH = 'db/custom.db';
const BACKUP_DIR_REL = 'backups';
// Prisma resuelve las rutas relativas de DATABASE_URL (file:) contra la carpeta
// del schema (prisma/), NO contra el cwd. getDbPath() replica esa regla.
const PRISMA_SCHEMA_DIR = 'prisma';
// Env var (absoluta) para mover la carpeta de respaldos; útil en Docker o tests
const BACKUP_DIR_ENV = 'NAHU_BACKUP_DIR';

export function getDbPath(): string {
  const url = process.env.DATABASE_URL;
  if (typeof url === 'string' && url.startsWith('file:')) {
    const rawPath = url.slice('file:'.length);
    if (rawPath) {
      // Absoluta se usa tal cual; relativa se resuelve contra el directorio del
      // schema (prisma/), igual que hace Prisma internamente con file: URLs.
      return path.isAbsolute(rawPath)
        ? path.normalize(rawPath)
        : path.resolve(process.cwd(), PRISMA_SCHEMA_DIR, rawPath);
    }
  }
  // Fallback: comportamiento histórico si DATABASE_URL falta o no es parseable
  return path.join(process.cwd(), DB_REL_PATH);
}

export function getBackupDir(): string {
  const override = process.env[BACKUP_DIR_ENV];
  // Solo se acepta ruta absoluta: una relativa dependería del cwd del proceso
  // y podría terminar apuntando a un lugar equivocado dentro del contenedor.
  const dir =
    typeof override === 'string' && path.isAbsolute(override)
      ? path.normalize(override)
      : path.join(process.cwd(), BACKUP_DIR_REL);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export interface SnapshotInfo {
  filename: string;
  sizeBytes: number;
  sizeFormatted: string;
  createdAt: string;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/** Fuerza un checkpoint de WAL para vaciar las páginas pendientes al archivo principal */
export async function forceWalCheckpoint(): Promise<void> {
  try {
    await db.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Si falla el checkpoint directo, continuar con la copia/lectura normal
  }
}

/** Crea un snapshot inmediato del archivo de base de datos */
export async function createDbSnapshot(prefix = 'custom'): Promise<SnapshotInfo> {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    throw new Error('El archivo de base de datos no existe.');
  }

  // Forzar checkpoint de WAL en SQLite para garantizar que todas las páginas estén en el archivo principal
  await forceWalCheckpoint();

  const backupDir = getBackupDir();
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const filename = `${prefix}_${timestamp}.db`;
  const targetPath = path.join(backupDir, filename);

  fs.copyFileSync(dbPath, targetPath);

  const stats = fs.statSync(targetPath);

  // Mantener solo los últimos 20 snapshots
  cleanOldSnapshots(20);

  return {
    filename,
    sizeBytes: stats.size,
    sizeFormatted: formatBytes(stats.size),
    createdAt: stats.mtime.toISOString(),
  };
}

/** Lista los snapshots disponibles en la carpeta de respaldos */
export function listDbSnapshots(): SnapshotInfo[] {
  const backupDir = getBackupDir();
  const files = fs.readdirSync(backupDir).filter((f) => f.endsWith('.db'));

  return files
    .map((filename) => {
      const fullPath = path.join(backupDir, filename);
      try {
        const stats = fs.statSync(fullPath);
        return {
          filename,
          sizeBytes: stats.size,
          sizeFormatted: formatBytes(stats.size),
          createdAt: stats.mtime.toISOString(),
        };
      } catch {
        return null;
      }
    })
    .filter((s): s is SnapshotInfo => s !== null)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

/** Elimina backups viejos superando el límite */
function cleanOldSnapshots(keepCount = 20): void {
  const snapshots = listDbSnapshots();
  if (snapshots.length > keepCount) {
    const toDelete = snapshots.slice(keepCount);
    const backupDir = getBackupDir();
    for (const snap of toDelete) {
      try {
        fs.unlinkSync(path.join(backupDir, snap.filename));
      } catch {
        // Ignorar errores al limpiar archivos viejos
      }
    }
  }
}

/** Restaura la base de datos a partir de un snapshot con respaldo preventivo previo */
export async function restoreDbSnapshot(filename: string): Promise<{ restoredFrom: string; preBackup: string }> {
  const backupDir = getBackupDir();

  // 1. Solo se acepta un nombre plano de archivo: sin separadores ni ".."
  //    (bloquea path traversal tipo ../../etc/hosts)
  if (
    typeof filename !== 'string' ||
    !filename ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('..') ||
    path.basename(filename) !== filename
  ) {
    throw new Error(`Nombre de snapshot inválido: ${filename}`);
  }

  // 2. Debe ser uno de los archivos que este módulo lista del directorio de respaldos
  if (!listDbSnapshots().some((snap) => snap.filename === filename)) {
    throw new Error(`El snapshot ${filename} no existe o no está registrado en el directorio de respaldos.`);
  }

  // 3. Verificar que la ruta final resuelta quede DENTRO del directorio de respaldos
  const resolvedBackupDir = path.resolve(backupDir);
  const snapshotPath = path.resolve(resolvedBackupDir, filename);
  if (!snapshotPath.startsWith(resolvedBackupDir + path.sep)) {
    throw new Error('La ruta del snapshot sale del directorio de respaldos.');
  }
  if (!fs.existsSync(snapshotPath)) {
    throw new Error(`El snapshot ${filename} no existe.`);
  }

  // 4. Crear respaldo preventivo antes de sobrescribir
  const preBackup = await createDbSnapshot('pre_restore');

  // 5. Reemplazo seguro: vaciar el WAL a disco, desconectar Prisma para liberar
  //    el archivo, copiar el snapshot encima y borrar -wal/-shm viejos
  const dbPath = getDbPath();
  await forceWalCheckpoint();
  await db.$disconnect();
  try {
    fs.copyFileSync(snapshotPath, dbPath);

    // 6. Eliminar archivos WAL y SHM temporales si existen para que SQLite lea limpio
    for (const suffix of ['-wal', '-shm']) {
      const stalePath = `${dbPath}${suffix}`;
      if (fs.existsSync(stalePath)) fs.unlinkSync(stalePath);
    }
  } finally {
    // 7. Reconectar y re-aplicar PRAGMAs: son por conexión y solo se aplicaron
    //    al arranque del módulo; NO sobreviven al $disconnect
    await db.$connect();
    await applyDbPragmas();
  }

  return {
    restoredFrom: filename,
    preBackup: preBackup.filename,
  };
}

// Includes "ricos" que conserva el export para mantener el formato histórico
// (lo demás se exporta plano; el contenido completo es el mismo)
const JSON_EXPORT_INCLUDES: Record<string, Record<string, true>> = {
  furniture: { pieces: true, hardwareItems: true },
  client: { interactions: true },
  quotation: { items: true, revisions: true },
};

// Modelos excluidos del export JSON y por qué (User filtra hashes de contraseña)
const JSON_EXPORT_EXCLUDED_MODELS: Record<string, string> = {
  User: 'Contiene passwordHash; se excluye a propósito para no filtrar credenciales.',
  Session: 'Sesiones efímeras del navegador; se excluyen para no exportar identificadores ni metadatos de acceso.',
};

/** Nombre del delegate de Prisma para un modelo (primera letra en minúscula) */
function delegateNameFor(modelName: string): string {
  return modelName.charAt(0).toLowerCase() + modelName.slice(1);
}

/** Exportación completa a JSON: TODAS las tablas derivadas del schema de Prisma
 *  (Prisma.dmmf), excepto las excluidas explícitamente. Así los modelos futuros
 *  no quedan fuera del export por olvido. */
export async function exportDatabaseJson() {
  const modelNames = Prisma.dmmf.datamodel.models.map((model) => model.name);
  const excludedModels = modelNames.filter((name) => name in JSON_EXPORT_EXCLUDED_MODELS);
  const exportedModels = modelNames.filter((name) => !(name in JSON_EXPORT_EXCLUDED_MODELS));

  const delegates = db as unknown as Record<
    string,
    { findMany: (args?: { include?: Record<string, true> }) => Promise<unknown[]> }
  >;

  const entries = await Promise.all(
    exportedModels.map(async (modelName) => {
      const delegate = delegateNameFor(modelName);
      const include = JSON_EXPORT_INCLUDES[delegate];
      const rows = delegates[delegate]
        ? await delegates[delegate].findMany(include ? { include } : undefined)
        : [];
      return [delegate, rows] as const;
    })
  );

  return {
    exportedAt: new Date().toISOString(),
    version: '2.0',
    app: 'Cotizador CRM Nahú Cocinas',
    // Metadato explícito: qué modelos se excluyeron y por qué
    excludedModels: {
      models: excludedModels,
      reason: 'User y Session contienen credenciales o metadatos de acceso; se excluyen para no filtrarlos.',
      details: JSON_EXPORT_EXCLUDED_MODELS,
    },
    counts: Object.fromEntries(entries.map(([key, rows]) => [key, rows.length])),
    data: Object.fromEntries(entries),
  };
}

/** Información de salud y tamaño de la base de datos */
export async function getDbHealth() {
  const dbPath = getDbPath();
  const exists = fs.existsSync(dbPath);
  let sizeFormatted = '0 B';
  let sizeBytes = 0;

  if (exists) {
    const stats = fs.statSync(dbPath);
    sizeBytes = stats.size;
    sizeFormatted = formatBytes(stats.size);
  }

  let journalMode = 'unknown';
  try {
    const res: unknown = await db.$queryRawUnsafe('PRAGMA journal_mode;');
    if (Array.isArray(res) && res[0] && typeof res[0] === 'object') {
      journalMode = String(Object.values(res[0])[0]);
    }
  } catch {
    // Ignorar si falla
  }

  const [clientsCount, quotationsCount, furnitureCount] = await Promise.all([
    db.client.count().catch(() => 0),
    db.quotation.count().catch(() => 0),
    db.furniture.count().catch(() => 0),
  ]);

  return {
    exists,
    sizeBytes,
    sizeFormatted,
    journalMode,
    isWal: journalMode.toLowerCase() === 'wal',
    counts: {
      clients: clientsCount,
      quotations: quotationsCount,
      furniture: furnitureCount,
    },
  };
}
