'use client';

/* Entregas de un pedido: qué se entregó y qué falta, por línea. El estado y los pendientes vienen
   del servidor (mismo cálculo que valida las entregas): ver docs/ENTREGAS.md. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FileText, Loader2, PackageCheck, Paperclip, Undo2, X } from 'lucide-react';
import { formatDate } from '@/lib/format';
import {
  DELIVERY_MODES,
  DELIVERY_MODE_LABELS,
  DELIVERY_STATUS_LABELS,
  type DeliveryMode,
  type DeliveryProgress,
  type DeliveryStatus,
} from '@/lib/deliveries';
import type { QuotationStatus } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

interface DeliveryRow {
  id: string;
  kind: 'ENTREGA' | 'AJUSTE';
  deliveredAt: string;
  orderRev: number;
  receiverName: string | null;
  mode: DeliveryMode;
  address: string | null;
  installation: boolean;
  notes: string | null;
  reason: string | null;
  createdByName: string | null;
  adjusted: boolean;
  lines: { id: string; label: string; qty: number }[];
}

const STATUS_STYLE: Record<DeliveryStatus, string> = {
  SIN_ENTREGAS: 'bg-stone-100 text-stone-700 border-stone-300',
  PARCIAL: 'bg-amber-100 text-amber-800 border-amber-300',
  COMPLETA: 'bg-emerald-100 text-emerald-800 border-emerald-300',
};

const todayInput = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random());

const ATTACHMENT_RE = /\[Adjunto:\s*(\/api\/evidence\/[a-z0-9-]+\.(?:png|jpg|webp|gif|pdf))\]/i;

function parseDeliveryNote(notes: string | null): { text: string; attachmentUrl: string | null } {
  if (!notes) return { text: '', attachmentUrl: null };
  const match = notes.match(ATTACHMENT_RE);
  if (!match) return { text: notes, attachmentUrl: null };
  const text = notes.replace(match[0], '').trim();
  return { text, attachmentUrl: match[1] };
}

export default function DeliveriesPanel({
  quotationId,
  kind,
  cancelled,
  refreshKey,
  orderStatus,
  onMarkDelivered,
  onChanged,
}: {
  quotationId: string;
  kind: 'MUEBLE' | 'MAQUILA';
  cancelled: boolean;
  /** Cambia cuando se revisa el pedido: las líneas pedidas pueden haber cambiado */
  refreshKey: string;
  orderStatus?: QuotationStatus;
  onMarkDelivered?: () => void;
  onChanged?: () => void;
}) {
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [progress, setProgress] = useState<DeliveryProgress | null>(null);
  const [error, setError] = useState(false);
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [receiver, setReceiver] = useState('');
  const [deliveredAt, setDeliveredAt] = useState(todayInput());
  const [mode, setMode] = useState<DeliveryMode>(kind === 'MAQUILA' ? 'TALLER' : 'DOMICILIO');
  const [address, setAddress] = useState('');
  const [installation, setInstallation] = useState(false);
  const [notes, setNotes] = useState('');
  const [attachmentUrl, setAttachmentUrl] = useState<string | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Una clave por intento de alta: un doble clic o un reintento no duplican la entrega
  const [idempotencyKey, setIdempotencyKey] = useState(newKey);
  const [saving, setSaving] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<DeliveryRow | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/quotations/${quotationId}/deliveries`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setDeliveries(data.deliveries);
      setProgress(data.progress);
      setError(false);
    } catch {
      setError(true);
    }
    // refreshKey: se vuelve a pedir cuando se revisa el pedido
  }, [quotationId, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const chosen = Object.entries(qtys)
    .map(([key, v]) => ({ key, qty: Number(v) }))
    .filter((l) => Number.isFinite(l.qty) && l.qty > 0);

  function fillPending() {
    if (!progress) return;
    setQtys(Object.fromEntries(progress.lines.filter((l) => l.pending > 0).map((l) => [l.key, String(l.pending)])));
  }

  async function uploadAttachment(file: File) {
    setUploadingFile(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/evidence/upload', { method: 'POST', body: fd });
      const data = await res.json().catch(() => null);
      if (!res.ok) return void toast.error(data?.error ?? 'No se pudo subir el archivo');
      setAttachmentUrl(data.url);
      toast.success('Adjunto cargado');
    } catch {
      toast.error('No se pudo subir el archivo');
    } finally {
      setUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function register() {
    if (chosen.length === 0) return void toast.error('Indica cuánto se entrega de al menos una línea');
    if (!receiver.trim()) return void toast.error('Escribe quién recibe');
    if (mode === 'DOMICILIO' && !address.trim()) return void toast.error('Escribe la dirección de la entrega');
    setSaving(true);
    try {
      const finalNotes = [notes.trim(), attachmentUrl ? `[Adjunto: ${attachmentUrl}]` : '']
        .filter(Boolean)
        .join(' ');
      const res = await fetch(`/api/quotations/${quotationId}/deliveries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: chosen,
          receiverName: receiver.trim(),
          deliveredAt,
          mode,
          address: mode === 'DOMICILIO' ? address.trim() : undefined,
          installation: kind === 'MUEBLE' ? installation : undefined,
          notes: finalNotes || undefined,
          idempotencyKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return void toast.error(data?.error ?? 'No se pudo registrar la entrega');
      toast.success('Entrega registrada');
      setQtys({});
      setNotes('');
      setAttachmentUrl(null);
      setIdempotencyKey(newKey());
      await load();
      onChanged?.();
    } catch {
      toast.error('No se pudo registrar la entrega');
    } finally {
      setSaving(false);
    }
  }

  async function confirmAdjust() {
    if (!adjustTarget) return;
    if (!reason.trim()) return void toast.error('Escribe el motivo del ajuste');
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/deliveries/${adjustTarget.id}/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim(), deliveredAt: todayInput() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return void toast.error(data?.error ?? 'No se pudo registrar el ajuste');
      toast.success('Entrega ajustada');
      setAdjustTarget(null);
      setReason('');
      await load();
      onChanged?.();
    } catch {
      toast.error('No se pudo registrar el ajuste');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border border-stone-200 bg-white p-3 space-y-3" aria-label="Entregas del pedido">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-800">
          <PackageCheck className="h-4 w-4 text-sky-700" aria-hidden /> Entregas
        </h3>
        {progress && (
          <Badge variant="outline" className={cn('text-[11px]', STATUS_STYLE[progress.status])}>
            {DELIVERY_STATUS_LABELS[progress.status]}
          </Badge>
        )}
      </div>

      {error && <p className="text-xs text-rose-600">No se pudieron cargar las entregas.</p>}

      {progress && progress.lines.length > 0 && (
        <>
          <p className="text-xs text-stone-600">
            Entregado {progress.totalDelivered} de {progress.totalOrdered} · pendiente {progress.totalPending}
          </p>
          <div className="max-h-64 overflow-y-auto rounded-md border border-stone-100">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-stone-50 text-[11px] text-stone-500">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">Línea</th>
                  <th className="px-2 py-1.5 text-right font-medium">Pedido</th>
                  <th className="px-2 py-1.5 text-right font-medium">Entregado</th>
                  <th className="px-2 py-1.5 text-right font-medium">Pendiente</th>
                  {!cancelled && <th className="px-2 py-1.5 text-right font-medium">Entregar ahora</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {progress.lines.map((l) => (
                  <tr key={l.key}>
                    <td className="px-2 py-1.5">{l.label}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{l.ordered}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{Math.min(l.delivered, l.ordered)}</td>
                    <td className={cn('px-2 py-1.5 text-right tabular-nums', l.pending > 0 ? 'font-semibold text-amber-700' : 'text-emerald-700')}>
                      {l.pending}
                    </td>
                    {!cancelled && (
                      <td className="px-2 py-1 text-right">
                        <Input
                          inputMode="numeric"
                          aria-label={`Entregar ahora: ${l.label}`}
                          disabled={l.pending === 0}
                          value={qtys[l.key] ?? ''}
                          onChange={(e) => setQtys((s) => ({ ...s, [l.key]: e.target.value.replace(/\D/g, '') }))}
                          className="ml-auto h-7 w-16 text-right text-xs"
                          placeholder="0"
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {progress.removed.length > 0 && (
            <p className="text-[11px] text-amber-700">
              Ya no están en el pedido (se cambiaron al revisarlo), pero se habían entregado:{' '}
              {progress.removed.map((r) => `${r.label} (${r.delivered})`).join(', ')}.
            </p>
          )}
        </>
      )}

      {deliveries.length > 0 && (
        <ul className="divide-y divide-stone-100 text-xs">
          {deliveries.map((d) => (
            <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-1.5">
              <div className="min-w-0">
                <p className={cn('font-medium', d.kind === 'AJUSTE' ? 'text-rose-700' : 'text-stone-800', d.adjusted && 'line-through text-stone-400')}>
                  {d.kind === 'AJUSTE' ? 'Ajuste · ' : ''}
                  {formatDate(d.deliveredAt)} · {d.lines.reduce((s, l) => s + l.qty, 0)} pzas · {DELIVERY_MODE_LABELS[d.mode]}
                </p>
                <p className="text-[11px] text-stone-500">
                  {d.receiverName ? `Recibe ${d.receiverName}` : ''}
                  {d.installation ? ' · con instalación' : ''}
                  {d.createdByName ? ` · ${d.createdByName}` : ''}
                  {d.adjusted ? ' · ajustada' : ''}
                  {` · rev. ${d.orderRev}`}
                </p>
                {d.address && <p className="text-[11px] text-stone-500">{d.address}</p>}
                {(() => {
                  const parsed = parseDeliveryNote(d.notes);
                  const displayText = d.reason ?? parsed.text;
                  return (
                    <>
                      {displayText && <p className="text-[11px] italic text-stone-500">«{displayText}»</p>}
                      {parsed.attachmentUrl && (
                        <div className="mt-1">
                          {parsed.attachmentUrl.toLowerCase().endsWith('.pdf') ? (
                            <a
                              href={parsed.attachmentUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] text-amber-700 hover:bg-stone-100"
                            >
                              <FileText className="h-3 w-3" aria-hidden /> Ver acuse (PDF)
                            </a>
                          ) : (
                            <a href={parsed.attachmentUrl} target="_blank" rel="noreferrer" className="inline-block">
                              <img
                                src={parsed.attachmentUrl}
                                alt="Foto de entrega"
                                className="h-12 w-12 rounded border border-stone-200 object-cover hover:opacity-80"
                              />
                            </a>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
              <div className="flex gap-1">
                <a
                  href={`/api/quotations/${quotationId}/deliveries/${d.id}/pdf`}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-stone-600 hover:bg-stone-100"
                  aria-label={`Descargar el documento de la entrega del ${formatDate(d.deliveredAt)}`}
                >
                  <FileText className="h-3 w-3" aria-hidden /> PDF
                </a>
                {d.kind === 'ENTREGA' && !d.adjusted && (
                  <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[11px] text-stone-600" onClick={() => setAdjustTarget(d)}>
                    <Undo2 className="h-3 w-3" aria-hidden /> Ajustar
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {deliveries.length === 0 && !error && <p className="text-xs text-stone-500">Aún no hay entregas registradas.</p>}

      {cancelled ? (
        <p className="text-xs text-stone-500">El pedido está cancelado: ya no se registran entregas, solo se pueden ajustar.</p>
      ) : progress && progress.totalPending === 0 && progress.lines.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
          <p className="text-xs font-medium text-emerald-800">Todo el pedido está entregado.</p>
          {orderStatus !== 'ENTREGADA' && onMarkDelivered && (
            <Button type="button" size="sm" onClick={onMarkDelivered} className="h-7 bg-emerald-700 text-xs hover:bg-emerald-800">
              Marcar pedido como entregado
            </Button>
          )}
        </div>
      ) : (
        <form
          className="grid grid-cols-2 gap-2 border-t border-stone-100 pt-3 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            void register();
          }}
        >
          <div className="col-span-2 space-y-1">
            <Label htmlFor="del-receiver" className="text-[11px]">Recibe</Label>
            <Input id="del-receiver" maxLength={120} value={receiver} onChange={(e) => setReceiver(e.target.value)} className="h-8 text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="del-date" className="text-[11px]">Fecha</Label>
            <Input id="del-date" type="date" max={todayInput()} value={deliveredAt} onChange={(e) => setDeliveredAt(e.target.value)} className="h-8 text-xs" />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">Modalidad</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as DeliveryMode)}>
              <SelectTrigger className="h-8 text-xs" aria-label="Modalidad de entrega"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DELIVERY_MODES.map((m) => (
                  <SelectItem key={m} value={m}>{DELIVERY_MODE_LABELS[m]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {mode === 'DOMICILIO' && (
            <div className="col-span-2 space-y-1 sm:col-span-4">
              <Label htmlFor="del-address" className="text-[11px]">Dirección de esta entrega</Label>
              <Input id="del-address" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} className="h-8 text-xs" />
            </div>
          )}
          {kind === 'MUEBLE' && (
            <label className="col-span-2 flex items-center gap-2 text-xs text-stone-700 sm:col-span-4">
              <Checkbox checked={installation} onCheckedChange={(v) => setInstallation(v === true)} aria-label="La entrega incluye instalación" />
              La entrega incluye instalación (solo si fue contratada)
            </label>
          )}
          <div className="col-span-2 space-y-1 sm:col-span-4">
            <div className="flex items-center justify-between">
              <Label htmlFor="del-notes" className="text-[11px]">Observaciones (opcional)</Label>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                  className="sr-only"
                  aria-label="Adjuntar foto o acuse"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadAttachment(f);
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={uploadingFile || saving}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-6 gap-1 px-1.5 text-[11px] text-stone-600"
                >
                  {uploadingFile ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Paperclip className="h-3 w-3" aria-hidden />}
                  Adjuntar foto / acuse
                </Button>
              </div>
            </div>
            <Input id="del-notes" maxLength={240} value={notes} onChange={(e) => setNotes(e.target.value)} className="h-8 text-xs" />
            {attachmentUrl && (
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-700">
                <Paperclip className="h-3 w-3" aria-hidden />
                <a href={attachmentUrl} target="_blank" rel="noreferrer" className="hover:underline truncate">
                  Adjunto listo ({attachmentUrl.split('/').pop()})
                </a>
                <button
                  type="button"
                  onClick={() => setAttachmentUrl(null)}
                  className="text-stone-400 hover:text-rose-600"
                  aria-label="Quitar adjunto"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
          <div className="col-span-2 flex flex-wrap gap-2 sm:col-span-4">
            <Button type="submit" size="sm" disabled={saving} className="h-8 bg-sky-700 text-xs hover:bg-sky-800">
              Registrar entrega{chosen.length > 0 ? ` (${chosen.reduce((s, l) => s + l.qty, 0)} pzas)` : ''}
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={fillPending}>
              Entregar todo lo pendiente
            </Button>
          </div>
        </form>
      )}

      <Dialog open={!!adjustTarget} onOpenChange={(o) => !o && (setAdjustTarget(null), setReason(''))}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Ajustar entrega</DialogTitle>
            <DialogDescription>
              {adjustTarget &&
                `Entrega del ${formatDate(adjustTarget.deliveredAt)} (${adjustTarget.lines.reduce((s, l) => s + l.qty, 0)} pzas). La entrega original no se borra: se registra un ajuste que la anula y sus piezas vuelven a quedar pendientes. Después puedes registrar la entrega correcta.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="adj-reason" className="text-xs">Motivo (obligatorio)</Label>
            <Textarea id="adj-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} rows={3} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => (setAdjustTarget(null), setReason(''))}>Cancelar</Button>
            <Button disabled={saving || !reason.trim()} onClick={() => void confirmAdjust()} className="bg-rose-700 hover:bg-rose-800">
              Ajustar entrega
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
