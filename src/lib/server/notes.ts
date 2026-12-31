import { db } from '@/lib/db';
import { canManageNote, type NoteDTO } from '@/lib/notes';
import { canAccessTask } from '@/lib/tasks';

interface NoteActor {
  id: string;
  name: string;
  role: string;
}

function toNoteDTO(row: {
  id: string;
  quotationId: string | null;
  taskId: string | null;
  text: string;
  authorId: string | null;
  authorName: string;
  createdAt: Date;
  editedAt: Date | null;
  editedBy: string | null;
}): NoteDTO {
  return {
    id: row.id,
    quotationId: row.quotationId,
    taskId: row.taskId,
    text: row.text,
    authorId: row.authorId,
    authorName: row.authorName,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    editedBy: row.editedBy,
  };
}

export async function listNotes(
  filter: { quotationId?: string | null; taskId?: string | null },
  user?: NoteActor | null
): Promise<NoteDTO[]> {
  if (filter.taskId) {
    const task = await db.task.findUnique({
      where: { id: filter.taskId },
      select: { assigneeId: true, createdById: true },
    });
    if (!task) {
      throw Object.assign(new Error('Tarea no encontrada'), { status: 404 });
    }
    if (user && !canAccessTask(task, user)) {
      throw Object.assign(new Error('No tienes permiso para ver las notas de esta tarea'), { status: 403 });
    }
  }
  const rows = await db.note.findMany({
    where: {
      ...(filter.quotationId ? { quotationId: filter.quotationId } : {}),
      ...(filter.taskId ? { taskId: filter.taskId } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(toNoteDTO);
}

export async function createNote(input: {
  quotationId?: string | null;
  taskId?: string | null;
  text: string;
  user: NoteActor;
}): Promise<{ note: NoteDTO } | { error: string; status: number }> {
  if (input.quotationId) {
    const exists = await db.quotation.findUnique({
      where: { id: input.quotationId },
      select: { id: true },
    });
    if (!exists) {
      return { error: 'Cotización o pedido no encontrado', status: 404 };
    }
  }
  if (input.taskId) {
    const task = await db.task.findUnique({
      where: { id: input.taskId },
      select: { assigneeId: true, createdById: true },
    });
    if (!task) {
      return { error: 'Tarea no encontrada', status: 404 };
    }
    if (!canAccessTask(task, input.user)) {
      return { error: 'No tienes permiso para agregar notas a esta tarea', status: 403 };
    }
  }

  const created = await db.note.create({
    data: {
      quotationId: input.quotationId || null,
      taskId: input.taskId || null,
      text: input.text.trim(),
      authorId: input.user.id,
      authorName: input.user.name,
    },
  });
  return { note: toNoteDTO(created) };
}

export async function updateNote(
  id: string,
  text: string,
  user: NoteActor
): Promise<{ note: NoteDTO } | { error: string; status: number }> {
  const existing = await db.note.findUnique({ where: { id } });
  if (!existing) {
    return { error: 'Nota no encontrada', status: 404 };
  }
  if (!canManageNote(existing, user)) {
    return { error: 'Solo el autor o un administrador puede editar esta nota', status: 403 };
  }

  const updated = await db.note.update({
    where: { id },
    data: {
      text: text.trim(),
      editedAt: new Date(),
      editedBy: user.name,
    },
  });
  return { note: toNoteDTO(updated) };
}

export async function deleteNote(
  id: string,
  user: NoteActor
): Promise<{ ok: true } | { error: string; status: number }> {
  const existing = await db.note.findUnique({ where: { id } });
  if (!existing) {
    return { error: 'Nota no encontrada', status: 404 };
  }
  if (!canManageNote(existing, user)) {
    return { error: 'Solo el autor o un administrador puede eliminar esta nota', status: 403 };
  }

  await db.note.delete({ where: { id } });
  return { ok: true };
}
