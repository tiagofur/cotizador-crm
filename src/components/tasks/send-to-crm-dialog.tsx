'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Loader2, Send } from 'lucide-react';
import type { TaskDTO } from '@/lib/tasks';
import { INTERACTION_TYPES, INTERACTION_TYPE_LABELS, type InteractionType } from '@/lib/types';
import { normalizeFollowUpDay, type FollowUpAction } from '@/lib/crm-followups';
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

interface SendToCrmDialogProps {
  task: TaskDTO | null;
  onClose: () => void;
  onSaved: () => void;
}

export function SendToCrmDialog({ task, onClose, onSaved }: SendToCrmDialogProps) {
  const [interactionType, setInteractionType] = useState<InteractionType>('LLAMADA');
  const [content, setContent] = useState('');
  const [countsAsContact, setCountsAsContact] = useState(true);
  const [followUpAction, setFollowUpAction] = useState<FollowUpAction>('KEEP');
  const [nextFollowUpAt, setNextFollowUpAt] = useState('');
  const [expectedFollowUp, setExpectedFollowUp] = useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!task) return;
    setInteractionType(
      task.type === 'VISITA'
        ? 'VISITA'
        : task.type === 'LLAMADA'
          ? 'LLAMADA'
          : 'NOTA'
    );
    setContent('');
    setCountsAsContact(true);
    setFollowUpAction('KEEP');
    setNextFollowUpAt('');
    setExpectedFollowUp(normalizeFollowUpDay(task.client?.nextFollowUpAt));
    setConflictMsg(null);
  }, [task]);

  if (!task || !task.clientId) return null;

  const clientName = task.client?.company || task.client?.name || 'Cliente';

  const handleSubmit = async () => {
    if (!content.trim()) {
      toast.error('Escribe el resumen de lo que ocurrió');
      return;
    }
    if (followUpAction === 'SET' && !nextFollowUpAt) {
      toast.error('Elige la nueva fecha de seguimiento');
      return;
    }

    setSaving(true);
    setConflictMsg(null);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}/crm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'RESULTADO',
          interactionType,
          content: content.trim(),
          countsAsContact,
          followUpAction,
          nextFollowUpAt: followUpAction === 'SET' ? nextFollowUpAt : null,
          expectedNextFollowUpAt: expectedFollowUp,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 409 && data?.code === 'FOLLOWUP_CHANGED') {
        setConflictMsg(data.error || 'La fecha de seguimiento del cliente cambió.');
        setExpectedFollowUp(normalizeFollowUpDay(data.currentNextFollowUpAt));
        return;
      }
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo registrar en el CRM');
        return;
      }
      toast.success(data?.replay ? 'Ya estaba registrado en el CRM' : 'Resultado registrado en el CRM');
      onSaved();
      onClose();
    } catch {
      toast.error('Error de conexión al registrar en el CRM');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Send className="h-4 w-4 text-amber-600" aria-hidden />
            Registrar resultado en CRM
          </DialogTitle>
          <DialogDescription>
            {task.title} · Cliente: <strong>{clientName}</strong>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          {conflictMsg && (
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" aria-hidden />
              <div>
                <p className="font-semibold">{conflictMsg}</p>
                <p className="mt-0.5">
                  Actualizamos la fecha actual ({expectedFollowUp || 'sin fecha'}). Revisa tu elección y vuelve a guardar.
                </p>
              </div>
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="crm-type">Tipo de interacción</Label>
            <Select value={interactionType} onValueChange={(v) => setInteractionType(v as InteractionType)}>
              <SelectTrigger id="crm-type" className="bg-white h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERACTION_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {INTERACTION_TYPE_LABELS[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="crm-content">Resumen</Label>
            <Textarea
              id="crm-content"
              rows={3}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Ej. Se confirmó visita para toma de medidas el viernes..."
              className="bg-white text-xs"
            />
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={countsAsContact}
              onChange={(e) => setCountsAsContact(e.target.checked)}
              className="rounded border-stone-300"
            />
            <span className="text-stone-700">Cuenta como contacto real (actualiza último contacto)</span>
          </label>

          <div className="space-y-1.5 rounded-md border border-stone-200 bg-stone-50 p-2.5">
            <Label htmlFor="crm-followup-action" className="text-xs font-medium">
              Próximo seguimiento del cliente ({expectedFollowUp || 'sin fecha'})
            </Label>
            <Select value={followUpAction} onValueChange={(v) => setFollowUpAction(v as FollowUpAction)}>
              <SelectTrigger id="crm-followup-action" className="bg-white h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="KEEP">Mantener fecha actual sin cambios</SelectItem>
                <SelectItem value="SET">Definir nueva fecha</SelectItem>
                <SelectItem value="CLEAR">Quitar seguimiento programado</SelectItem>
              </SelectContent>
            </Select>
            {followUpAction === 'SET' && (
              <Input
                type="date"
                value={nextFollowUpAt}
                onChange={(e) => setNextFollowUpAt(e.target.value)}
                className="bg-white h-8 text-xs mt-1"
              />
            )}
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || !content.trim()}
            onClick={() => void handleSubmit()}
            className="bg-brand-600 text-white hover:bg-brand-700"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
            Registrar en CRM
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
