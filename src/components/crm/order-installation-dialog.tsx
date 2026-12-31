'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Camera, CheckCircle2, Loader2, Wrench } from 'lucide-react';
import {
  INSTALLATION_STATUSES,
  INSTALLATION_STATUS_LABELS,
  type InstallationDTO,
  type InstallationStatus,
  type MediaPhoto,
} from '@/lib/installation-board';
import { SignaturePad, type SignaturePadHandle } from '@/components/crm/signature-pad';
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

interface OrderInstallationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quotationId: string;
  orderCode: string;
  clientName: string;
  initial: InstallationDTO | null;
  onSaved: (inst: InstallationDTO) => void;
}

export function OrderInstallationDialog({
  open,
  onOpenChange,
  quotationId,
  orderCode,
  clientName,
  initial,
  onSaved,
}: OrderInstallationDialogProps) {
  const sigRef = useRef<SignaturePadHandle | null>(null);
  const [scheduledDate, setScheduledDate] = useState('');
  const [scheduledTime, setScheduledTime] = useState('');
  const [crew, setCrew] = useState('');
  const [status, setStatus] = useState<InstallationStatus>('AGENDADA');
  const [materials, setMaterials] = useState('');
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<MediaPhoto[]>([]);
  const [signedBy, setSignedBy] = useState('');
  const [signatureUrl, setSignatureUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setScheduledDate(initial?.scheduledDate ?? '');
    setScheduledTime(initial?.scheduledTime ?? '');
    setCrew(initial?.crew ?? '');
    setStatus(initial?.status ?? 'AGENDADA');
    setMaterials(initial?.materials ?? '');
    setNotes(initial?.notes ?? '');
    setPhotos(initial?.photos ?? []);
    setSignedBy(initial?.signedBy ?? '');
    setSignatureUrl(initial?.signatureUrl ?? null);
  }, [open, initial]);

  const uploadPhoto = async (file: File, stage: 'ANTES' | 'DESPUES') => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('category', 'installations');
      const res = await fetch('/api/uploads', { method: 'POST', body: form });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Error al subir foto');
      setPhotos((prev) => [...prev, { url: data.url, stage, caption: file.name }]);
      toast.success(`Foto (${stage}) agregada`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo subir la foto');
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async (overrideStatus?: InstallationStatus) => {
    setSaving(true);
    try {
      let nextSigUrl = signatureUrl;
      if (sigRef.current && !sigRef.current.isEmpty()) {
        const dataUrl = sigRef.current.toPngDataUrl();
        if (dataUrl) {
          const sigRes = await fetch('/api/uploads', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dataUrl, category: 'signatures' }),
          });
          const sigData = await sigRes.json().catch(() => null);
          if (!sigRes.ok) throw new Error(sigData?.error || 'No se pudo guardar la firma');
          nextSigUrl = sigData.url as string;
        }
      }

      const res = await fetch('/api/installations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quotationId,
          scheduledDate: scheduledDate || null,
          scheduledTime: scheduledTime || null,
          crew: crew.trim() || null,
          status: overrideStatus ?? status,
          materials: materials.trim() || null,
          notes: notes.trim() || null,
          photos,
          signatureUrl: nextSigUrl,
          signedBy: signedBy.trim() || null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo guardar la instalación');
      toast.success(
        (overrideStatus ?? status) === 'COMPLETADA'
          ? 'Instalación cerrada con evidencia'
          : 'Instalación guardada'
      );
      onSaved(data.installation as InstallationDTO);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar instalación');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Wrench className="h-4 w-4 text-violet-700" aria-hidden />
            Instalación · {orderCode} ({clientName})
          </DialogTitle>
          <DialogDescription>
            Agenda cuadrilla, registra fotos antes/después y captura la firma de conformidad.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1 text-xs">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="inst-date">Fecha</Label>
              <Input id="inst-date" type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} className="h-8 bg-white text-xs" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="inst-time">Hora</Label>
              <Input id="inst-time" type="time" value={scheduledTime} onChange={(e) => setScheduledTime(e.target.value)} className="h-8 bg-white text-xs" />
            </div>
            <div className="space-y-1">
              <Label>Estado</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as InstallationStatus)}>
                <SelectTrigger className="h-8 bg-white text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INSTALLATION_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {INSTALLATION_STATUS_LABELS[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="inst-crew">Cuadrilla / instalador</Label>
            <Input id="inst-crew" value={crew} onChange={(e) => setCrew(e.target.value)} placeholder="Ej. Equipo A" className="h-8 bg-white text-xs" />
          </div>

          <div className="space-y-1">
            <Label htmlFor="inst-mat">Materiales / insumos de obra</Label>
            <Input id="inst-mat" value={materials} onChange={(e) => setMaterials(e.target.value)} placeholder="Silicón, taquetes, herrajes extra…" className="h-8 bg-white text-xs" />
          </div>

          <div className="space-y-1">
            <Label htmlFor="inst-notes">Notas</Label>
            <Textarea id="inst-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="bg-white text-xs" />
          </div>

          {/* Fotos */}
          <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-stone-700">Fotos ({photos.length})</span>
              {(['ANTES', 'DESPUES'] as const).map((stage) => (
                <label key={stage} className="inline-flex cursor-pointer items-center gap-1 rounded border border-stone-200 bg-white px-2 py-1 text-[11px] font-medium hover:bg-stone-100">
                  {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Camera className="h-3 w-3" />}
                  + {stage === 'ANTES' ? 'Antes' : 'Después'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void uploadPhoto(f, stage);
                      e.target.value = '';
                    }}
                  />
                </label>
              ))}
            </div>
            {photos.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {photos.map((p, idx) => (
                  <a key={idx} href={p.url} target="_blank" rel="noreferrer" className="relative h-16 w-16 overflow-hidden rounded border border-stone-200">
                    <img src={p.url} alt={p.caption || 'Foto'} className="h-full w-full object-cover" />
                    <span className="absolute bottom-0 inset-x-0 bg-black/60 text-center text-[9px] text-white">
                      {p.stage ?? 'OBRA'}
                    </span>
                  </a>
                ))}
              </div>
            )}
          </div>

          {/* Firma */}
          <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50 p-3">
            <div className="space-y-1">
              <Label htmlFor="inst-signedby">Recibe / firma (nombre)</Label>
              <Input id="inst-signedby" value={signedBy} onChange={(e) => setSignedBy(e.target.value)} placeholder="Nombre de quien recibe" className="h-8 bg-white text-xs" />
            </div>
            {signatureUrl && (
              <div className="rounded border border-stone-200 bg-white p-2">
                <p className="mb-1 text-[10px] text-stone-500">Firma guardada:</p>
                <img src={signatureUrl} alt="Firma de conformidad" className="h-16 object-contain" />
              </div>
            )}
            <SignaturePad ref={sigRef} />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => void handleSave('COMPLETADA')} disabled={saving} className="border-emerald-300 text-emerald-800 hover:bg-emerald-50">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Cerrar completada
          </Button>
          <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving} className="bg-brand-600 text-white hover:bg-brand-700">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
