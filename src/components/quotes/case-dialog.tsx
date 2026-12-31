'use client';

/* Un caso de posventa: lo acordado y lo reportado, cobertura (informativa), diagnóstico y
   responsabilidad (decisión humana), programación, evidencia, resolución, reapertura y el historial
   completo. Nada se borra: cada cambio queda como evento. Ver docs/GARANTIAS.md. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ExternalLink, FileText, Loader2, Paperclip } from 'lucide-react';
import { formatDate, money } from '@/lib/format';
import {
  CASE_EVENT_LABELS,
  CASE_STATUS_LABELS,
  CORRECTIVE_RESOLUTIONS,
  EVIDENCE_KINDS,
  EVIDENCE_KIND_LABELS,
  RESOLUTIONS,
  RESOLUTION_LABELS,
  RESPONSIBILITIES,
  RESPONSIBILITY_LABELS,
  type EvidenceKind,
  type Resolution,
  type Responsibility,
} from '@/lib/warranty';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { CASE_STATUS_STYLE, COVERAGE_STYLE, callApi, todayInput, type CaseView } from './case-shared';

const base = (c: { quotationId: string; id: string }) => `/api/quotations/${c.quotationId}/cases/${c.id}`;

export default function CaseDialog({
  quotationId,
  caseId,
  onClose,
  onChanged,
  onOpenOrder,
}: {
  quotationId: string;
  caseId: string;
  onClose: () => void;
  onChanged: () => void;
  onOpenOrder?: (quotationId: string) => void;
}) {
  const [c, setC] = useState<CaseView | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [diagnosis, setDiagnosis] = useState('');
  const [responsibility, setResponsibility] = useState<Responsibility>('PENDIENTE');
  const [respNote, setRespNote] = useState('');
  const [reported, setReported] = useState('');
  const [schedDate, setSchedDate] = useState(todayInput());
  const [schedNote, setSchedNote] = useState('');
  const [evKind, setEvKind] = useState<EvidenceKind>('FOTO');
  const [evRef, setEvRef] = useState('');
  const [evDesc, setEvDesc] = useState('');
  const [uploadingEv, setUploadingEv] = useState(false);
  const evFileRef = useRef<HTMLInputElement>(null);
  const [resolution, setResolution] = useState<Resolution>('REPOSICION');
  const [resNote, setResNote] = useState('');
  const [resQty, setResQty] = useState('');
  const [resCost, setResCost] = useState('');
  const [reopenReason, setReopenReason] = useState('');

  const apply = useCallback((view: CaseView) => {
    setC(view);
    setDiagnosis(view.diagnosis ?? '');
    setResponsibility(view.responsibility as Responsibility);
    setRespNote(view.responsibilityNote ?? '');
    setReported(view.reportedMeasure ?? '');
    setResQty(String(view.qty));
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      const r = await callApi<{ case: CaseView }>('GET', `/api/quotations/${quotationId}/cases/${caseId}`);
      if (!live) return;
      if (r.ok) apply(r.data.case);
      else setError(true);
    })();
    return () => {
      live = false;
    };
  }, [quotationId, caseId, apply]);

  async function act(body: Record<string, unknown>, done: string, reset?: () => void) {
    if (!c) return;
    setBusy(true);
    const r = await callApi<{ case: CaseView }>('PATCH', base(c), body);
    setBusy(false);
    if (!r.ok) return void toast.error(r.error);
    toast.success(done);
    reset?.();
    apply(r.data.case);
    onChanged();
  }

  async function uploadEvidenceFile(file: File) {
    setUploadingEv(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/evidence/upload', { method: 'POST', body: fd });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error ?? 'No se pudo subir el archivo');
        return;
      }
      setEvRef(data.url);
      if (data.kind === 'FOTO' || data.kind === 'DOCUMENTO') setEvKind(data.kind);
      if (!evDesc.trim()) setEvDesc(file.name);
      toast.success('Archivo subido. Pulsa «Agregar» para adjuntarlo al caso.');
    } catch {
      toast.error('No se pudo conectar para subir el archivo');
    } finally {
      setUploadingEv(false);
      if (evFileRef.current) evFileRef.current.value = '';
    }
  }

  const resolved = c?.status === 'RESUELTO';
  const corrective = CORRECTIVE_RESOLUTIONS.includes(resolution);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[88vh] overflow-y-auto" aria-describedby={undefined}>
        {!c ? (
          <div className="py-10 text-center text-sm text-stone-500" role="status">
            {error ? 'No se pudo cargar el caso.' : <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label="Cargando" />}
            <DialogTitle className="sr-only">Caso de posventa</DialogTitle>
          </div>
        ) : (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  Caso {c.folio}
                  <Badge variant="outline" className={cn('text-[11px] font-medium', CASE_STATUS_STYLE[c.status])}>
                    {CASE_STATUS_LABELS[c.status]}
                  </Badge>
                </DialogTitle>
                {onOpenOrder && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 text-xs"
                    onClick={() => {
                      onClose();
                      onOpenOrder(c.quotationId);
                    }}
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden />
                    Ver pedido {c.quotation.orderCode ?? ''}
                  </Button>
                )}
              </div>
              <DialogDescription>
                {c.quotation.clientName} · {c.qty} × {c.lineLabel}
              </DialogDescription>
            </DialogHeader>

            <div className={cn('rounded-md border px-3 py-2 text-xs', COVERAGE_STYLE[c.coverage.status])} role="note">
              <strong>Cobertura (informativa).</strong> {c.coverage.message}
            </div>

            <div className="grid gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm sm:grid-cols-2">
              <Info label="Lo acordado al abrir" value={`${c.lineLabel} · rev. ${c.orderRev}`} />
              <Info label="Entrega de origen" value={`${formatDate(c.delivery.deliveredAt)}${c.delivery.receiverName ? ` · recibió ${c.delivery.receiverName}` : ''}`} />
              <Info label="Problema detectado el" value={formatDate(c.occurredAt)} />
              <Info label="Abierto por" value={c.createdByName ?? '—'} />
              <div className="sm:col-span-2">
                <Info label="Problema" value={c.problem} />
              </div>
            </div>

            {/* Diagnóstico y responsabilidad */}
            <section aria-label="Diagnóstico" className="space-y-2">
              <h3 className="text-sm font-semibold text-stone-800">Diagnóstico y responsabilidad</h3>
              <p className="text-xs text-stone-500">La responsabilidad la decide una persona; el sistema no la asigna.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="case-resp" className="text-xs">Responsabilidad</Label>
                  <Select value={responsibility} onValueChange={(v) => setResponsibility(v as Responsibility)} disabled={resolved}>
                    <SelectTrigger id="case-resp" aria-label="Responsabilidad"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {RESPONSIBILITIES.map((r) => <SelectItem key={r} value={r}>{RESPONSIBILITY_LABELS[r]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="case-resp-note" className="text-xs">Nota de responsabilidad</Label>
                  <Input id="case-resp-note" value={respNote} onChange={(e) => setRespNote(e.target.value)} disabled={resolved} maxLength={500} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="case-reported" className="text-xs">Medida o dato que reporta el cliente</Label>
                  <Input id="case-reported" value={reported} onChange={(e) => setReported(e.target.value)} disabled={resolved} maxLength={200} placeholder="p. ej. 597 × 300 mm" />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="case-diag" className="text-xs">Diagnóstico</Label>
                  <Textarea id="case-diag" value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} disabled={resolved} maxLength={1000} rows={2} />
                </div>
              </div>
              {!resolved && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => act({ action: 'update', diagnosis, responsibility, responsibilityNote: respNote, reportedMeasure: reported }, 'Diagnóstico guardado')}
                >
                  Guardar diagnóstico
                </Button>
              )}
            </section>

            {/* Programación */}
            {!resolved && (
              <section aria-label="Programación" className="space-y-2">
                <h3 className="text-sm font-semibold text-stone-800">Programar la atención</h3>
                {c.scheduledFor && <p className="text-xs text-stone-600">Programado para el {formatDate(c.scheduledFor)}{c.scheduleNote ? ` · ${c.scheduleNote}` : ''}</p>}
                <div className="grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
                  <div className="space-y-1">
                    <Label htmlFor="case-sched" className="text-xs">Fecha</Label>
                    <Input id="case-sched" type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="case-sched-note" className="text-xs">Nota (opcional)</Label>
                    <Input id="case-sched-note" value={schedNote} onChange={(e) => setSchedNote(e.target.value)} maxLength={500} />
                  </div>
                  <Button size="sm" variant="outline" disabled={busy || !schedDate} onClick={() => act({ action: 'schedule', scheduledFor: schedDate, note: schedNote }, 'Atención programada')}>
                    {c.scheduledFor ? 'Reprogramar' : 'Programar'}
                  </Button>
                </div>
              </section>
            )}

            {/* Evidencia */}
            <section aria-label="Evidencia" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-stone-800">Evidencia</h3>
                <div>
                  <input
                    ref={evFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                    className="sr-only"
                    aria-label="Subir foto o PDF de evidencia"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void uploadEvidenceFile(f);
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 text-xs"
                    disabled={uploadingEv || busy}
                    onClick={() => evFileRef.current?.click()}
                  >
                    {uploadingEv ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                    ) : (
                      <Paperclip className="h-3 w-3" aria-hidden />
                    )}
                    Subir foto / PDF
                  </Button>
                </div>
              </div>
              <p className="text-xs text-stone-500">Sube fotos o PDFs (máx. 8 MB) o agrega referencias. La evidencia solo se agrega.</p>
              {c.evidence.length === 0 ? (
                <p className="text-xs text-stone-500">Sin evidencia registrada.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {c.evidence.map((e) => {
                    const isFile = !!e.reference?.startsWith('/api/evidence/');
                    const isPdf = isFile && e.reference!.toLowerCase().endsWith('.pdf');
                    return (
                      <li key={e.id} className="flex items-start gap-2.5 rounded border border-stone-200 px-2.5 py-2">
                        {isFile && !isPdf && (
                          <a href={e.reference!} target="_blank" rel="noreferrer" className="shrink-0">
                            <img
                              src={e.reference!}
                              alt={e.description || 'Evidencia'}
                              className="h-12 w-12 rounded border border-stone-200 object-cover hover:opacity-80"
                            />
                          </a>
                        )}
                        {isFile && isPdf && (
                          <a
                            href={e.reference!}
                            target="_blank"
                            rel="noreferrer"
                            className="flex h-12 w-12 shrink-0 items-center justify-center rounded border border-stone-200 bg-stone-50 text-rose-600 hover:bg-stone-100"
                            title="Abrir PDF"
                          >
                            <FileText className="h-5 w-5" aria-hidden />
                          </a>
                        )}
                        <div className="min-w-0 flex-1">
                          <div>
                            <span className="font-medium">{EVIDENCE_KIND_LABELS[e.kind as EvidenceKind] ?? e.kind}</span>
                            {e.description && <> · {e.description}</>}
                            {e.reference && !isFile && <> · {e.reference}</>}
                          </div>
                          <div className="text-[11px] text-stone-400 mt-0.5">
                            {formatDate(e.createdAt)}{e.byName ? ` · ${e.byName}` : ''}
                            {isFile && (
                              <>
                                {' · '}
                                <a href={e.reference!} target="_blank" rel="noreferrer" className="text-amber-700 hover:underline">
                                  Abrir archivo
                                </a>
                              </>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {evRef.startsWith('/api/evidence/') && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-800">
                  <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate flex-1">Archivo listo para agregar: {evDesc || evRef}</span>
                </div>
              )}
              <div className="grid gap-2 sm:grid-cols-[8rem_1fr_1fr_auto] sm:items-end">
                <div className="space-y-1">
                  <Label htmlFor="ev-kind" className="text-xs">Tipo</Label>
                  <Select value={evKind} onValueChange={(v) => setEvKind(v as EvidenceKind)}>
                    <SelectTrigger id="ev-kind" aria-label="Tipo de evidencia"><SelectValue /></SelectTrigger>
                    <SelectContent>{EVIDENCE_KINDS.map((k) => <SelectItem key={k} value={k}>{EVIDENCE_KIND_LABELS[k]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ev-ref" className="text-xs">Referencia (nombre o enlace)</Label>
                  <Input id="ev-ref" value={evRef} onChange={(e) => setEvRef(e.target.value)} maxLength={300} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ev-desc" className="text-xs">Descripción</Label>
                  <Input id="ev-desc" value={evDesc} onChange={(e) => setEvDesc(e.target.value)} maxLength={1000} />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || (!evRef.trim() && !evDesc.trim())}
                  onClick={() => act({ action: 'evidence', kind: evKind, reference: evRef, description: evDesc }, 'Evidencia agregada', () => { setEvRef(''); setEvDesc(''); })}
                >
                  Agregar
                </Button>
              </div>
            </section>

            {/* Resolución */}
            <section aria-label="Resolución" className="space-y-2 rounded-lg border border-stone-200 p-3">
              <h3 className="text-sm font-semibold text-stone-800">Resolución</h3>
              {resolved ? (
                <>
                  <p className="text-sm">
                    <strong>{RESOLUTION_LABELS[c.resolution as Resolution] ?? c.resolution}</strong>
                    {c.resolvedAt && <span className="text-stone-500"> · {formatDate(c.resolvedAt)}</span>}
                  </p>
                  {c.resolutionNote && <p className="text-sm text-stone-700">«{c.resolutionNote}»</p>}
                  <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                    <div className="space-y-1">
                      <Label htmlFor="case-reopen" className="text-xs">Motivo para reabrir</Label>
                      <Input id="case-reopen" value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} maxLength={500} />
                    </div>
                    <Button size="sm" variant="outline" disabled={busy || !reopenReason.trim()} onClick={() => act({ action: 'reopen', reason: reopenReason }, 'Caso reabierto', () => setReopenReason(''))}>
                      Reabrir caso
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor="res-kind" className="text-xs">Cómo se resuelve</Label>
                      <Select value={resolution} onValueChange={(v) => setResolution(v as Resolution)}>
                        <SelectTrigger id="res-kind" aria-label="Resolución"><SelectValue /></SelectTrigger>
                        <SelectContent>{RESOLUTIONS.map((r) => <SelectItem key={r} value={r}>{RESOLUTION_LABELS[r]}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    {corrective && (
                      <>
                        <div className="space-y-1">
                          <Label htmlFor="res-qty" className="text-xs">Piezas del trabajo</Label>
                          <Input id="res-qty" type="number" min={1} max={c.qty} value={resQty} onChange={(e) => setResQty(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="res-cost" className="text-xs">Costo interno (opcional)</Label>
                          <Input id="res-cost" type="number" min={0} step="0.01" value={resCost} onChange={(e) => setResCost(e.target.value)} placeholder="0.00" />
                        </div>
                      </>
                    )}
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor="res-note" className="text-xs">Nota de resolución (obligatoria)</Label>
                      <Textarea id="res-note" value={resNote} onChange={(e) => setResNote(e.target.value)} maxLength={1000} rows={2} />
                    </div>
                  </div>
                  <p className="text-xs text-stone-500">
                    {corrective
                      ? 'Se registra un trabajo correctivo con costo interno. No crea un pedido, un anticipo ni suma cantidades vendidas.'
                      : resolution === 'COBRABLE'
                        ? 'No crea venta ni cobro: un trabajo cobrable requiere una oferta explícita aparte.'
                        : 'El caso se cierra sin trabajo adicional.'}
                  </p>
                  <Button
                    size="sm"
                    disabled={busy || !resNote.trim()}
                    onClick={() =>
                      act(
                        {
                          action: 'resolve',
                          resolution,
                          note: resNote,
                          ...(corrective && resQty ? { qty: Number(resQty) } : {}),
                          ...(corrective && resCost !== '' ? { internalCost: Number(resCost) } : {}),
                        },
                        'Caso resuelto',
                        () => setResNote('')
                      )
                    }
                  >
                    Resolver caso
                  </Button>
                </>
              )}
            </section>

            {/* Trabajo correctivo */}
            {c.works.length > 0 && (
              <section aria-label="Trabajo correctivo" className="space-y-1">
                <h3 className="text-sm font-semibold text-stone-800">Trabajo correctivo (costo interno)</h3>
                <ul className="space-y-1 text-xs">
                  {c.works.map((w) => (
                    <li key={w.id} className={cn('rounded border border-stone-200 px-2 py-1', w.voidedAt && 'text-stone-400 line-through')}>
                      {w.kind === 'REPOSICION' ? 'Reposición' : 'Reparación'} · {w.qty} pieza(s) · {w.internalCost === null ? 'costo sin definir' : money(w.internalCost)}
                      {w.voidedAt && <span className="no-underline"> · anulado: {w.voidReason}</span>}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-stone-600">Costo interno vigente: <strong>{money(c.internalCostTotal)}</strong></p>
              </section>
            )}

            {/* Historial */}
            <section aria-label="Historial" className="space-y-1">
              <h3 className="text-sm font-semibold text-stone-800">Historial</h3>
              <ol className="space-y-1 text-xs">
                {c.events.map((e) => (
                  <li key={e.id} className="rounded bg-stone-50 px-2 py-1">
                    <span className="font-medium">{CASE_EVENT_LABELS[e.type] ?? e.type}</span>
                    <span className="text-stone-400"> · {formatDate(e.createdAt)}{e.byName ? ` · ${e.byName}` : ''}</span>
                    {e.note && <div className="text-stone-600">{e.note}</div>}
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wide text-stone-500">{label}</div>
      <div className="text-stone-800">{value}</div>
    </div>
  );
}
