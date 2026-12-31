import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { recordAudit, recordAuditFromReq } from '@/lib/server/audit';
import fs from 'fs';
import {
  BackupError,
  getDbPath,
  getDbHealth,
  listDbSnapshots,
  createDbSnapshot,
  restoreDbSnapshot,
  exportDatabaseJson,
  exportDbFile,
  isValidSnapshotName,
} from '@/lib/server/backup';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  try {
    const { searchParams } = new URL(req.url);
    const download = searchParams.get('download');

    if (download === 'db') {
      const dbPath = getDbPath();
      if (!fs.existsSync(/*turbopackIgnore: true*/ dbPath)) {
        return NextResponse.json({ error: 'Archivo de base de datos no encontrado' }, { status: 404 });
      }

      // Copia consistente con VACUUM INTO (incluye transacciones recientes en WAL)
      const fileBuffer = await exportDbFile();
      const dateStr = new Date().toISOString().split('T')[0];
      const filename = `cotizador_crm_backup_${dateStr}.db`;

      return new NextResponse(new Uint8Array(fileBuffer), {
        headers: {
          'Content-Type': 'application/x-sqlite3',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': String(fileBuffer.length),
        },
      });
    }

    if (download === 'json') {
      const jsonDump = await exportDatabaseJson();
      const jsonString = JSON.stringify(jsonDump, null, 2);
      const dateStr = new Date().toISOString().split('T')[0];
      const filename = `cotizador_crm_data_${dateStr}.json`;

      return new NextResponse(jsonString, {
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
      });
    }

    const health = await getDbHealth();
    const snapshots = listDbSnapshots();

    return NextResponse.json({
      health,
      snapshots,
    });
  } catch (error) {
    console.error('Error en /api/backup GET:', error);
    const status = error instanceof BackupError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error interno al consultar respaldos' },
      { status }
    );
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  try {
    const body = await req.json();
    const action = body.action;

    if (action === 'snapshot') {
      const snapshot = await createDbSnapshot();
      const snapshots = listDbSnapshots();
      await recordAuditFromReq(req, {
        action: 'BACKUP_CREATED',
        entity: 'Backup',
        entityId: snapshot.filename,
        summary: `Respaldo creado: ${snapshot.filename}`,
      });
      return NextResponse.json({
        ok: true,
        message: `Respaldo ${snapshot.filename} creado exitosamente`,
        snapshot,
        snapshots,
      });
    }

    if (action === 'restore') {
      const filename = body.filename;
      if (!filename || typeof filename !== 'string') {
        return NextResponse.json({ error: 'Nombre de archivo no especificado' }, { status: 400 });
      }
      if (!isValidSnapshotName(filename)) {
        return NextResponse.json({ error: 'Nombre de snapshot inválido' }, { status: 400 });
      }

      // Capture actor before restoring, as restore replaces the SQLite file on disk.
      const actor = await getAuthUser(req);
      const result = await restoreDbSnapshot(filename);
      const health = await getDbHealth();
      const snapshots = listDbSnapshots();
      await recordAudit({
        user: actor,
        action: 'BACKUP_RESTORED',
        entity: 'Backup',
        entityId: filename,
        summary: `Base de datos restaurada desde ${filename}`,
      });

      return NextResponse.json({
        ok: true,
        message: `Base de datos restaurada desde ${filename}. Se generó respaldo preventivo ${result.preBackup}.`,
        result,
        health,
        snapshots,
      });
    }

    return NextResponse.json({ error: 'Acción no reconocida' }, { status: 400 });
  } catch (error) {
    console.error('Error en /api/backup POST:', error);
    const status = error instanceof BackupError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error interno al procesar respaldo' },
      { status }
    );
  }
}
