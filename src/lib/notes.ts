export const MAX_NOTE_LENGTH = 2000;

export interface NoteDTO {
  id: string;
  quotationId: string | null;
  taskId: string | null;
  text: string;
  authorId: string | null;
  authorName: string;
  createdAt: string;
  editedAt: string | null;
  editedBy: string | null;
}

/** Validates internal note text and returns a Spanish error message when invalid. */
export function noteTextProblem(raw: unknown): string | null {
  if (typeof raw !== 'string') return 'Escribe el texto de la nota';
  const trimmed = raw.trim();
  if (!trimmed) return 'La nota no puede estar vacía';
  if (trimmed.length > MAX_NOTE_LENGTH) {
    return `La nota admite hasta ${MAX_NOTE_LENGTH} caracteres`;
  }
  return null;
}

/** Only ADMIN or the note author (within TIENDA) can edit or delete an internal note. */
export function canManageNote(
  note: { authorId: string | null },
  user: { id: string; role: string } | null
): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'TIENDA' && note.authorId !== null && note.authorId === user.id) {
    return true;
  }
  return false;
}
