/* Secure authenticated media storage for measurements, installations, and signatures (#64).
   Stored under <cwd>/upload/media (outside public/) and served exclusively via
   /api/uploads/[...path] after ADMIN/TIENDA auth and strict traversal checks. */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const UPLOAD_CATEGORIES = ['measurements', 'installations', 'signatures'] as const;
export type UploadCategory = (typeof UPLOAD_CATEGORIES)[number];

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MEDIA_ROOT = resolve(join(process.cwd(), 'upload', 'media'));
const SAFE_FILENAME = /^[a-z0-9-]+\.(png|jpg|webp|gif)$/;

const IMAGE_TYPES: { mime: string; ext: 'png' | 'jpg' | 'webp' | 'gif'; magic: (b: Buffer) => boolean }[] = [
  {
    mime: 'image/png',
    ext: 'png',
    magic: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    mime: 'image/jpeg',
    ext: 'jpg',
    magic: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    magic: (b) => b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
  },
  {
    mime: 'image/gif',
    ext: 'gif',
    magic: (b) => b.length > 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString()),
  },
];

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function isUploadCategory(raw: unknown): raw is UploadCategory {
  return typeof raw === 'string' && (UPLOAD_CATEGORIES as readonly string[]).includes(raw);
}

export interface SavedUpload {
  url: string;
  category: UploadCategory;
  filename: string;
  mime: string;
}

export async function saveUploadBuffer(params: {
  buffer: Buffer;
  category: UploadCategory;
}): Promise<SavedUpload | { error: string; status: number }> {
  const { buffer, category } = params;
  if (buffer.length <= 0 || buffer.length > MAX_UPLOAD_BYTES) {
    return { error: 'La imagen debe pesar 8 MB o menos', status: 400 };
  }
  const matched = IMAGE_TYPES.find((t) => t.magic(buffer));
  if (!matched) {
    return { error: 'Solo se aceptan imágenes PNG, JPG, WebP o GIF válidas', status: 400 };
  }

  const filename = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.${matched.ext}`;
  const dir = resolve(MEDIA_ROOT, category);
  if (!dir.startsWith(MEDIA_ROOT + sep)) {
    return { error: 'Categoría de archivo inválida', status: 400 };
  }
  await mkdir(dir, { recursive: true });
  const target = resolve(dir, filename);
  if (!target.startsWith(dir + sep)) {
    return { error: 'Ruta de destino inválida', status: 400 };
  }
  await writeFile(target, buffer);

  return {
    url: `/api/uploads/${category}/${filename}`,
    category,
    filename,
    mime: matched.mime,
  };
}

export async function saveSignatureDataUrl(
  dataUrl: string
): Promise<SavedUpload | { error: string; status: number }> {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) {
    return { error: 'La firma debe enviarse como PNG en base64 válido', status: 400 };
  }
  const buffer = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  return saveUploadBuffer({ buffer, category: 'signatures' });
}

export type ReadUploadResult =
  | { bytes: Buffer; mime: string }
  | { error: string; status: 400 | 404 };

export async function readUploadFile(segments: string[]): Promise<ReadUploadResult> {
  if (!Array.isArray(segments) || segments.length !== 2) {
    return { error: 'Ruta de archivo inválida', status: 400 };
  }
  const [category, filename] = segments;
  if (!isUploadCategory(category) || !SAFE_FILENAME.test(filename)) {
    return { error: 'Nombre o categoría de archivo inválidos', status: 400 };
  }

  const baseDir = resolve(MEDIA_ROOT, category);
  const resolved = resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + sep) || !resolved.startsWith(MEDIA_ROOT + sep)) {
    return { error: 'Ruta de archivo no permitida', status: 400 };
  }

  const ext = filename.split('.').pop() ?? '';
  const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  try {
    const bytes = await readFile(resolved);
    return { bytes, mime };
  } catch {
    return { error: 'Archivo no encontrado', status: 404 };
  }
}

export async function deleteUploadByUrl(url: string): Promise<void> {
  const match = /^\/api\/uploads\/([^/]+)\/([^/]+)$/.exec(url);
  if (!match) return;
  const [, category, filename] = match;
  if (!isUploadCategory(category) || !SAFE_FILENAME.test(filename)) return;
  const baseDir = resolve(MEDIA_ROOT, category);
  const resolved = resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + sep)) return;
  await unlink(resolved).catch(() => {});
}
