'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useSession } from '@/lib/use-session';
import { canManageNote, MAX_NOTE_LENGTH, type NoteDTO } from '@/lib/notes';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { AlertCircle, Check, Lock, MessageSquareText, Pencil, Trash2, X } from 'lucide-react';

interface NotesPanelProps {
  quotationId?: string;
  taskId?: string;
  title?: string;
  description?: string;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function NotesPanel({
  quotationId,
  taskId,
  title = 'Notas internas',
  description = 'Solo visibles para el equipo interno. Nunca se imprimen en el PDF ni aparecen en el portal.',
}: NotesPanelProps) {
  const { user } = useSession();
  const [notes, setNotes] = useState<NoteDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const query = quotationId
    ? `quotationId=${encodeURIComponent(quotationId)}`
    : taskId
      ? `taskId=${encodeURIComponent(taskId)}`
      : '';

  const loadNotes = useCallback(async () => {
    if (!query) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/notes?${query}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'No se pudieron cargar las notas internas.');
      }
      setNotes(Array.isArray(data?.notes) ? data.notes : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar las notas internas.');
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setDraft('');
    void loadNotes();
  }, [loadNotes]);

  const handleAdd = async () => {
    const text = draft.trim();
    if (!text) return;
    setSubmitting(true);
    try {
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quotationId: quotationId ?? null, taskId: taskId ?? null, text }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo guardar la nota.');
      if (data?.note) {
        setNotes((prev) => [...prev, data.note as NoteDTO]);
      } else {
        await loadNotes();
      }
      setDraft('');
      toast.success('Nota interna guardada');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar la nota.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    const text = editDraft.trim();
    if (!text) {
      toast.error('La nota no puede estar vacía');
      return;
    }
    setSavingId(id);
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo editar la nota.');
      if (data?.note) {
        setNotes((prev) => prev.map((n) => (n.id === id ? (data.note as NoteDTO) : n)));
      }
      setEditingId(null);
      setEditDraft('');
      toast.success('Nota actualizada');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al editar la nota.');
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar la nota.');
      setNotes((prev) => prev.filter((n) => n.id !== id));
      setConfirmDeleteId(null);
      toast.success('Nota eliminada');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al eliminar la nota.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      aria-label={title}
      className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-3 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-stone-800">
            <MessageSquareText className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
            {title}
            {notes.length > 0 && (
              <span className="rounded-full bg-amber-100 px-1.5 py-px text-[10px] font-semibold text-amber-800">
                {notes.length}
              </span>
            )}
          </h4>
          <p className="text-[11px] text-stone-500">{description}</p>
        </div>
        <Badge variant="outline" className="gap-1 border-amber-300 bg-white text-[10px] text-amber-800">
          <Lock className="h-2.5 w-2.5" aria-hidden="true" />
          Solo interno · no aparece en PDF
        </Badge>
      </div>

      {loading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Cargando notas internas">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {error}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 border-red-200 text-xs text-red-700 hover:bg-red-100"
            onClick={() => void loadNotes()}
          >
            Reintentar
          </Button>
        </div>
      ) : notes.length === 0 ? (
        <p className="rounded-md border border-dashed border-amber-200 bg-white/70 px-3 py-3 text-center text-xs text-stone-500">
          Sin notas internas todavía.
        </p>
      ) : (
        <ul className="space-y-2">
          {notes.map((note) => {
            const allowed = canManageNote(note, user);
            const isEditing = editingId === note.id;
            const isConfirmingDelete = confirmDeleteId === note.id;
            return (
              <li
                key={note.id}
                className="rounded-md border border-stone-200 bg-white px-3 py-2 text-xs space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-stone-500">
                    <span className="font-semibold text-stone-800">{note.authorName}</span>
                    <span>·</span>
                    <span>{formatDateTime(note.createdAt)}</span>
                    {note.editedAt && (
                      <span className="italic text-stone-400">
                        (editada{note.editedBy ? ` · ${note.editedBy}` : ''})
                      </span>
                    )}
                  </div>
                  {allowed && !isEditing && (
                    <div className="flex items-center gap-1">
                      {isConfirmingDelete ? (
                        <>
                          <span className="text-[11px] text-rose-700">¿Eliminar?</span>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            disabled={deletingId === note.id}
                            onClick={() => void handleDelete(note.id)}
                          >
                            {deletingId === note.id ? 'Borrando…' : 'Sí'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            disabled={deletingId === note.id}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            No
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 text-stone-500 hover:text-stone-800"
                            aria-label="Editar nota"
                            onClick={() => {
                              setEditingId(note.id);
                              setEditDraft(note.text);
                              setConfirmDeleteId(null);
                            }}
                          >
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 text-stone-500 hover:text-rose-700"
                            aria-label="Eliminar nota"
                            onClick={() => setConfirmDeleteId(note.id)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="space-y-2">
                    <Textarea
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      rows={2}
                      maxLength={MAX_NOTE_LENGTH}
                      className="text-xs bg-white"
                      aria-label="Editar texto de la nota"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={savingId === note.id}
                        onClick={() => {
                          setEditingId(null);
                          setEditDraft('');
                        }}
                      >
                        <X className="h-3.5 w-3.5" />
                        Cancelar
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 bg-brand-600 text-xs text-white hover:bg-brand-700"
                        disabled={savingId === note.id || !editDraft.trim()}
                        onClick={() => void handleSaveEdit(note.id)}
                      >
                        <Check className="h-3.5 w-3.5" />
                        {savingId === note.id ? 'Guardando…' : 'Guardar'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap text-stone-700 leading-relaxed">{note.text}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-2 pt-1">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          maxLength={MAX_NOTE_LENGTH}
          placeholder="Escribe una nota interna para el equipo…"
          className="text-xs bg-white"
          aria-label="Nueva nota interna"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-stone-400">
            {draft.length}/{MAX_NOTE_LENGTH}
          </span>
          <Button
            type="button"
            size="sm"
            className="h-7 bg-brand-600 text-xs text-white hover:bg-brand-700"
            disabled={submitting || !draft.trim()}
            onClick={() => void handleAdd()}
          >
            {submitting ? 'Guardando…' : 'Agregar nota'}
          </Button>
        </div>
      </div>
    </section>
  );
}
