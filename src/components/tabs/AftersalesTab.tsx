'use client';

/* Posventa: la política de cobertura (versionada; pendiente de configurar mientras el propietario no la
   defina) y los casos de todos los pedidos. Ver docs/GARANTIAS.md. */
import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import { formatDate } from '@/lib/format';
import {
  CASE_STATUSES,
  CASE_STATUS_LABELS,
  START_EVENTS,
  START_EVENT_LABELS,
  WARRANTY_KINDS,
  WARRANTY_KIND_LABELS,
  type StartEvent,
  type WarrantyKind,
} from '@/lib/warranty';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import CaseDialog from '@/components/quotes/case-dialog';
import { CASE_STATUS_STYLE, COVERAGE_SHORT, COVERAGE_STYLE, callApi, type CaseView } from '@/components/quotes/case-shared';

interface PolicyRow {
  id: string;
  kind: WarrantyKind;
  version: number;
  coveredObject: string;
  startEvent: StartEvent;
  termDays: number | null;
  conditions: string | null;
  exclusions: string | null;
  source: string;
  createdByName: string | null;
  createdAt: string;
}
type PolicyMap = Record<WarrantyKind, { current: PolicyRow | null; history: PolicyRow[] }>;

const ALL = 'TODOS';

export default function AftersalesTab({ onNavigate }: TabProps) {
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);
  const openOrder = (quotationId: string) => {
    setOpenQuotationId(quotationId);
    onNavigate?.('cotizaciones');
  };
  const [policies, setPolicies] = useState<PolicyMap | null>(null);
  const [cases, setCases] = useState<CaseView[]>([]);
  const [status, setStatus] = useState<string>(ALL);
  const [q, setQ] = useState('');
  const [openCase, setOpenCase] = useState<{ quotationId: string; id: string } | null>(null);
  const [editKind, setEditKind] = useState<WarrantyKind | null>(null);
  const [error, setError] = useState(false);
  // Sube para volver a pedir los casos después de un cambio
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      const r = await callApi<{ policies: PolicyMap }>('GET', '/api/warranty-policies');
      if (!live) return;
      if (r.ok) setPolicies(r.data.policies);
      else setError(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const params = new URLSearchParams();
      if (status !== ALL) params.set('status', status);
      if (q.trim()) params.set('q', q.trim());
      const r = await callApi<{ cases: CaseView[] }>('GET', `/api/cases?${params.toString()}`);
      if (!live) return;
      if (r.ok) {
        setCases(r.data.cases);
        setError(false);
      } else setError(true);
    }, q ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [status, q, tick]);

  return (
    <div className="space-y-6 pb-12">
      <Card>
        <CardHeader>
          <CardTitle>Política de cobertura</CardTitle>
          <CardDescription>
            El sistema no inventa plazos ni condiciones: mientras el propietario no confirme una política, la cobertura queda pendiente de configurar y la decisión de cada caso es manual.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          {WARRANTY_KINDS.map((kind) => {
            const cur = policies?.[kind].current ?? null;
            const history = policies?.[kind].history ?? [];
            return (
              <div key={kind} className="space-y-2 rounded-lg border border-stone-200 p-3" aria-label={`Política de ${WARRANTY_KIND_LABELS[kind]}`}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">{WARRANTY_KIND_LABELS[kind]}</h3>
                  {cur ? (
                    <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-[11px] text-emerald-800">Versión {cur.version}</Badge>
                  ) : (
                    <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[11px] text-amber-900">Pendiente de configurar</Badge>
                  )}
                </div>
                {cur ? (
                  <dl className="space-y-1 text-xs text-stone-700">
                    <Row label="Cubre" value={cur.coveredObject} />
                    <Row label="Empieza con" value={START_EVENT_LABELS[cur.startEvent]} />
                    <Row label="Plazo" value={cur.termDays === null ? 'Sin definir (no se calcula vigencia)' : `${cur.termDays} días`} />
                    {cur.conditions && <Row label="Condiciones" value={cur.conditions} />}
                    {cur.exclusions && <Row label="Exclusiones" value={cur.exclusions} />}
                    <Row label="Confirmó" value={`${cur.source} · ${formatDate(cur.createdAt)}`} />
                  </dl>
                ) : (
                  <p className="text-xs text-stone-600">Sin política confirmada: no se promete ni se calcula garantía. Los casos se abren y se resuelven a mano.</p>
                )}
                {history.length > 1 && (
                  <details className="text-xs text-stone-600">
                    <summary className="cursor-pointer">Versiones anteriores ({history.length - 1})</summary>
                    <ul className="mt-1 space-y-1">
                      {history.slice(1).map((h) => (
                        <li key={h.id}>v{h.version} · {h.termDays === null ? 'sin plazo' : `${h.termDays} días`} · {formatDate(h.createdAt)} · {h.source}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {isAdmin && (
                  <Button size="sm" variant="outline" onClick={() => setEditKind(kind)}>
                    {cur ? 'Nueva versión' : 'Definir política'}
                  </Button>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Casos de posventa</CardTitle>
          <CardDescription>Se abren desde el detalle de un pedido, a partir de una entrega real.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="aft-status" className="text-xs">Estado</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger id="aft-status" aria-label="Filtrar por estado" className="w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Todos</SelectItem>
                  {CASE_STATUSES.map((s) => <SelectItem key={s} value={s}>{CASE_STATUS_LABELS[s]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-48 flex-1 space-y-1">
              <Label htmlFor="aft-q" className="text-xs">Buscar</Label>
              <Input id="aft-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cliente, pedido, pieza o problema" />
            </div>
          </div>
          {error && <p className="text-xs text-red-700">No se pudo cargar la información.</p>}
          {cases.length === 0 ? (
            <p className="py-6 text-center text-sm text-stone-500">No hay casos con esos filtros.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-stone-200">
              <Table>
                <TableHeader className="bg-stone-100">
                  <TableRow>
                    <TableHead>Caso</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Pieza</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead>Cobertura</TableHead>
                    <TableHead>Detectado</TableHead>
                    <TableHead className="text-right">Pedido</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {cases.map((c) => (
                    <TableRow key={c.id} className="cursor-pointer" onClick={() => setOpenCase({ quotationId: c.quotationId, id: c.id })}>
                      <TableCell>
                        <button type="button" className="font-mono text-xs underline-offset-2 hover:underline" aria-label={`Abrir el caso ${c.folio}`}>{c.folio}</button>
                      </TableCell>
                      <TableCell>{c.quotation.clientName}</TableCell>
                      <TableCell className="max-w-48 truncate">{c.qty} × {c.lineLabel}</TableCell>
                      <TableCell><Badge variant="outline" className={cn('text-[11px] font-medium', CASE_STATUS_STYLE[c.status])}>{CASE_STATUS_LABELS[c.status]}</Badge></TableCell>
                      <TableCell><Badge variant="outline" className={cn('text-[11px] font-normal', COVERAGE_STYLE[c.coverage.status])}>{COVERAGE_SHORT[c.coverage.status]}</Badge></TableCell>
                      <TableCell>{formatDate(c.occurredAt)}</TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 gap-1 px-2 text-xs text-amber-700"
                          onClick={(e) => {
                            e.stopPropagation();
                            openOrder(c.quotationId);
                          }}
                        >
                          <ExternalLink className="h-3 w-3" aria-hidden />
                          {c.quotation.orderCode ?? 'Ver'}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {openCase && (
        <CaseDialog
          quotationId={openCase.quotationId}
          caseId={openCase.id}
          onClose={() => setOpenCase(null)}
          onChanged={() => setTick((t) => t + 1)}
          onOpenOrder={openOrder}
        />
      )}
      {editKind && (
        <PolicyDialog
          kind={editKind}
          previous={policies?.[editKind].current ?? null}
          onClose={() => setEditKind(null)}
          onSaved={(next) => {
            setPolicies(next);
            setEditKind(null);
          }}
        />
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-24 shrink-0 text-stone-500">{label}</dt>
      <dd className="min-w-0 flex-1">{value}</dd>
    </div>
  );
}

function PolicyDialog({
  kind,
  previous,
  onClose,
  onSaved,
}: {
  kind: WarrantyKind;
  previous: PolicyRow | null;
  onClose: () => void;
  onSaved: (p: PolicyMap) => void;
}) {
  const [covered, setCovered] = useState(previous?.coveredObject ?? '');
  const [startEvent, setStartEvent] = useState<StartEvent>(previous?.startEvent ?? 'ENTREGA');
  const [term, setTerm] = useState(previous?.termDays != null ? String(previous.termDays) : '');
  const [conditions, setConditions] = useState(previous?.conditions ?? '');
  const [exclusions, setExclusions] = useState(previous?.exclusions ?? '');
  const [source, setSource] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const r = await callApi<{ policies: PolicyMap }>('POST', '/api/warranty-policies', {
      kind,
      coveredObject: covered,
      startEvent,
      termDays: term.trim() === '' ? null : Number(term),
      conditions,
      exclusions,
      source,
    });
    setSaving(false);
    if (!r.ok) return void toast.error(r.error);
    toast.success('Política guardada como una versión nueva');
    onSaved(r.data.policies);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{previous ? 'Nueva versión' : 'Definir'} · política de {WARRANTY_KIND_LABELS[kind]}</DialogTitle>
          <DialogDescription>
            Solo registra lo que el propietario confirmó. La versión anterior queda intacta y los casos ya abiertos conservan la suya.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor="pol-covered" className="text-xs">Qué cubre</Label>
            <Input id="pol-covered" value={covered} onChange={(e) => setCovered(e.target.value)} maxLength={300} />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="pol-start" className="text-xs">Empieza con</Label>
              <Select value={startEvent} onValueChange={(v) => setStartEvent(v as StartEvent)}>
                <SelectTrigger id="pol-start" aria-label="Evento de inicio"><SelectValue /></SelectTrigger>
                <SelectContent>{START_EVENTS.map((s) => <SelectItem key={s} value={s}>{START_EVENT_LABELS[s]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="pol-term" className="text-xs">Plazo en días (vacío = sin definir)</Label>
              <Input id="pol-term" type="number" min={1} max={3650} value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="pol-cond" className="text-xs">Condiciones</Label>
            <Textarea id="pol-cond" value={conditions} onChange={(e) => setConditions(e.target.value)} rows={2} maxLength={1000} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pol-excl" className="text-xs">Exclusiones</Label>
            <Textarea id="pol-excl" value={exclusions} onChange={(e) => setExclusions(e.target.value)} rows={2} maxLength={1000} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pol-source" className="text-xs">Quién o qué lo confirmó (obligatorio)</Label>
            <Input id="pol-source" value={source} onChange={(e) => setSource(e.target.value)} maxLength={200} placeholder="p. ej. el propietario, por escrito el 12 de diciembre" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button onClick={save} disabled={saving || !covered.trim() || !source.trim()}>{saving ? 'Guardando…' : 'Guardar versión'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
