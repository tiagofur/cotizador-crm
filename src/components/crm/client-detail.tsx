'use client';

/* ============================================================
 * ClientDetail — Ficha del cliente con historial de comunicación
 * ============================================================ */

import { useCallback, useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Phone,
  Mail,
  MapPin,
  Building2,
  MessageCircle,
  PhoneCall,
  Footprints,
  StickyNote,
  FileText,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Calculator,
  Trash2,
  CalendarClock,
  History,
  Ruler,
  Scissors,
  Send,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/lib/store';
import { billableTotal } from '@/lib/payments';
import { money } from '@/lib/format';
import { STATUS_LABELS } from '@/lib/types';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ClientDTO, ClientStage, InteractionDTO } from '@/lib/types';
import {
  CLIENT_KIND_LABELS,
  CLIENT_STAGES,
  CLIENT_STAGE_LABELS,
  INTERACTION_TYPE_LABELS,
  type InteractionType,
} from '@/lib/types';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { waPhone } from '@/lib/crm';
import LogInteractionDialog from '@/components/crm/log-interaction-dialog';
import { MeasurementsDialog } from '@/components/crm/measurements-dialog';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ClientDTO;
  onClientUpdated: (client: ClientDTO) => void;
  onLogInteraction: () => void;
  onEdit: () => void;
  onNewQuotation: () => void;
  onNewMaquila?: () => void;
  onOpenQuotation?: (quotationId: string) => void;
  /** Si existe, muestra el botón «WhatsApp» con plantillas */
  onWhatsApp?: () => void;
  /** Cambia cuando se registra/elimina una interacción desde fuera; recarga el historial */
  historyVersion?: number;
}

const TYPE_ICON: Record<InteractionType, React.ElementType> = {
  LLAMADA: PhoneCall,
  WHATSAPP: MessageCircle,
  EMAIL: Mail,
  VISITA: Footprints,
  COTIZACION: FileText,
  NOTA: StickyNote,
};

const TYPE_STYLE: Record<InteractionType, string> = {
  LLAMADA: 'bg-stone-100 text-stone-600',
  WHATSAPP: 'bg-emerald-100 text-emerald-700',
  EMAIL: 'bg-orange-100 text-orange-700',
  VISITA: 'bg-amber-100 text-amber-700',
  COTIZACION: 'bg-amber-600/15 text-amber-800',
  NOTA: 'bg-stone-100 text-stone-500',
};

const STAGE_BADGE: Record<ClientStage, string> = {
  NUEVO: 'bg-stone-100 text-stone-600 border-stone-200',
  PROSPECTANDO: 'bg-amber-50 text-amber-700 border-amber-200',
  CONTACTADO: 'bg-orange-50 text-orange-700 border-orange-200',
  COTIZADO: 'bg-amber-100 text-amber-800 border-amber-300',
  NEGOCIACION: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  GANADO: 'bg-emerald-600/15 text-emerald-800 border-emerald-300',
  PERDIDO: 'bg-red-50 text-red-600 border-red-200',
};

function relativeDays(iso: string | null): string {
  if (!iso) return 'Sin contacto registrado';
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 3600 * 1000));
  if (days <= 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  if (days < 30) return `Hace ${days} días`;
  const months = Math.floor(days / 30);
  return `Hace ${months} ${months === 1 ? 'mes' : 'meses'}`;
}

