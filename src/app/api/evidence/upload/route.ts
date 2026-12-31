/* Subida autenticada de evidencia (fotos y PDFs) para posventa y entregas.
   Se guarda fuera de public/ (upload/evidencias) para que solo usuarios internos
   autenticados puedan consultar los archivos vía /api/evidence/[filename]. */
import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireRole } from '@/lib/server/auth';

const MAX_BYTES = 8 * 1024 * 1024;
const EVIDENCE_DIR = join(process.cwd(), 'upload', 'evidencias');

const FILE_TYPES: { mime: string; ext: string; kind: 'FOTO' | 'DOCUMENTO'; magic: (b: Buffer) => boolean }[] = [
  { mime: 'image/png', ext: 'png', kind: 'FOTO', magic: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: 'jpg', kind: 'FOTO', magic: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', ext: 'webp', kind: 'FOTO', magic: (b) => b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { mime: 'image/gif', ext: 'gif', kind: 'FOTO', magic: (b) => b.length > 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString()) },
  { mime: 'application/pdf', ext: 'pdf', kind: 'DOCUMENTO', magic: (b) => b.length > 5 && b.subarray(0, 5).toString() === '%PDF-' },
];

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  try {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Selecciona una imagen o PDF' }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'El archivo debe pesar 8 MB o menos' }, { status: 400 });
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const type = FILE_TYPES.find((t) => t.magic(bytes));
    if (!type) {
      return NextResponse.json({ error: 'Solo se aceptan imágenes PNG, JPG, WebP, GIF o archivos PDF' }, { status: 400 });
    }
    const filename = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.${type.ext}`;
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await writeFile(join(EVIDENCE_DIR, filename), bytes);
    return NextResponse.json(
      { url: `/api/evidence/${filename}`, kind: type.kind, filename },
      { status: 201 }
    );
  } catch {
    return NextResponse.json({ error: 'No se pudo guardar el archivo de evidencia' }, { status: 500 });
  }
}
