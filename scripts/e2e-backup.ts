/* E2E de respaldos SQLite consistentes con VACUUM INTO e integridad (Issue #51).
   Cubre isValidSnapshotName, permisos de /api/backup, snapshot en caliente con WAL,
   descarga consistente (?download=db), restauración verificable con pre_restore_*,
   rechazo de archivos inválidos/no-SQLite/corruptos con rollback automático y
   verificación de scripts/backup-db.sh usando shims temporales en /tmp.
   Datos temporales ZZ-E2E Backup que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-backup.ts */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { NextRequest } from 'next/server';
import { db, applyDbPragmas } from '@/lib/db';
import { SESSION_COOKIE, createSession, hashPassword } from '@/lib/server/auth';
import {
  createDbSnapshot,
  isSqliteFile,
  isValidSnapshotName,
  listDbSnapshots,
} from '@/lib/server/backup';
import { GET as backupGet, POST as backupPost } from '@/app/api/backup/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una COPIA (DATABASE_URL=file:/ruta/copia.db)');
  process.exit(2);
}

let failures = 0;
let passed = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const req = (method: string, urlPath: string, cookie?: string | null, body?: unknown) =>
  new NextRequest(`http://localhost${urlPath}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const SQLITE_HEADER = 'SQLite format 3\u0000';

function hasBinary(name: string): string | null {
  const res = spawnSync('which', [name], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  const binPath = res.stdout.trim().split('\n')[0];
  return binPath || null;
}

function runSqlite(dbFile: string, sql: string): string {
  const res = spawnSync('sqlite3', [dbFile, sql], { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`sqlite3 falló (${res.status}): ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function corruptCopy(sourcePath: string, targetPath: string): void {
  const buf = fs.readFileSync(sourcePath);
  const end = Math.min(buf.length, 8192);
  // Preserva la cabecera de 16 bytes "SQLite format 3\0" para ejercitar el rollback tras integrity_check
  for (let i = 100; i < end; i++) {
    buf[i] = 0xff;
  }
  fs.writeFileSync(targetPath, buf);
}

async function readPragmaInt(pragma: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(`PRAGMA ${pragma};`);
  return Number(rows[0] ? Object.values(rows[0])[0] : -1);
}

async function readPragmaString(pragma: string): Promise<string> {
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(`PRAGMA ${pragma};`);
  return String(rows[0] ? Object.values(rows[0])[0] : '').toLowerCase();
}

async function testBackupScript(tmpRoot: string, stamp: string, validSnapshotPath: string) {
  const scriptPath = path.resolve(process.cwd(), 'scripts/backup-db.sh');

  // 1. Sintaxis bash
  const syntaxRes = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
  check(syntaxRes.status === 0, 'bash -n scripts/backup-db.sh pasa sin errores', syntaxRes.stderr.trim());

  // 2. Caso sin sqlite3 en PATH: debe fallar explícitamente sin fallback silencioso
  const noSqliteBin = path.join(tmpRoot, 'no-sqlite-bin');
  fs.mkdirSync(noSqliteBin, { recursive: true });
  const basicBins = [
    'bash', 'date', 'mkdir', 'grep', 'mktemp', 'rm', 'mv',
    'du', 'cut', 'ls', 'wc', 'tail', 'xargs', 'cat', 'cp', 'env',
  ];
  for (const bin of basicBins) {
    const resolved = hasBinary(bin);
    if (resolved) {
      fs.symlinkSync(resolved, path.join(noSqliteBin, bin));
    }
  }
  const fakeDockerNoSql = path.join(noSqliteBin, 'docker');
  fs.writeFileSync(
    fakeDockerNoSql,
    '#!/usr/bin/env bash\nif [ "${1:-}" = "ps" ]; then echo "nahu-cocinas"; exit 0; fi\nexit 1\n',
    { mode: 0o755 }
  );
  const outNoSql = path.join(tmpRoot, 'out-no-sqlite');
  const noSqlRes = spawnSync('/bin/bash', [scriptPath, outNoSql], {
    env: { PATH: noSqliteBin, HOME: tmpRoot, NODE_ENV: 'test' },
    encoding: 'utf8',
  });
  const noSqlOutput = `${noSqlRes.stdout}\n${noSqlRes.stderr}`;
  check(noSqlRes.status !== 0, 'backup-db.sh falla explícitamente si falta sqlite3');
  check(/sqlite3/i.test(noSqlOutput), 'backup-db.sh informa que falta sqlite3', noSqlOutput.trim());
  const noSqlFiles = fs.existsSync(outNoSql) ? fs.readdirSync(outNoSql).filter((f) => f.endsWith('.db')) : [];
  check(noSqlFiles.length === 0, 'backup-db.sh sin sqlite3 no deja copias .db');

  // 3. Caso con sqlite3: WAL activo + integrity_check + rechazo de BD corrupta
  if (!hasBinary('sqlite3')) {
    console.log('omitido — sqlite3 no disponible para pruebas de ejecución de backup-db.sh');
    return;
  }

  const fakeDockerBin = path.join(tmpRoot, 'fake-docker-bin');
  fs.mkdirSync(fakeDockerBin, { recursive: true });
  const fakeDocker = path.join(fakeDockerBin, 'docker');
  fs.writeFileSync(
    fakeDocker,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [ "${1:-}" = "ps" ]; then',
      '  echo "nahu-cocinas"',
      '  exit 0',
      'fi',
      'if [ "${1:-}" = "cp" ]; then',
      '  src="${2#*:}"',
      '  dst="$3"',
      '  base="${src##*/}"',
      '  if [ -f "${FAKE_DB_DIR}/${base}" ]; then',
      '    cp "${FAKE_DB_DIR}/${base}" "$dst"',
      '    exit 0',
      '  fi',
      '  exit 1',
      'fi',
      'exit 1',
      '',
    ].join('\n'),
    { mode: 0o755 }
  );

  const srcDbDir = path.join(tmpRoot, 'src-wal-db');
  fs.mkdirSync(srcDbDir, { recursive: true });
  const srcDbFile = path.join(srcDbDir, 'custom.db');
  const walValue = `wal-only-${stamp}`;
  runSqlite(srcDbFile, "PRAGMA journal_mode = WAL; CREATE TABLE t_wal (val TEXT);");

  // Mantener una conexión sqlite3 abierta con autocheckpoint=0 para que el INSERT permanezca en -wal
  const writer = spawn('sqlite3', [srcDbFile], { stdio: ['pipe', 'pipe', 'pipe'] });
  const ready = new Promise<void>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('timeout esperando sqlite3 WAL')), 5000);
    writer.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    writer.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    writer.on('exit', (code) => {
      if (!out.includes('READY')) {
        clearTimeout(timer);
        reject(new Error(`sqlite3 salió antes de READY (${code})`));
      }
    });
  });
  writer.stdin.write(
    `PRAGMA wal_autocheckpoint = 0;\nINSERT INTO t_wal (val) VALUES ('${walValue}');\nSELECT 'READY';\n`
  );

  try {
    await ready;
    const walPath = `${srcDbFile}-wal`;
    check(fs.existsSync(walPath) && fs.statSync(walPath).size > 0, 'BD fuente tiene datos pendientes en -wal');

    const outOk = path.join(tmpRoot, 'out-ok');
    const okRes = spawnSync('/bin/bash', [scriptPath, outOk], {
      env: {
        ...process.env,
        PATH: `${fakeDockerBin}:${process.env.PATH ?? ''}`,
        FAKE_DB_DIR: srcDbDir,
      },
      encoding: 'utf8',
    });
    check(okRes.status === 0, 'backup-db.sh crea snapshot consistente desde BD + WAL', okRes.stderr.trim());
    const okFiles = fs.existsSync(outOk) ? fs.readdirSync(outOk).filter((f) => /^custom_.*\.db$/.test(f)) : [];
    check(okFiles.length === 1, 'backup-db.sh genera exactamente un archivo custom_*.db');
    if (okFiles.length === 1) {
      const produced = path.join(outOk, okFiles[0]);
      check(runSqlite(produced, 'PRAGMA integrity_check;') === 'ok', 'snapshot de backup-db.sh pasa integrity_check');
      const count = runSqlite(produced, `SELECT count(*) FROM t_wal WHERE val = '${walValue}';`);
      check(count === '1', 'snapshot de backup-db.sh incluye transacciones que estaban solo en -wal');
    }
  } finally {
    writer.stdin.end('.quit\n');
    await new Promise<void>((resolve) => {
      writer.once('exit', () => resolve());
      setTimeout(resolve, 2000);
    });
  }

  // BD corrupta: backup-db.sh debe fallar y no dejar .db en destino
  const corruptDir = path.join(tmpRoot, 'src-corrupt-db');
  fs.mkdirSync(corruptDir, { recursive: true });
  corruptCopy(validSnapshotPath, path.join(corruptDir, 'custom.db'));
  const outBad = path.join(tmpRoot, 'out-bad');
  const badRes = spawnSync('/bin/bash', [scriptPath, outBad], {
    env: {
      ...process.env,
      PATH: `${fakeDockerBin}:${process.env.PATH ?? ''}`,
      FAKE_DB_DIR: corruptDir,
    },
    encoding: 'utf8',
  });
  check(badRes.status !== 0, 'backup-db.sh falla cuando la BD fuente está corrupta');
  const badFiles = fs.existsSync(outBad) ? fs.readdirSync(outBad).filter((f) => f.endsWith('.db')) : [];
  check(badFiles.length === 0, 'backup-db.sh no deja archivo .db corrupto en destino');
}