export default function ClientDetail({
  open,
  onOpenChange,
  client,
  onClientUpdated,
  onLogInteraction,
  onEdit,
  onNewQuotation,
  onNewMaquila,
  onOpenQuotation,
  onWhatsApp,
  historyVersion = 0,
}: Props) {
  const quotations = useAppStore((s) => s.quotations);
  const clientDocs = quotations.filter((q) => q.clientId === client.id);
  const soldTotal = clientDocs
    .filter((q) => q.orderCode && q.status !== 'CANCELADA')
    .reduce((s, q) => s + billableTotal(q), 0);
  const paidTotal = clientDocs
    .filter((q) => q.orderCode && q.status !== 'CANCELADA')
    .reduce((s, q) => s + (q.summary?.paidNet ?? 0), 0);
  const balanceTotal = clientDocs
    .filter((q) => q.orderCode && q.status !== 'CANCELADA')
    .reduce((s, q) => s + (q.summary?.balance ?? 0), 0);
  const [history, setHistory] = useState<InteractionDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<InteractionDTO | null>(null);
  const [deleting, setDeleting] = useState<InteractionDTO | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [measurementsOpen, setMeasurementsOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/clients/${client.id}/interactions`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Error al cargar el historial');
      setHistory(await res.json());
    } catch (e) {
      console.error(e);
      toast.error('No se pudo cargar el historial');
    } finally {
      setLoading(false);
    }
  }, [client.id]);

  // Al cambiar de cliente, limpia el historial del anterior mientras carga
  useEffect(() => {
    setHistory([]);
  }, [client.id]);

  useEffect(() => {
    if (open) loadHistory();
  }, [open, loadHistory, historyVersion]);

  async function changeStage(stage: string) {
    try {
      const res = await fetch(`/api/clients/${client.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Error al actualizar la etapa');
      onClientUpdated(data as ClientDTO);
      toast.success(`Etapa: ${CLIENT_STAGE_LABELS[stage as ClientStage]}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al actualizar la etapa');
    }
  }

  async function deleteInteraction() {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      const res = await fetch(`/api/interactions/${deleting.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data?.error || 'Error al eliminar');
      }
      const data = await res.json();
      setHistory((h) => h.filter((i) => i.id !== deleting.id));
      toast.success('Interacción eliminada');
      // El último contacto se recalculó en el servidor: la ficha y la lista deben mostrarlo
      if (data?.client) onClientUpdated(data.client as ClientDTO);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al eliminar');
    } finally {
      setDeletingBusy(false);
      setDeleting(null);
    }
  }

  function handleEdited(it: InteractionDTO, c: ClientDTO) {
    setHistory((h) =>
      [...h.filter((x) => x.id !== it.id), it].sort(
        (a, b) =>
          new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime() ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      ),
    );
    onClientUpdated(c);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-6">
            <div className="min-w-0">
              <DialogTitle className="text-lg leading-tight">{client.name}</DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                <span>{CLIENT_KIND_LABELS[client.kind]}</span>
                {client.company && (
                  <span className="inline-flex items-center gap-1">
                    · <Building2 className="w-3 h-3" aria-hidden /> {client.company}
                  </span>
                )}
                {client.city && (
                  <span className="inline-flex items-center gap-1">
                    · <MapPin className="w-3 h-3" aria-hidden /> {client.city}
                  </span>
                )}
              </DialogDescription>
            </div>
            <Select value={client.stage} onValueChange={changeStage}>
              <SelectTrigger
                size="sm"
                className={cn('w-[150px] border', STAGE_BADGE[client.stage], 'bg-white')}
                aria-label="Cambiar etapa del cliente"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLIENT_STAGES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {CLIENT_STAGE_LABELS[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </DialogHeader>

        {/* Datos de contacto: sin plantillas de WhatsApp se abre el chat directo si el teléfono es válido */}
        <div className="grid sm:grid-cols-2 gap-2 text-sm">
          {client.phone && (onWhatsApp ? (
            <button
              type="button"
              onClick={onWhatsApp}
              className="flex items-center gap-2 min-w-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 hover:border-emerald-300 hover:bg-emerald-50 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <MessageCircle className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden />
              <span className="truncate">{client.phone}</span>
              <Send className="w-3.5 h-3.5 text-emerald-500 shrink-0" aria-hidden />
            </button>
          ) : waPhone(client.phone) ? (
            <a
              href={`https://wa.me/${waPhone(client.phone)}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 min-w-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 hover:border-emerald-300 hover:bg-emerald-50 transition-colors"
            >
              <MessageCircle className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden />
              <span className="truncate">{client.phone}</span>
            </a>
          ) : (
            <div className="flex items-center gap-2 min-w-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
              <MessageCircle className="w-4 h-4 text-stone-400 shrink-0" aria-hidden />
              <span className="truncate">{client.phone}</span>
            </div>
          ))}
          {client.email && (
            <a
              href={`mailto:${client.email}`}
              className="flex items-center gap-2 min-w-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 hover:border-amber-300 hover:bg-amber-50 transition-colors"
            >
              <Mail className="w-4 h-4 text-amber-600 shrink-0" aria-hidden />
              <span className="truncate">{client.email}</span>
            </a>
          )}
          {client.address && (
            <div className="flex items-center gap-2 min-w-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 sm:col-span-2">
              <MapPin className="w-4 h-4 text-stone-400 shrink-0" aria-hidden />
              <span className="truncate text-stone-600">{client.address}</span>
            </div>
          )}
        </div>

        {client.discountPercent != null && (
          <p className="rounded-md bg-emerald-50 px-2 py-1.5 text-xs font-medium text-emerald-800">
            Descuento propio: −{client.discountPercent}% (precio distribuidor)
          </p>
        )}
        {client.notes && (
          <p className="text-xs text-stone-600 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
            {client.notes}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-500">
          <span className="inline-flex items-center gap-1">
            <History className="w-3.5 h-3.5" aria-hidden />
            Último contacto: <strong className="text-stone-700">{relativeDays(client.lastContactAt)}</strong>
          </span>
          {client.nextFollowUpAt && (
            <span className="inline-flex items-center gap-1">
              <CalendarClock className="w-3.5 h-3.5" aria-hidden />
              Seguimiento: <strong className="text-stone-700">{formatDate(client.nextFollowUpAt)}</strong>
            </span>
          )}
          {client.ownerName && (
            <span>
              Responsable: <strong className="text-stone-700">{client.ownerName}</strong>
            </span>
          )}
          <span>
            {client.quotationsCount} cotizaci{client.quotationsCount === 1 ? 'ón' : 'ones'}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px] border-amber-200 text-amber-800 hover:bg-amber-50"
            onClick={() => useAppStore.getState().openCreateTask({ clientId: client.id })}
          >
            + Nueva tarea
          </Button>
        </div>

        <Separator />

        {/* Tabs internas: Historial de comunicación y Documentos / saldos */}
        <Tabs defaultValue="historial" className="flex-1 min-h-0 flex flex-col">
          <TabsList className="w-fit bg-stone-100 p-1 shrink-0">
            <TabsTrigger value="historial" className="text-xs gap-1.5">
              Historial
              <Badge variant="secondary" className="h-4 px-1 text-[10px] bg-white">
                {history.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="documentos" className="text-xs gap-1.5">
              Documentos
              <Badge variant="secondary" className="h-4 px-1 text-[10px] bg-white">
                {clientDocs.length}
              </Badge>
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="historial"
            className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1 mt-2 space-y-2 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-stone-300"
          >
            {loading && history.length === 0 ? (
              <div className="flex items-center justify-center py-10 text-stone-500">
                <Loader2 className="w-5 h-5 animate-spin text-amber-600" aria-hidden />
              </div>
            ) : history.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                <History className="w-8 h-8 text-stone-300" aria-hidden />
                <p className="text-sm text-stone-500">
                  Aún no hay interacciones registradas con este cliente.
                </p>
              </div>
            ) : (
              history.map((it) => {
                const Icon = TYPE_ICON[it.type] ?? StickyNote;
                return (
                  <div
                    key={it.id}
                    className="group flex gap-3 rounded-lg border border-stone-200 bg-white p-3"
                  >
                    <div
                      className={cn(
                        'flex items-center justify-center w-8 h-8 rounded-lg shrink-0',
                        TYPE_STYLE[it.type] ?? 'bg-stone-100 text-stone-500'
                      )}
                    >
                      <Icon className="w-4 h-4" aria-hidden />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-sm font-medium leading-tight">
                          {it.subject || INTERACTION_TYPE_LABELS[it.type]}
                        </p>
                        <span className="text-[11px] text-stone-400 shrink-0">
                          {formatDate(it.occurredAt)}
                        </span>
                      </div>
                      <p className="text-xs text-stone-600 mt-0.5 whitespace-pre-wrap leading-relaxed">
                        {it.content}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1 self-start shrink-0">
                      <button
                        type="button"
                        onClick={() => setDeleting(it)}
                        aria-label="Eliminar interacción"
                        title="Eliminar interacción"
                        className="h-7 w-7 flex items-center justify-center rounded-md text-red-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 outline-none focus-visible:ring-2 focus-visible:ring-red-500 transition-opacity"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditing(it)}
                        aria-label="Editar interacción"
                        title="Editar interacción"
                        className="h-7 w-7 flex items-center justify-center rounded-md text-stone-300 hover:text-amber-600 hover:bg-amber-50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 outline-none focus-visible:ring-2 focus-visible:ring-amber-500 transition-opacity"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </TabsContent>

          <TabsContent
            value="documentos"
            className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1 mt-2 space-y-3"
          >
            <dl className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
                <dt className="text-[10px] uppercase tracking-wide text-stone-500">Vendido</dt>
                <dd className="text-sm font-bold tabular-nums text-stone-900">{money(soldTotal)}</dd>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2">
                <dt className="text-[10px] uppercase tracking-wide text-emerald-700">Cobrado</dt>
                <dd className="text-sm font-bold tabular-nums text-emerald-700">{money(paidTotal)}</dd>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2">
                <dt className="text-[10px] uppercase tracking-wide text-amber-800">Saldo</dt>
                <dd className="text-sm font-bold tabular-nums text-amber-800">{money(balanceTotal)}</dd>
              </div>
            </dl>
            {clientDocs.length === 0 ? (
              <p className="py-6 text-center text-sm text-stone-500">
                Aún no hay cotizaciones ni pedidos para este cliente.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {clientDocs.map((q) => (
                  <li key={q.id}>
                    <button
                      type="button"
                      onClick={() => onOpenQuotation?.(q.id)}
                      className="w-full rounded-lg border border-stone-200 bg-white px-3 py-2 text-left text-xs transition-colors hover:bg-stone-50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-amber-700">
                          {q.orderCode ?? q.folio}
                          {q.orderCode && (
                            <span className="ml-1 font-normal text-stone-400">({q.folio})</span>
                          )}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {STATUS_LABELS[q.status]}
                        </Badge>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-stone-500">
                        <span className="truncate">
                          {formatDate(q.createdAt)} · {q.kind === 'MAQUILA' ? 'Maquila' : 'Muebles'}
                          {q.title ? ` · ${q.title}` : ''}
                        </span>
                        <span className="font-semibold text-stone-900 tabular-nums">
                          {money(billableTotal(q))}
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        </Tabs>

        {/* Acciones */}
        <div className="flex flex-wrap gap-2 pt-1 shrink-0">
          <Button
            onClick={onLogInteraction}
            className="flex-1 bg-brand-600 hover:bg-brand-700 text-white"
          >
            <MessageSquarePlus className="w-4 h-4" aria-hidden />
            Registrar interacción
          </Button>
          <Button variant="outline" onClick={onEdit}>
            <Pencil className="w-4 h-4" aria-hidden />
            Editar
          </Button>
          {onWhatsApp && client.phone && (
            <Button
              variant="outline"
              onClick={onWhatsApp}
              className="border-emerald-200 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800"
            >
              <MessageCircle className="w-4 h-4" aria-hidden />
              WhatsApp
            </Button>
          )}
          <Button variant="outline" onClick={() => setMeasurementsOpen(true)}>
            <Ruler className="w-4 h-4 text-violet-700" aria-hidden />
            Levantamiento
          </Button>
          <Button variant="outline" onClick={onNewQuotation}>
            <Calculator className="w-4 h-4" aria-hidden />
            Cotizar
          </Button>
          {onNewMaquila && (
            <Button variant="outline" onClick={onNewMaquila}>
              <Scissors className="w-4 h-4 text-sky-600" aria-hidden />
              Maquila
            </Button>
          )}
        </div>
      </DialogContent>

      {editing && (
        <LogInteractionDialog
          open
          onOpenChange={(o) => !o && setEditing(null)}
          client={client}
          interaction={editing}
          onSaved={handleEdited}
        />
      )}

      <MeasurementsDialog
        open={measurementsOpen}
        onOpenChange={setMeasurementsOpen}
        clientId={client.id}
        clientName={client.name}
        clientAddress={client.address}
      />

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar esta interacción?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borrará del historial del cliente. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingBusy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                deleteInteraction();
              }}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deletingBusy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
