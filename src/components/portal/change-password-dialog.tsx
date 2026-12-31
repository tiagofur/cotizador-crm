'use client';

/* Diálogo de cambio de contraseña: obligatorio con la contraseña temporal y
   disponible desde "Mi cuenta" después. */

import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, KeyRound } from 'lucide-react';
import { toast } from 'sonner';

interface Props {
  open: boolean;
  /** true = contraseña temporal: no se puede cerrar hasta cambiarla */
  forced: boolean;
  onDone?: () => void;
  onClose?: () => void;
}

export default function ChangePasswordDialog({ open, forced, onDone, onClose }: Props) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== repeat) {
      setError('Las contraseñas nuevas no coinciden');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/portal/distributor/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current, new: next }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo cambiar la contraseña');
        return;
      }
      toast.success('Contraseña actualizada');
      setCurrent('');
      setNext('');
      setRepeat('');
      onDone?.();
      if (!forced) onClose?.();
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !forced && onClose?.()}>
      <DialogContent
        className="sm:max-w-sm"
        showCloseButton={!forced}
        onEscapeKeyDown={(e) => forced && e.preventDefault()}
        onPointerDownOutside={(e) => forced && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <KeyRound className="w-4 h-4 text-amber-600" aria-hidden />
            {forced ? 'Actualiza tu contraseña' : 'Cambiar contraseña'}
          </DialogTitle>
          <DialogDescription>
            {forced
              ? 'Entraste con una contraseña temporal. Elige una propia para usar el portal.'
              : 'Usa al menos 8 caracteres.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pw-current">Contraseña actual</Label>
            <Input
              id="pw-current"
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
              autoFocus
              autoComplete="current-password"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pw-next">Contraseña nueva</Label>
            <Input
              id="pw-next"
              type="password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              required
              minLength={8}
              autoComplete="new-password"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pw-repeat">Repite la contraseña nueva</Label>
            <Input
              id="pw-repeat"
              type="password"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
              required
              autoComplete="new-password"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              {error}
            </p>
          )}
          <DialogFooter className="sm:justify-end">
            {!forced && (
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                Cancelar
              </Button>
            )}
            <Button type="submit" disabled={busy} className="bg-brand-600 hover:bg-brand-700 text-white">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
              Guardar contraseña
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
