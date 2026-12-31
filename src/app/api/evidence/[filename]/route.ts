/* Descarga autenticada de evidencia (upload/evidencias). */
import { NextRequest, NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireRole } from '@/lib/server/auth';

const EVIDENCE_DIR = join(process.cwd(), 'upload', 'evidencias');
const SAFE_NAME = /^[a-z0-9-]+\.(png|jpg|webp|gif|pdf)$/;

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
};

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { filename } = await params;
  if (!SAFE_NAME.test(filename)) {
    return NextResponse.json({ error: 'Nombre de archivo inválido' }, { status: 400 });
  }
  const ext = filename.split('.').pop() ?? '';
  const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  try {
    const bytes = await readFile(join(EVIDENCE_DIR, filename));
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'Content-Type': mime,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Archivo no encontrado' }, { status: 404 });
  }
}
