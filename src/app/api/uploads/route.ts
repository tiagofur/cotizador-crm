import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import {
  isUploadCategory,
  MAX_UPLOAD_BYTES,
  saveSignatureDataUrl,
  saveUploadBuffer,
  type UploadCategory,
} from '@/lib/server/uploads';

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;

  const ct = req.headers.get('content-type') ?? '';
  try {
    if (ct.includes('application/json')) {
      const body = (await req.json()) as Record<string, unknown>;
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      if (!dataUrl) {
        return NextResponse.json({ error: 'Falta dataUrl de la firma' }, { status: 400 });
      }
      const saved = await saveSignatureDataUrl(dataUrl);
      if ('error' in saved) {
        return NextResponse.json({ error: saved.error }, { status: saved.status });
      }
      return NextResponse.json(saved, { status: 201 });
    }

    const form = await req.formData();
    const file = form.get('file');
    const rawCat = form.get('category');
    const category: UploadCategory = isUploadCategory(rawCat) ? rawCat : 'installations';
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Selecciona una imagen válida' }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: 'La imagen debe pesar 8 MB o menos' }, { status: 400 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const saved = await saveUploadBuffer({ buffer, category });
    if ('error' in saved) {
      return NextResponse.json({ error: saved.error }, { status: saved.status });
    }
    return NextResponse.json(saved, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'No se pudo guardar el archivo' }, { status: 500 });
  }
}
