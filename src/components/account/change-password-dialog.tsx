'use client';

/* Cambio de la propia contraseña (usuarios internos ADMIN / TIENDA).
 * Cierra las demás sesiones; esta sigue abierta. */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2 } from 'lucide-react';

const MIN_PASSWORD = 8;

export default function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [closingAll, setClosingAll] = useState(false);
  const router = useRouter();

  // Útil si se perdió o prestó un equipo: revoca todas las sesiones, incluida esta
  async function logoutEverywhere() {
    setClosingAll(true);
    try {
      const res = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });
      if (!res.ok) throw new Error();
      router.replace('/login');
    } catch {
      toast.error('No se pudieron cerrar las sesiones. Intenta de nuevo.');
      setClosingAll(false);
    }
  }

  function close(value: boolean) {
    if (saving || closingAll) return;
    if (!value) {
      setCurrent('');
      setNext('');
      setConfirm('');
    }
    onOpenChange(value);
  }

  async function save() {
    if (!current) return toast.error('Escribe tu contraseña actual');
    if (next.length < MIN_PASSWORD) return toast.error(`La contraseña nueva necesita al menos ${MIN_PASSWORD} caracteres`);
    if (next !== confirm) return toast.error('La confirmación no coincide con la contraseña nueva');
    setSaving(true);
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data as { error?: string } | null)?.error || 'No se pudo cambiar la contraseña');
      toast.success('Contraseña cambiada. Se cerraron tus sesiones en otros equipos.');
      setSaving(false);
      close(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo cambiar la contraseña');
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Mi cuenta</DialogTitle>
          <DialogDescription>Cambiar la contraseña cierra tu sesión en otros equipos.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="pw-current">Contraseña actual</Label>
            <Input
              id="pw-current"
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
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
              autoComplete="new-password"
              placeholder={`Mínimo ${MIN_PASSWORD} caracteres`}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pw-confirm">Confirmar contraseña nueva</Label>
            <Input
              id="pw-confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
            />
          </div>
          <DialogFooter className="gap-2 pt-1">
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={saving || closingAll}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving || closingAll} className="bg-brand-600 text-white hover:bg-brand-700">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Cambiar contraseña
            </Button>
          </DialogFooter>
        </form>
        <div className="mt-2 border-t border-stone-200 pt-3">
          <p className="text-xs text-stone-500">
            ¿Perdiste o prestaste un equipo? Cierra tu sesión en todos lados sin cambiar la contraseña.
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1 px-0 text-red-700 hover:bg-transparent hover:text-red-800"
            onClick={logoutEverywhere}
            disabled={closingAll || saving}
          >
            {closingAll && <Loader2 className="h-4 w-4 animate-spin" />}
            Cerrar sesión en todos los dispositivos
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
