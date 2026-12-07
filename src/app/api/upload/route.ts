/* Subida de imágenes de muebles (solo ADMIN). Guarda en public/uploads/muebles —una carpeta
   distinta de las imágenes de catálogo que vienen en el repositorio, así en el servidor se
   monta como volumen sin taparlas— y devuelve la URL pública que se guarda en Furniture.imageUrl. */
import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireRole } from '@/lib/server/auth';

const MAX_BYTES = 6 * 1024 * 1024;
const UPLOAD_DIR = join(process.cwd(), 'public', 'uploads', 'muebles');

/** Tipos aceptados con su extensión y la firma real del archivo (no nos fiamos del MIME que manda el navegador) */
const IMAGE_TYPES: { mime: string; ext: string; magic: (b: Buffer) => boolean }[] = [
  { mime: 'image/png', ext: 'png', magic: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: 'jpg', magic: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', ext: 'webp', magic: (b) => b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { mime: 'image/gif', ext: 'gif', magic: (b) => b.length > 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString()) },
];

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  try {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Selecciona un archivo de imagen' }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'La imagen debe pesar 6 MB o menos' }, { status: 400 });
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const type = IMAGE_TYPES.find((t) => t.magic(bytes));
    if (!type) {
      return NextResponse.json({ error: 'Solo se aceptan imágenes PNG, JPG, WebP o GIF' }, { status: 400 });
    }
    // Nombre propio: nunca reutilizamos el nombre que trae el archivo
    const name = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.${type.ext}`;
    await mkdir(UPLOAD_DIR, { recursive: true });
    await writeFile(join(UPLOAD_DIR, name), bytes);
    return NextResponse.json({ url: `/uploads/muebles/${name}` }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'No se pudo guardar la imagen' }, { status: 500 });
  }
}
