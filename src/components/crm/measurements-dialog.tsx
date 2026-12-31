'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Camera, Check, Loader2, Plus, Ruler, Trash2 } from 'lucide-react';
import {
  MEASUREMENT_STATUS_LABELS,
  type MeasurementDTO,
  type MediaPhoto,
} from '@/lib/installation-board';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

interface ZoneDraft {
  zone: string;
  widthMm: string;
  heightMm: string;
  depthMm: string;
  notes: string;
}

interface MeasurementsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  clientName: string;
  clientAddress?: string | null;
}

export function MeasurementsDialog({
  open,
  onOpenChange,
  clientId,
  clientName,
  clientAddress,
}: MeasurementsDialogProps) {
  const [visits, setVisits] = useState<MeasurementDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [title, setTitle] = useState('');
  const [address, setAddress] = useState('');
  const [scheduledDate, setScheduledDate] = useState('');
  const [scheduledTime, setScheduledTime] = useState('');
  const [assigneeName, setAssigneeName] = useState('');
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<MediaPhoto[]>([]);
  const [zones, setZones] = useState<ZoneDraft[]>([
    { zone: 'Muro principal', widthMm: '', heightMm: '', depthMm: '', notes: '' },
  ]);

  const loadVisits = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/measurements?clientId=${encodeURIComponent(clientId)}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.measurements)) {
        setVisits(data.measurements);
      }
    } catch {
      toast.error('No se pudieron cargar los levantamientos');
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    if (!open) return;
    setTitle(`Levantamiento · ${clientName}`);
    setAddress(clientAddress ?? '');
    setScheduledDate('');
    setScheduledTime('');
    setAssigneeName('');
    setNotes('');
    setPhotos([]);
    setZones([{ zone: 'Muro principal', widthMm: '', heightMm: '', depthMm: '', notes: '' }]);
    void loadVisits();
  }, [open, clientName, clientAddress, loadVisits]);

  const handleUploadPhoto = async (file: File) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('category', 'measurements');
      const res = await fetch('/api/uploads', { method: 'POST', body: form });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Error al subir foto');
      setPhotos((prev) => [...prev, { url: data.url, stage: 'OBRA', caption: file.name }]);
      toast.success('Foto cargada');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo subir la foto');
    } finally {
      setUploading(false);
    }
  };

  const handleCreate = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/measurements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId,
          title: title.trim() || `Levantamiento · ${clientName}`,
          address: address.trim() || null,
          scheduledDate: scheduledDate || null,
          scheduledTime: scheduledTime || null,
          assigneeName: assigneeName.trim() || null,
          notes: notes.trim() || null,
          photos,
          items: zones
            .filter((z) => z.zone.trim())
            .map((z) => ({
              zone: z.zone.trim(),
              widthMm: z.widthMm ? Number(z.widthMm) : null,
              heightMm: z.heightMm ? Number(z.heightMm) : null,
              depthMm: z.depthMm ? Number(z.depthMm) : null,
              notes: z.notes.trim() || null,
            })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo guardar la visita');
      toast.success('Visita de levantamiento registrada');
      setPhotos([]);
      setNotes('');
      await loadVisits();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al registrar visita');
    } finally {
      setSaving(false);
    }
  };

  const setVisitStatus = async (id: string, status: 'REALIZADA' | 'CANCELADA') => {
    try {
      const res = await fetch(`/api/measurements/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error();
      toast.success(status === 'REALIZADA' ? 'Levantamiento marcado como realizado' : 'Visita cancelada');
      await loadVisits();
    } catch {
      toast.error('No se pudo actualizar el levantamiento');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Ruler className="h-4 w-4 text-cyan-700" aria-hidden />
            Levantamientos en obra · {clientName}
          </DialogTitle>
          <DialogDescription>
            Programa visitas, captura medidas por zona y adjunta fotos del espacio.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 pr-1 text-xs">
          {/* Nueva visita */}
          <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 space-y-3">
            <p className="font-semibold text-stone-800">Nueva visita / captura</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="ms-title">Título</Label>
                <Input id="ms-title" value={title} onChange={(e) => setTitle(e.target.value)} className="bg-white h-8 text-xs" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ms-date">Fecha programada</Label>
                <Input id="ms-date" type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} className="bg-white h-8 text-xs" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ms-time">Hora</Label>
                <Input id="ms-time" type="time" value={scheduledTime} onChange={(e) => setScheduledTime(e.target.value)} className="bg-white h-8 text-xs" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ms-addr">Dirección</Label>
                <Input id="ms-addr" value={address} onChange={(e) => setAddress(e.target.value)} className="bg-white h-8 text-xs" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ms-who">Responsable</Label>
                <Input id="ms-who" value={assigneeName} onChange={(e) => setAssigneeName(e.target.value)} placeholder="Opcional" className="bg-white h-8 text-xs" />
              </div>
            </div>

            {/* Zonas */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>Zonas / medidas (mm)</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 text-[11px] bg-white"
                  onClick={() =>
                    setZones((prev) => [...prev, { zone: '', widthMm: '', heightMm: '', depthMm: '', notes: '' }])
                  }
                >
                  <Plus className="h-3 w-3" /> Zona
                </Button>
              </div>
              {zones.map((z, i) => (
                <div key={i} className="grid grid-cols-12 gap-1.5 items-center">
                  <Input
                    value={z.zone}
                    onChange={(e) =>
                      setZones((prev) => prev.map((it, idx) => (idx === i ? { ...it, zone: e.target.value } : it)))
                    }
                    placeholder="Zona (ej. Muro A)"
                    className="col-span-4 h-7 bg-white text-xs"
                  />
                  <Input
                    type="number"
                    value={z.widthMm}
                    onChange={(e) =>
                      setZones((prev) => prev.map((it, idx) => (idx === i ? { ...it, widthMm: e.target.value } : it)))
                    }
                    placeholder="Ancho"
                    className="col-span-2 h-7 bg-white text-xs"
                  />
                  <Input
                    type="number"
                    value={z.heightMm}
                    onChange={(e) =>
                      setZones((prev) => prev.map((it, idx) => (idx === i ? { ...it, heightMm: e.target.value } : it)))
                    }
                    placeholder="Alto"
                    className="col-span-2 h-7 bg-white text-xs"
                  />
                  <Input
                    type="number"
                    value={z.depthMm}
                    onChange={(e) =>
                      setZones((prev) => prev.map((it, idx) => (idx === i ? { ...it, depthMm: e.target.value } : it)))
                    }
                    placeholder="Fondo"
                    className="col-span-3 h-7 bg-white text-xs"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="col-span-1 h-7 w-7 text-stone-400 hover:text-rose-600"
                    onClick={() => setZones((prev) => prev.filter((_, idx) => idx !== i))}
                    aria-label="Quitar zona"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="space-y-1">
              <Label htmlFor="ms-notes">Notas de obra</Label>
              <Textarea id="ms-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="bg-white text-xs" />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50">
                {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
                Adjuntar foto ({photos.length})
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadPhoto(f);
                    e.target.value = '';
                  }}
                />
              </label>
              <Button type="button" size="sm" onClick={() => void handleCreate()} disabled={saving} className="bg-brand-600 text-white hover:bg-brand-700">
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Guardar levantamiento
              </Button>
            </div>
          </div>

          {/* Historial de visitas */}
          <div className="space-y-2">
            <p className="font-semibold text-stone-700">Visitas registradas</p>
            {loading ? (
              <div className="py-4 text-center text-stone-500">Cargando…</div>
            ) : visits.length === 0 ? (
              <p className="rounded-lg border border-dashed border-stone-200 py-6 text-center text-stone-500">
                Sin levantamientos registrados para este cliente.
              </p>
            ) : (
              visits.map((v) => (
                <div key={v.id} className="rounded-lg border border-stone-200 bg-white p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-stone-900">{v.title}</p>
                      <p className="text-[11px] text-stone-500">
                        {v.scheduledDate ? `${v.scheduledDate}${v.scheduledTime ? ` ${v.scheduledTime}` : ''}` : 'Sin fecha'}
                        {v.address ? ` · ${v.address}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-medium',
                          v.status === 'REALIZADA'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : v.status === 'CANCELADA'
                              ? 'border-stone-200 bg-stone-100 text-stone-500'
                              : 'border-cyan-200 bg-cyan-50 text-cyan-800'
                        )}
                      >
                        {MEASUREMENT_STATUS_LABELS[v.status]}
                      </span>
                      {v.status === 'PROGRAMADA' && (
                        <>
                          <Button type="button" variant="outline" size="sm" className="h-6 px-2 text-[10px]" onClick={() => void setVisitStatus(v.id, 'REALIZADA')}>
                            <Check className="h-3 w-3" /> Realizada
                          </Button>
                          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-[10px] text-rose-600" onClick={() => void setVisitStatus(v.id, 'CANCELADA')}>
                            Cancelar
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                  {v.items.length > 0 && (
                    <ul className="grid gap-1 sm:grid-cols-2">
                      {v.items.map((it) => (
                        <li key={it.id} className="rounded bg-stone-50 px-2 py-1 text-[11px] text-stone-700">
                          <strong>{it.zone}</strong>: {it.widthMm ?? '—'} × {it.heightMm ?? '—'} × {it.depthMm ?? '—'} mm
                        </li>
                      ))}
                    </ul>
                  )}
                  {v.photos.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {v.photos.map((p, idx) => (
                        <a key={idx} href={p.url} target="_blank" rel="noreferrer" className="block h-14 w-14 overflow-hidden rounded border border-stone-200">
                          <img src={p.url} alt={p.caption || 'Foto de obra'} className="h-full w-full object-cover" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