async function main() {
  /* ---------- 1. Unitario puro: isValidSnapshotName ---------- */
  check(isValidSnapshotName('custom_20261231_120000.db'), 'acepta nombre estándar custom_*.db');
  check(isValidSnapshotName('pre_restore_20261231_120000_2.db'), 'acepta nombre pre_restore_*_2.db');
  check(isValidSnapshotName('backup-v1.0.db'), 'acepta guiones y puntos simples');
  for (const bad of ['../x.db', 'a/b.db', 'a\\b.db', 'a..b.db', '.download_1.db', 'foo.txt', '']) {
    check(!isValidSnapshotName(bad), `rechaza nombre inseguro: ${JSON.stringify(bad)}`);
  }

  /* ---------- 2. Aislamiento en /tmp y preparación de usuarios ---------- */
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nahu-e2e-backup-'));
  const backupDir = path.join(tmpRoot, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const prevBackupDir = process.env.NAHU_BACKUP_DIR;
  process.env.NAHU_BACKUP_DIR = backupDir;

  const stamp = String(Date.now()).slice(-7);
  const beforeName = `ZZ-E2E Backup Before ${stamp}`;
  const concurrentName = `ZZ-E2E Backup Concurrent ${stamp}`;
  const afterName = `ZZ-E2E Backup After ${stamp}`;
  const createdUserIds: string[] = [];

  try {
    await applyDbPragmas();

    // Crear usuarios y sesiones ANTES del primer snapshot para que sigan siendo válidos al restaurar
    const admin = await db.user.create({
      data: {
        name: 'ZZ-E2E Backup Admin',
        email: `zz-e2e-backup-admin-${stamp}@test.local`,
        passwordHash: await hashPassword(randomBytes(8).toString('hex')),
        role: 'ADMIN',
      },
    });
    createdUserIds.push(admin.id);
    const adminCookie = `${SESSION_COOKIE}=${await createSession({
      id: admin.id,
      role: 'ADMIN',
      passwordHash: admin.passwordHash,
    })}`;

    const tienda = await db.user.create({
      data: {
        name: 'ZZ-E2E Backup Tienda',
        email: `zz-e2e-backup-tienda-${stamp}@test.local`,
        passwordHash: await hashPassword(randomBytes(8).toString('hex')),
        role: 'TIENDA',
      },
    });
    createdUserIds.push(tienda.id);
    const tiendaCookie = `${SESSION_COOKIE}=${await createSession({
      id: tienda.id,
      role: 'TIENDA',
      passwordHash: tienda.passwordHash,
    })}`;

    const dist = await db.user.create({
      data: {
        name: 'ZZ-E2E Backup Dist',
        email: `zz-e2e-backup-dist-${stamp}@test.local`,
        passwordHash: await hashPassword(randomBytes(8).toString('hex')),
        role: 'DISTRIBUIDOR',
      },
    });
    createdUserIds.push(dist.id);
    const distCookie = `${SESSION_COOKIE}=${await createSession({
      id: dist.id,
      role: 'DISTRIBUIDOR',
      passwordHash: dist.passwordHash,
    })}`;

    /* ---------- 3. Control de acceso en /api/backup ---------- */
    check((await backupGet(req('GET', '/api/backup'))).status === 401, 'GET /api/backup sin sesión → 401');
    check(
      (await backupPost(req('POST', '/api/backup', null, { action: 'snapshot' }))).status === 401,
      'POST /api/backup sin sesión → 401'
    );
    check((await backupGet(req('GET', '/api/backup', tiendaCookie))).status === 403, 'GET /api/backup TIENDA → 403');
    check(
      (await backupPost(req('POST', '/api/backup', tiendaCookie, { action: 'snapshot' }))).status === 403,
      'POST /api/backup TIENDA → 403'
    );
    check((await backupGet(req('GET', '/api/backup', distCookie))).status === 403, 'GET /api/backup DISTRIBUIDOR → 403');
    check(
      (await backupPost(req('POST', '/api/backup', distCookie, { action: 'snapshot' }))).status === 403,
      'POST /api/backup DISTRIBUIDOR → 403'
    );

    const statusRes = await backupGet(req('GET', '/api/backup', adminCookie));
    check(statusRes.status === 200, 'GET /api/backup ADMIN → 200');
    const statusJson = await statusRes.json();
    check(statusJson.health?.isWal === true, 'BD de prueba opera en modo WAL');

    /* ---------- 4. Snapshot en caliente con VACUUM INTO + escrituras concurrentes ---------- */
    await db.client.create({ data: { name: beforeName } });
    const [, snap1] = await Promise.all([
      db.client.create({ data: { name: concurrentName } }),
      createDbSnapshot(),
    ]);
    const snap2 = await createDbSnapshot();

    const snap1Path = path.join(backupDir, snap1.filename);
    check(fs.existsSync(snap1Path), 'snap1 creado en NAHU_BACKUP_DIR');
    check(snap1.filename !== snap2.filename, 'dos snapshots consecutivos no se pisan');
    check(isSqliteFile(snap1Path), 'snap1 tiene cabecera SQLite format 3');
    const listed = listDbSnapshots().map((s) => s.filename);
    check(listed.includes(snap1.filename) && listed.includes(snap2.filename), 'listDbSnapshots incluye snap1 y snap2');

    if (hasBinary('sqlite3')) {
      check(runSqlite(snap1Path, 'PRAGMA integrity_check;') === 'ok', 'snap1 pasa PRAGMA integrity_check');
      const countBefore = runSqlite(
        snap1Path,
        `SELECT count(*) FROM Client WHERE name = '${beforeName}';`
      );
      check(countBefore === '1', 'snap1 incluye escritura reciente en WAL sin wal_checkpoint');
    }

    // Descarga consistente (?download=db) sin dejar temporales .download_*.db
    const downloadRes = await backupGet(req('GET', '/api/backup?download=db', adminCookie));
    check(downloadRes.status === 200, 'GET /api/backup?download=db ADMIN → 200');
    check(
      (downloadRes.headers.get('content-type') ?? '').includes('application/x-sqlite3'),
      'descarga .db envía content-type application/x-sqlite3'
    );
    const downloadedBuf = Buffer.from(await downloadRes.arrayBuffer());
    check(
      downloadedBuf.subarray(0, 16).toString('latin1') === SQLITE_HEADER,
      'descarga .db comienza con SQLite format 3'
    );
    const leftoverDownloads = fs.readdirSync(backupDir).filter((f) => f.startsWith('.download_'));
    check(leftoverDownloads.length === 0, 'descarga .db limpia archivos temporales .download_*');

    /* ---------- 5. Restauración verificable + pre_restore_* + PRAGMAs ---------- */
    await db.client.create({ data: { name: afterName } });
    const restoreRes = await backupPost(
      req('POST', '/api/backup', adminCookie, { action: 'restore', filename: snap1.filename })
    );
    check(restoreRes.status === 200, 'restaurar snap1 vía API → 200');
    const restoreJson = await restoreRes.json();
    const preBackupName: string = restoreJson.result?.preBackup ?? '';
    check(preBackupName.startsWith('pre_restore_'), 'restauración genera respaldo preventivo pre_restore_*');
    check((await db.client.count({ where: { name: beforeName } })) === 1, 'cliente previo sigue tras restaurar snap1');
    check((await db.client.count({ where: { name: afterName } })) === 0, 'cliente posterior desaparece tras restaurar snap1');
    check(restoreJson.health?.isWal === true, 'modo WAL permanece activo tras restaurar');
    check((await readPragmaInt('foreign_keys')) === 1, 'PRAGMA foreign_keys sigue en 1 tras restaurar');

    // Restaurar pre_restore_* para comprobar que capturó los cambios en WAL
    const restorePreRes = await backupPost(
      req('POST', '/api/backup', adminCookie, { action: 'restore', filename: preBackupName })
    );
    check(restorePreRes.status === 200, 'restaurar pre_restore_* → 200');
    check((await db.client.count({ where: { name: afterName } })) === 1, 'pre_restore_* recuperó el cliente posterior');

    /* ---------- 6. Rechazo de traversal, inexistente, no-SQLite y corrupto ---------- */
    const traversalRes = await backupPost(
      req('POST', '/api/backup', adminCookie, { action: 'restore', filename: '../../etc/passwd' })
    );
    check(traversalRes.status === 400, 'restaurar ruta con traversal → 400');

    const missingRes = await backupPost(
      req('POST', '/api/backup', adminCookie, { action: 'restore', filename: 'no_existe_999.db' })
    );
    check(missingRes.status === 404, 'restaurar archivo inexistente → 404');

    fs.writeFileSync(path.join(backupDir, 'no_sqlite.db'), 'archivo invalido');
    const nonSqliteRes = await backupPost(
      req('POST', '/api/backup', adminCookie, { action: 'restore', filename: 'no_sqlite.db' })
    );
    const nonSqliteJson = await nonSqliteRes.json();
    check(nonSqliteRes.status === 400, 'restaurar archivo no-SQLite → 400');
    check(/sqlite/i.test(nonSqliteJson.error ?? ''), 'error de no-SQLite menciona SQLite');
    check(
      (await db.client.count({ where: { name: { in: [beforeName, afterName] } } })) === 2,
      'rechazar no-SQLite deja intactos los datos'
    );

    const corruptFile = 'corrupto_sqlite.db';
    corruptCopy(snap1Path, path.join(backupDir, corruptFile));
    const preCountBefore = fs.readdirSync(backupDir).filter((f) => f.startsWith('pre_restore_')).length;
    const corruptRes = await backupPost(
      req('POST', '/api/backup', adminCookie, { action: 'restore', filename: corruptFile })
    );
    const corruptJson = await corruptRes.json();
    const preCountAfter = fs.readdirSync(backupDir).filter((f) => f.startsWith('pre_restore_')).length;
    check(corruptRes.status === 400, 'restaurar SQLite corrupto → 400');
    check(
      /como estaba/i.test(corruptJson.error ?? ''),
      'error de SQLite corrupto informa que la base quedó como estaba',
      corruptJson.error ?? ''
    );
    check(preCountAfter === preCountBefore + 1, 'intento de restaurar corrupto creó respaldo pre_restore_*');
    check(
      (await db.client.count({ where: { name: { in: [beforeName, afterName] } } })) === 2,
      'rollback tras SQLite corrupto conserva ambos clientes'
    );
    check((await readPragmaString('integrity_check')) === 'ok', 'BD viva pasa integrity_check tras rollback');
    check((await readPragmaString('journal_mode')) === 'wal', 'BD viva conserva modo WAL tras rollback');
    check((await readPragmaInt('foreign_keys')) === 1, 'BD viva conserva foreign_keys=1 tras rollback');

    /* ---------- 7. Pruebas de scripts/backup-db.sh ---------- */
    await testBackupScript(tmpRoot, stamp, snap1Path);
  } finally {
    await db.client.deleteMany({ where: { name: { startsWith: 'ZZ-E2E Backup' } } }).catch(() => {});
    await db.session.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    if (prevBackupDir === undefined) {
      delete process.env.NAHU_BACKUP_DIR;
    } else {
      process.env.NAHU_BACKUP_DIR = prevBackupDir;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log('\nlimpieza: datos ZZ-E2E Backup y directorio temporal eliminados');
  }

  console.log(`\n${passed} ok, ${failures} fallo(s)`);
  console.log(failures === 0 ? 'E2E RESPALDOS — TODO OK' : 'E2E RESPALDOS — CON FALLOS');
  process.exit(failures === 0 ? 0 : 1);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
