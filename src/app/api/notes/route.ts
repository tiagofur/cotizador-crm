import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { noteTextProblem } from '@/lib/notes';
import { createNote, listNotes } from '@/lib/server/notes';

function cleanId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Internal chronological notes (ADMIN & TIENDA only; never exposed to portal or PDFs). */
export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;

  const quotationId = cleanId(req.nextUrl.searchParams.get('quotationId'));
  const taskId = cleanId(req.nextUrl.searchParams.get('taskId'));
  if (!quotationId && !taskId) {
    return NextResponse.json({ error: 'Indica quotationId o taskId' }, { status: 400 });
  }

  const user = await getAuthUser(req);
  try {
    const notes = await listNotes({ quotationId, taskId }, user);
    return NextResponse.json({ notes });
  } catch (e) {
    const status = typeof e === 'object' && e !== null && 'status' in e ? Number((e as { status: unknown }).status) : 500;
    const message = e instanceof Error ? e.message : 'No se pudieron cargar las notas';
    return NextResponse.json({ error: message }, { status: status >= 400 && status < 600 ? status : 500 });
  }
}

export async function POST(req: NextRequest) {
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

  const quotationId = cleanId(body.quotationId);
  const taskId = cleanId(body.taskId);
  if (!quotationId && !taskId) {
    return NextResponse.json({ error: 'Indica quotationId o taskId' }, { status: 400 });
  }

  const problem = noteTextProblem(body.text);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const result = await createNote({
    quotationId,
    taskId,
    text: String(body.text),
    user,
  });
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ note: result.note }, { status: 201 });
}
