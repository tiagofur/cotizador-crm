import fs from 'fs';
import path from 'path';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db, applyDbPragmas } from '@/lib/db';

const DB_REL_PATH = 'db/custom.db';
const BACKUP_DIR_REL = 'backups';
// Prisma resuelve las rutas relativas de DATABASE_URL (file:) contra la carpeta
// del schema (prisma/), NO contra el cwd. getDbPath() replica esa regla.
const PRISMA_SCHEMA_DIR = 'prisma';
// Env var (absoluta) para mover la carpeta de respaldos; útil en Docker o tests
const BACKUP_DIR_ENV = 'NAHU_BACKUP_DIR';

const SQLITE_HEADER = 'SQLite format 3\u0000';

export class BackupError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'BackupError';
    this.status = status;
  }
}

export function getDbPath(): string {
  const url = process.env.DATABASE_URL;
  if (typeof url === 'string' && url.startsWith('file:')) {
    const rawPath = url.slice('file:'.length).split('?')[0];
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
  if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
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

/** Literal SQL entre comillas simples (para rutas en VACUUM INTO). */
function sqlString(value: string): string {
  if (value.includes('\0')) {
    throw new BackupError('Ruta de respaldo inválida.', 400);
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Copia consistente de la base viva con VACUUM INTO: incluye lo que aún está en el WAL
 * y no se ve afectada por escrituras concurrentes (a diferencia de copiar el archivo).
 */
async function vacuumInto(targetPath: string): Promise<void> {
  if (fs.existsSync(/*turbopackIgnore: true*/ targetPath)) {
    fs.unlinkSync(/*turbopackIgnore: true*/ targetPath);
  }
  try {
    await db.$executeRawUnsafe(`VACUUM INTO ${sqlString(targetPath)}`);
  } catch (error) {
    if (fs.existsSync(/*turbopackIgnore: true*/ targetPath)) {
      try {
        fs.unlinkSync(/*turbopackIgnore: true*/ targetPath);
      } catch {
        // Ignorar si no se pudo borrar el archivo parcial
      }
    }
    throw error;
  }
}

/** Nombre de snapshot seguro: solo archivo .db plano dentro de la carpeta de respaldos. */
export function isValidSnapshotName(filename: string): boolean {
  return (
    typeof filename === 'string' &&
    filename.length > 0 &&
    path.basename(filename) === filename &&
    !filename.includes('..') &&
    /^[A-Za-z0-9][A-Za-z0-9_.-]*\.db$/.test(filename)
  );
}

/** Verifica que el archivo exista, sea regular y comience con la cabecera SQLite 3. */
export function isSqliteFile(filePath: string): boolean {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(/*turbopackIgnore: true*/ filePath);
  } catch {
    return false;
  }
  if (!stats.isFile() || stats.size < 16) return false;

  const fd = fs.openSync(/*turbopackIgnore: true*/ filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    return bytesRead === 16 && buf.toString('latin1') === SQLITE_HEADER;
  } finally {
    fs.closeSync(fd);
  }
}

function timestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** Crea un snapshot inmediato y consistente de la base de datos con VACUUM INTO */
export async function createDbSnapshot(
  prefix = 'custom',
  options?: { prune?: boolean }
): Promise<SnapshotInfo> {
  const dbPath = getDbPath();
  if (!fs.existsSync(/*turbopackIgnore: true*/ dbPath)) {
    throw new BackupError('El archivo de base de datos no existe.', 404);
  }

  const backupDir = getBackupDir();
  const ts = timestamp();
  let filename = `${prefix}_${ts}.db`;
  // Dos snapshots en el mismo segundo (p. ej. pre_restore seguido de otro) no se pisan
  for (let i = 2; fs.existsSync(/*turbopackIgnore: true*/ path.join(backupDir, filename)); i++) {
    filename = `${prefix}_${ts}_${i}.db`;
  }
  if (!isValidSnapshotName(filename)) {
    throw new BackupError('Prefijo de snapshot inválido.', 400);
  }

  const targetPath = path.join(backupDir, filename);
  await vacuumInto(targetPath);

  const stats = fs.statSync(/*turbopackIgnore: true*/ targetPath);

  // Mantener solo los últimos 20 snapshots (omitir durante restauración hasta terminar)
  if (options?.prune !== false) {
    cleanOldSnapshots(20);
  }

  return {
    filename,
    sizeBytes: stats.size,
    sizeFormatted: formatBytes(stats.size),
    createdAt: stats.mtime.toISOString(),
  };
}

/** Copia consistente de la base para descargarla (archivo temporal oculto que se borra al leerlo). */
export async function exportDbFile(): Promise<Buffer> {
  const dbPath = getDbPath();
  if (!fs.existsSync(/*turbopackIgnore: true*/ dbPath)) {
    throw new BackupError('El archivo de base de datos no existe.', 404);
  }

  const tmpPath = path.join(
    getBackupDir(),
    `.download_${timestamp()}_${process.pid}_${randomBytes(4).toString('hex')}.db`
  );
  try {
    await vacuumInto(tmpPath);
    return fs.readFileSync(/*turbopackIgnore: true*/ tmpPath);
  } finally {
    if (fs.existsSync(/*turbopackIgnore: true*/ tmpPath)) {
      fs.unlinkSync(/*turbopackIgnore: true*/ tmpPath);
    }
  }
}

/** Lista los snapshots disponibles en la carpeta de respaldos */
export function listDbSnapshots(): SnapshotInfo[] {
  const backupDir = getBackupDir();
  const files = fs.readdirSync(/*turbopackIgnore: true*/ backupDir).filter((f) => isValidSnapshotName(f));

  return files
    .map((filename) => {
      const fullPath = path.join(backupDir, filename);
      try {
        const stats = fs.statSync(/*turbopackIgnore: true*/ fullPath);
        if (!stats.isFile()) return null;
        return {
          mtimeMs: stats.mtimeMs,
          info: {
            filename,
            sizeBytes: stats.size,
            sizeFormatted: formatBytes(stats.size),
            createdAt: stats.mtime.toISOString(),
          },
        };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { mtimeMs: number; info: SnapshotInfo } => entry !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.info.filename.localeCompare(a.info.filename))
    .map((entry) => entry.info);
}

/** Elimina backups viejos superando el límite */
function cleanOldSnapshots(keepCount = 20): void {
  const snapshots = listDbSnapshots();
  if (snapshots.length > keepCount) {
    const toDelete = snapshots.slice(keepCount);
    const backupDir = getBackupDir();
    for (const snap of toDelete) {
      try {
        fs.unlinkSync(/*turbopackIgnore: true*/ path.join(backupDir, snap.filename));
      } catch {
        // Ignorar errores al limpiar archivos viejos
      }
    }
  }
}

/** Reemplaza el archivo de la base de forma atómica (con Prisma desconectado). */
async function swapDbFile(source: string): Promise<void> {
  const dbPath = getDbPath();
  // Cerrar las conexiones: SQLite hace checkpoint y libera el WAL antes de tocar el archivo
  await db.$disconnect();
  const staging = `${dbPath}.restoring`;
  try {
    fs.copyFileSync(/*turbopackIgnore: true*/ source, /*turbopackIgnore: true*/ staging);
    // turbopackIgnore: ruta de datos en tiempo de ejecución; sin esto el build traza todo el proyecto
    // (base, respaldos y .env incluidos) dentro de .next/standalone
    for (const extra of [`${dbPath}-wal`, `${dbPath}-shm`]) {
      if (fs.existsSync(/*turbopackIgnore: true*/ extra)) {
        fs.unlinkSync(/*turbopackIgnore: true*/ extra);
      }
    }
    // rename es atómico: nunca queda un custom.db a medio copiar
    fs.renameSync(/*turbopackIgnore: true*/ staging, /*turbopackIgnore: true*/ dbPath);
  } catch (error) {
    if (fs.existsSync(/*turbopackIgnore: true*/ staging)) {
      try {
        fs.unlinkSync(/*turbopackIgnore: true*/ staging);
      } catch {
        // Ignorar errores al limpiar staging
      }
    }
    throw error;
  }
}

async function integrityOk(): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>('PRAGMA integrity_check;');
  return rows.length === 1 && String(Object.values(rows[0])[0]).toLowerCase() === 'ok';
}

/** Restaura la base de datos a partir de un snapshot con validación de integridad y rollback automático */
export async function restoreDbSnapshot(filename: string): Promise<{ restoredFrom: string; preBackup: string }> {
  // 1. Solo se acepta un nombre plano seguro (bloquea path traversal y archivos ocultos)
  if (!isValidSnapshotName(filename)) {
    throw new BackupError(`Nombre de snapshot inválido: ${filename}`, 400);
  }

  const backupDir = getBackupDir();
  const resolvedBackupDir = path.resolve(backupDir);
  const snapshotPath = path.resolve(resolvedBackupDir, filename);

  // 2. Verificar que la ruta final resuelta quede DENTRO del directorio de respaldos
  if (!snapshotPath.startsWith(resolvedBackupDir + path.sep)) {
    throw new BackupError('La ruta del snapshot sale del directorio de respaldos.', 400);
  }
  if (!fs.existsSync(/*turbopackIgnore: true*/ snapshotPath)) {
    throw new BackupError(`El snapshot ${filename} no existe.`, 404);
  }
  // 3. Validar cabecera SQLite antes de tocar la base viva
  if (!isSqliteFile(snapshotPath)) {
    throw new BackupError(`El snapshot ${filename} no es una base de datos SQLite válida.`, 400);
  }

  // 4. Respaldo preventivo consistente sin podar aún (por si snapshotPath es el #20)
  const preBackup = await createDbSnapshot('pre_restore', { prune: false });
  const preBackupPath = path.resolve(resolvedBackupDir, preBackup.filename);

  // 5. Reemplazo atómico, verificación de integridad y re-aplicación de PRAGMAs;
  //    si falla, regresar automáticamente al respaldo preventivo
  try {
    await swapDbFile(snapshotPath);
    await db.$connect();
    if (!(await integrityOk())) {
      throw new Error('integrity_check falló');
    }
    await applyDbPragmas();
  } catch (e) {
    try {
      await swapDbFile(preBackupPath);
      await db.$connect();
      await applyDbPragmas();
    } catch (rollbackError) {
      const reason = e instanceof Error ? e.message : String(e);
      const rbReason = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      throw new Error(
        `No se pudo restaurar ${filename} (${reason}) y falló la recuperación desde ${preBackup.filename} (${rbReason}).`
      );
    }
    cleanOldSnapshots(20);
    const reason = e instanceof Error ? e.message : String(e);
    throw new BackupError(`No se pudo restaurar ${filename} (${reason}); la base quedó como estaba.`, 400);
  }

  cleanOldSnapshots(20);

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
