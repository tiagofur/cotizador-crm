'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Loader2, Plus, Send, Trash2 } from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
  type TaskDTO,
  type TaskPersonDTO,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from '@/lib/tasks';
import { NotesPanel } from '@/components/notes/notes-panel';
import { quickRescheduleOptions } from '@/components/tasks/task-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface TaskDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  taskId?: string;
  defaults?: {
    title?: string;
    clientId?: string | null;
    quotationId?: string | null;
    type?: string;
    dueDate?: string | null;
  };
  onClose: () => void;
  onSaved: (task: TaskDTO) => void;
  onSendToCrm: (task: TaskDTO) => void;
}

export function TaskDialog({
  open,
  mode,
  taskId,
  defaults,
  onClose,
  onSaved,
  onSendToCrm,
}: TaskDialogProps) {
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';
  const clients = useAppStore((s) => s.clients);
  const quotations = useAppStore((s) => s.quotations);

  const [people, setPeople] = useState<TaskPersonDTO[]>([]);
  const [loadedTask, setLoadedTask] = useState<TaskDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<TaskType>('GENERAL');
  const [priority, setPriority] = useState<TaskPriority>('MEDIA');
  const [status, setStatus] = useState<TaskStatus>('PENDIENTE');
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [clientId, setClientId] = useState('none');
  const [quotationId, setQuotationId] = useState('none');
  const [draftItems, setDraftItems] = useState<string[]>([]);
  const [newItemText, setNewItemText] = useState('');

  const loadTask = useCallback(async (id: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo cargar la tarea');
      const t = data.task as TaskDTO;
      setLoadedTask(t);
      setTitle(t.title);
      setDescription(t.description ?? '');
      setType(t.type);
      setPriority(t.priority);
      setStatus(t.status);
      setDueDate(t.dueDate ?? '');
      setDueTime(t.dueTime ?? '');
      setAssigneeId(t.assigneeId ?? '');
      setClientId(t.clientId ?? 'none');
      setQuotationId(t.quotationId ?? 'none');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al cargar la tarea');
      onClose();
    } finally {
      setLoading(false);
    }
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    fetch('/api/tasks/people', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.people)) setPeople(d.people);
      })
      .catch(() => {});

    if (mode === 'edit' && taskId) {
      void loadTask(taskId);
    } else {
      setLoadedTask(null);
      setTitle(defaults?.title ?? '');
      setDescription('');
      setType(((defaults?.type as TaskType) || 'GENERAL'));
      setPriority('MEDIA');
      setStatus('PENDIENTE');
      setDueDate(defaults?.dueDate ?? '');
      setDueTime('');
      setAssigneeId(user?.id ?? '');
      setClientId(defaults?.clientId ?? 'none');
      setQuotationId(defaults?.quotationId ?? 'none');
      setDraftItems([]);
      setNewItemText('');
    }
  }, [open, mode, taskId, defaults, user?.id, loadTask]);

  const handleSave = async () => {
    if (!title.trim()) {
      toast.error('Escribe el título de la tarea');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim() || null,
        type,
        priority,
        ...(mode === 'edit' ? { status } : {}),
        dueDate: dueDate || null,
        dueTime: dueTime || null,
        assigneeId: assigneeId || undefined,
        clientId: clientId !== 'none' ? clientId : null,
        quotationId: quotationId !== 'none' ? quotationId : null,
        ...(mode === 'create' ? { items: draftItems } : {}),
      };
      const res = await fetch(
        mode === 'edit' && taskId ? `/api/tasks/${encodeURIComponent(taskId)}` : '/api/tasks',
        {
          method: mode === 'edit' ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo guardar la tarea');
      const saved = data.task as TaskDTO;
      toast.success(mode === 'edit' ? 'Tarea actualizada' : 'Tarea creada');
      onSaved(saved);
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar la tarea');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!loadedTask) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(loadedTask.id)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar la tarea');
      toast.success('Tarea eliminada');
      onSaved(loadedTask);
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al eliminar la tarea');
    } finally {
      setDeleting(false);
    }
  };

  const handleAddSubtask = async () => {
    const text = newItemText.trim();
    if (!text) return;
    if (mode === 'create') {
      setDraftItems((prev) => [...prev, text]);
      setNewItemText('');
      return;
    }
    if (!loadedTask) return;
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(loadedTask.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addItemText: text }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo agregar la subtarea');
      setLoadedTask(data.task as TaskDTO);
      setNewItemText('');
      onSaved(data.task as TaskDTO);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al agregar subtarea');
    }
  };

  const handleToggleItem = async (itemId: string, done: boolean) => {
    if (!loadedTask) return;
    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(loadedTask.id)}/items/${encodeURIComponent(itemId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ done }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar la subtarea');
      setLoadedTask(data.task as TaskDTO);
      onSaved(data.task as TaskDTO);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al actualizar subtarea');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <span>{mode === 'edit' ? 'Editar tarea' : 'Nueva tarea'}</span>
            {mode === 'edit' && loadedTask?.autoKey && (
              <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-1.5 py-px text-[10px] font-medium text-indigo-700">
                Auto
              </span>
            )}
          </DialogTitle>
          <DialogDescription>
            {mode === 'edit'
              ? 'Actualiza fecha, subtareas, notas internas o registra el resultado en el CRM.'
              : 'Crea una tarea con subtareas opcionales y vincúlala a un cliente o cotización.'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-10 flex items-center justify-center text-stone-500 gap-2 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando tarea…
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1 text-xs">
            <div className="space-y-1">
              <Label htmlFor="task-title">Título</Label>
              <Input
                id="task-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Confirmar medidas de cubierta"
                className="bg-white text-sm"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="task-desc">Descripción</Label>
              <Textarea
                id="task-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Detalles o contexto para ejecutar la tarea…"
                className="bg-white text-xs"
              />
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>Tipo</Label>
                <Select value={type} onValueChange={(v) => setType(v as TaskType)}>
                  <SelectTrigger className="bg-white h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TASK_TYPES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {TASK_TYPE_LABELS[t]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Prioridad</Label>
                <Select value={priority} onValueChange={(v) => setPriority(v as TaskPriority)}>
                  <SelectTrigger className="bg-white h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TASK_PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>
                        {TASK_PRIORITY_LABELS[p]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {mode === 'edit' && (
                <div className="space-y-1">
                  <Label>Estado</Label>
                  <Select value={status} onValueChange={(v) => setStatus(v as TaskStatus)}>
                    <SelectTrigger className="bg-white h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TASK_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {TASK_STATUS_LABELS[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="task-due-date">Fecha</Label>
                <Input
                  id="task-due-date"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="bg-white h-8 text-xs"
                />
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {quickRescheduleOptions().map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setDueDate(opt.date)}
                      className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-600 hover:bg-stone-100"
                    >
                      {opt.label}
                    </button>
                  ))}
                  {dueDate && (
                    <button
                      type="button"
                      onClick={() => setDueDate('')}
                      className="rounded border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] text-stone-400 hover:text-stone-700"
                    >
                      Limpiar
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="task-due-time">Hora (opcional)</Label>
                <Input
                  id="task-due-time"
                  type="time"
                  value={dueTime}
                  onChange={(e) => setDueTime(e.target.value)}
                  className="bg-white h-8 text-xs"
                />
              </div>
            </div>

            {isAdmin && people.length > 0 && (
              <div className="space-y-1">
                <Label>Responsable</Label>
                <Select value={assigneeId} onValueChange={setAssigneeId}>
                  <SelectTrigger className="bg-white h-8 text-xs">
                    <SelectValue placeholder="Selecciona responsable…" />
                  </SelectTrigger>
                  <SelectContent>
                    {people.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} ({p.role === 'ADMIN' ? 'Admin' : 'Tienda'})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Cliente (opcional)</Label>
                <Select value={clientId} onValueChange={setClientId}>
                  <SelectTrigger className="bg-white h-8 text-xs">
                    <SelectValue placeholder="Sin cliente" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin cliente</SelectItem>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.company || c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Cotización / pedido (opcional)</Label>
                <Select value={quotationId} onValueChange={setQuotationId}>
                  <SelectTrigger className="bg-white h-8 text-xs">
                    <SelectValue placeholder="Sin documento" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin documento</SelectItem>
                    {quotations.slice(0, 80).map((q) => (
                      <SelectItem key={q.id} value={q.id}>
                        {q.orderCode ?? q.folio} · {q.clientName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Subtareas */}
            <div className="rounded-lg border border-stone-200 bg-stone-50/70 p-2.5 space-y-2">
              <Label className="text-xs font-semibold">Subtareas</Label>
              {mode === 'create' ? (
                <ul className="space-y-1">
                  {draftItems.map((it, idx) => (
                    <li key={idx} className="flex items-center justify-between gap-2 rounded bg-white border border-stone-200 px-2 py-1">
                      <span>{it}</span>
                      <button
                        type="button"
                        className="text-stone-400 hover:text-rose-600"
                        onClick={() => setDraftItems((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="space-y-1">
                  {(loadedTask?.items ?? []).map((it) => (
                    <li key={it.id} className="flex items-center gap-2 rounded bg-white border border-stone-200 px-2 py-1">
                      <button
                        type="button"
                        onClick={() => void handleToggleItem(it.id, !it.done)}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          it.done
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-stone-300 bg-white'
                        }`}
                        aria-label={it.done ? 'Marcar como pendiente' : 'Marcar como hecha'}
                      >
                        {it.done && <Check className="h-3 w-3" />}
                      </button>
                      <span className={it.done ? 'line-through text-stone-400' : 'text-stone-700'}>
                        {it.text}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-1.5">
                <Input
                  value={newItemText}
                  onChange={(e) => setNewItemText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddSubtask();
                    }
                  }}
                  placeholder="Agregar subtarea…"
                  className="bg-white h-7 text-xs"
                />
                <Button type="button" variant="outline" size="sm" className="h-7 px-2" onClick={() => void handleAddSubtask()}>
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            {mode === 'edit' && loadedTask && (
              <NotesPanel
                taskId={loadedTask.id}
                title="Notas de la tarea"
                description="Notas internas cronológicas solo visibles para el equipo."
              />
            )}
          </div>
        )}

        <DialogFooter className="shrink-0 flex-col sm:flex-row gap-2 sm:justify-between border-t border-stone-100 pt-3">
          <div className="flex items-center gap-2">
            {mode === 'edit' && loadedTask && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  className="text-rose-700 border-rose-200 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Eliminar
                </Button>
                {loadedTask.clientId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onSendToCrm(loadedTask)}
                    className="border-amber-300 text-amber-800 hover:bg-amber-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Registrar en CRM
                  </Button>
                )}
              </>
            )}
          </div>
          <div className="flex items-center gap-2 justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || loading}
              onClick={() => void handleSave()}
              className="bg-brand-600 text-white hover:bg-brand-700"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {mode === 'edit' ? 'Guardar cambios' : 'Crear tarea'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
