import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { noteTextProblem } from '@/lib/notes';
import { deleteNote, updateNote } from '@/lib/server/notes';

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;

  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }

  const problem = noteTextProblem(body.text);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const { id } = await params;
  const result = await updateNote(id, String(body.text), user);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ note: result.note });
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;

  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: 'Inicia sesión para continuar' }, { status: 401 });

  const { id } = await params;
  const result = await deleteNote(id, user);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result);
}
