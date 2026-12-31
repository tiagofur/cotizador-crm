'use client';

/* Lista de proyectos del distribuidor con sus dos carriles de estatus y las
   acciones disponibles según el momento: editar/enviar/vender/retirar/cancelar,
   PDFs para su cliente, y seguimiento de fábrica hasta la instalación. */

import { useMemo, useState } from 'react';
import type { DistributorProjectDTO, EndCustomerDTO } from '@/lib/distributors';
import { CANCEL_REASONS, DISTRIBUTOR_STAGE_LABELS, FACTORY_STAGE_LABELS } from '@/lib/distributors';
import { money, formatDate, num } from '@/lib/format';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  FileText,
  FileStack,
  Loader2,
  Package,
  Pencil,
  Plus,
  Send,
  Trash2,
  Undo2,
  XCircle,
  CheckCircle2,
  Wrench,
} from 'lucide-react';

interface Props {
  projects: DistributorProjectDTO[];
  onRefresh: () => Promise<void>;
  onEdit: (project: DistributorProjectDTO) => void;
  onNew: () => void;
}

/** Acciones que el servidor acepta según el momento del proyecto: la UI no debe ofrecer
 *  lo que va a terminar en 409. Editable en borrador/enviada o cuando la fábrica la rechazó. */
const canEditOrDrop = (p: DistributorProjectDTO) =>
  ['BORRADOR', 'ENVIADA'].includes(p.stage) || p.factory === 'RECHAZADA';

interface SalePreviewInfo {
  stored: { distributorTotal: number; customerTotal: number };
  current: { distributorTotal: number; customerTotal: number };
  pricesChanged: boolean;
}

const STAGE_BADGE: Record<string, string> = {
  BORRADOR: 'bg-stone-100 text-stone-700 border-stone-200',
  ENVIADA: 'bg-amber-50 text-amber-800 border-amber-200',
  VENDIDA: 'bg-violet-50 text-violet-800 border-violet-200',
  INSTALADA: 'bg-teal-50 text-teal-800 border-teal-200',
  CANCELADA: 'bg-red-50 text-red-600 border-red-200',
};

export default function PortalProjects({ projects, onRefresh, onEdit, onNew }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saleFor, setSaleFor] = useState<DistributorProjectDTO | null>(null);
  const [salePreview, setSalePreview] = useState<SalePreviewInfo | null>(null);
  const [cancelFor, setCancelFor] = useState<DistributorProjectDTO | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('Precio');
  const [cancelOther, setCancelOther] = useState('');
  const [deleteFor, setDeleteFor] = useState<DistributorProjectDTO | null>(null);

  const grouped = useMemo(
    () => ({
      abiertos: projects.filter((p) => !['INSTALADA', 'CANCELADA'].includes(p.stage)),
      historicos: projects.filter((p) => ['INSTALADA', 'CANCELADA'].includes(p.stage)),
    }),
    [projects]
  );

  async function act(project: DistributorProjectDTO, action: string, extra: Record<string, unknown> = {}) {
    setBusyId(project.id);
    try {
      const res = await fetch(`/api/portal/distributor/projects/${project.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo actualizar el proyecto');
        return false;
      }
      await onRefresh();
      return true;
    } catch {
      toast.error('No se pudo conectar con el servidor');
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function openSale(project: DistributorProjectDTO) {
    setBusyId(project.id);
    try {
      const res = await fetch(`/api/portal/distributor/projects/${project.id}/sale-preview`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo calcular la venta');
        return;
      }
      setSalePreview(data as SalePreviewInfo);
      setSaleFor(project);
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setBusyId(null);
    }
  }

  async function confirmSale() {
    if (!saleFor) return;
    const ok = await act(saleFor, 'submit', { confirm: true });
    if (ok) toast.success(`Venta registrada: la fábrica revisará ${saleFor.folio}`);
    setSaleFor(null);
    setSalePreview(null);
  }

  async function confirmCancel() {
    if (!cancelFor) return;
    const reason = cancelReason === 'Otro' ? cancelOther.trim() : cancelReason;
    const ok = await act(cancelFor, 'cancel', { reason });
    if (ok) toast.success(`${cancelFor.folio} cancelado`);
    setCancelFor(null);
    setCancelOther('');
  }

  async function confirmDelete() {
    if (!deleteFor) return;
    setBusyId(deleteFor.id);
    try {
      const res = await fetch(`/api/portal/distributor/projects/${deleteFor.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo eliminar');
        return;
      }
      toast.success(`${deleteFor.folio} eliminado`);
      setDeleteFor(null);
      await onRefresh();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setBusyId(null);
    }
  }

  if (projects.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-4 py-20 text-center">
          <div className="w-16 h-16 rounded-2xl bg-stone-100 flex items-center justify-center">
            <Package className="w-8 h-8 text-stone-400" aria-hidden />
          </div>
          <div className="space-y-1">
            <h3 className="font-semibold text-stone-900">Aún no tienes proyectos</h3>
            <p className="text-sm text-stone-500 max-w-sm">
              Arma un proyecto con el catálogo, ponle el precio que quieras a tu cliente y envíalo o regístralo como venta.
            </p>
          </div>
          <Button onClick={onNew} className="bg-brand-600 hover:bg-brand-700 text-white">
            <Plus className="w-4 h-4" aria-hidden />
            Crear mi primer proyecto
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Abiertos */}
      <section className="space-y-3" aria-label="Proyectos abiertos">
        <h2 className="text-sm font-semibold text-stone-800">Abiertos ({grouped.abiertos.length})</h2>
        {grouped.abiertos.length === 0 ? (
          <p className="text-sm text-stone-500">Nada abierto ahora mismo.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {grouped.abiertos.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                busy={busyId === p.id}
                onEdit={canEditOrDrop(p) ? () => onEdit(p) : undefined}
                onSend={() => act(p, 'send')}
                onSell={() => openSale(p)}
                onWithdraw={() => act(p, 'withdraw')}
                onCancel={canEditOrDrop(p) ? () => setCancelFor(p) : undefined}
                onDelete={canEditOrDrop(p) ? () => setDeleteFor(p) : undefined}
                onInstall={() => act(p, 'install')}
              />
            ))}
          </div>
        )}
      </section>

      {/* Historial */}
      {grouped.historicos.length > 0 && (
        <section className="space-y-3" aria-label="Instalados y cancelados">
          <h2 className="text-sm font-semibold text-stone-800">Instalados y cancelados ({grouped.historicos.length})</h2>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {grouped.historicos.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                busy={busyId === p.id}
                // Solo se reactiva una cancelación propia: la fábrica cancela el pedido vendido
                onReopen={p.stage === 'CANCELADA' && !p.submittedAt ? () => act(p, 'reopen') : undefined}
              />
            ))}
          </div>
        </section>
      )}

      {/* Venta: muestra el recálculo cuando los precios cambiaron */}
      <AlertDialog open={!!saleFor} onOpenChange={(o) => !o && (setSaleFor(null), setSalePreview(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Registrar la venta de {saleFor?.folio}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>El proyecto pasa a la fábrica como pedido por revisar y ya no podrás editarlo.</p>
                {salePreview?.pricesChanged && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-amber-900">
                    <p className="font-medium">Los precios de la fábrica cambiaron desde que cotizaste:</p>
                    <p>
                      Tu pago a la fábrica: {money(salePreview.stored.distributorTotal)} → <strong>{money(salePreview.current.distributorTotal)}</strong>
                    </p>
                    <p>
                      Precio a tu cliente: {money(salePreview.stored.customerTotal)} → <strong>{money(salePreview.current.customerTotal)}</strong>
                    </p>
                  </div>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void confirmSale(); }} className="bg-brand-600 hover:bg-brand-700 text-white">
              {salePreview?.pricesChanged ? 'Aceptar y vender' : 'Registrar venta'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cancelación con motivo */}
      <Dialog open={!!cancelFor} onOpenChange={(o) => !o && setCancelFor(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Cancelar {cancelFor?.folio}</DialogTitle>
            <DialogDescription>El motivo ayuda a la fábrica a entender qué pasó con tu cotización.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="cancel-reason">Motivo</Label>
              <Select value={cancelReason} onValueChange={setCancelReason}>
                <SelectTrigger id="cancel-reason" className="w-full bg-white" aria-label="Motivo de cancelación">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CANCEL_REASONS.map((r) => (
                    <SelectItem key={r} value={r}>{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {cancelReason === 'Otro' && (
              <div className="space-y-1.5">
                <Label htmlFor="cancel-other">Cuéntanos</Label>
                <Textarea id="cancel-other" rows={2} value={cancelOther} onChange={(e) => setCancelOther(e.target.value)} placeholder="Motivo…" />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelFor(null)}>Cancelar</Button>
            <Button onClick={confirmCancel} className="bg-red-600 hover:bg-red-700 text-white">Cancelar proyecto</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Eliminar */}
      <AlertDialog open={!!deleteFor} onOpenChange={(o) => !o && setDeleteFor(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar {deleteFor?.folio}?</AlertDialogTitle>
            <AlertDialogDescription>
              El proyecto desaparece para siempre. Solo se puede eliminar si nunca se vendió.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyId === deleteFor?.id}>Conservar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void confirmDelete(); }} className="bg-red-600 hover:bg-red-700 text-white">
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ProjectCard({
  project: p,
  busy,
  onEdit,
  onSend,
  onSell,
  onWithdraw,
  onCancel,
  onDelete,
  onInstall,
  onReopen,
}: {
  project: DistributorProjectDTO;
  busy: boolean;
  onEdit?: () => void;
  onSend?: () => void;
  onSell?: () => void;
  onWithdraw?: () => void;
  onCancel?: () => void;
  onDelete?: () => void;
  onInstall?: () => void;
  onReopen?: () => void;
}) {
  const unidades = p.items.reduce((a, it) => a + it.qty, 0);
  return (
    <Card className="flex flex-col">
      <CardContent className="p-4 flex-1 flex flex-col gap-2 min-w-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-bold text-amber-700 text-sm truncate">{p.folio}</p>
            <p className="text-sm font-medium text-stone-800 truncate" title={p.title ?? p.clientName}>
              {p.title || p.clientName}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <Badge className={STAGE_BADGE[p.stage]}>{DISTRIBUTOR_STAGE_LABELS[p.stage]}</Badge>
            {p.factory && (
              <Badge className={p.factory === 'RECHAZADA' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-violet-50 text-violet-800 border border-violet-200'}>
                {FACTORY_STAGE_LABELS[p.factory]}
              </Badge>
            )}
          </div>
        </div>

        <p className="text-xs text-stone-500">
          {p.clientName} · {unidades} mueble{unidades === 1 ? '' : 's'} · {p.finishName}
          {p.countertop ? ` · cubierta ${p.countertop.name}${p.countertopMl > 0 ? ` (${num(p.countertopMl)} m)` : ''}` : ''}
        </p>

        <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 space-y-0.5 text-sm">
          <div className="flex justify-between">
            <span className="text-stone-500">Precio a tu cliente</span>
            <span className="font-bold text-stone-900 tabular-nums">{money(p.customerTotal)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-stone-500">Tu pago a la fábrica</span>
            <span className="tabular-nums text-stone-600">{money(p.distributorTotal)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-stone-500">Lista {p.customerMarkup !== 0 ? `(ajuste ${p.customerMarkup > 0 ? '+' : ''}${Math.round(p.customerMarkup * 100)}%)` : ''}</span>
            <span className="tabular-nums text-stone-400">{money(p.listTotal)}</span>
          </div>
        </div>

        {p.factory === 'RECHAZADA' && p.rejectReason && (
          <p className="rounded-md bg-red-50 border border-red-200 px-2.5 py-1.5 text-xs text-red-700">
            La fábrica rechazó el pedido: {p.rejectReason}
          </p>
        )}
        {p.stage === 'CANCELADA' && p.cancelReason && (
          <p className="text-xs text-stone-500">Cancelado: {p.cancelReason}</p>
        )}
        {p.factory === 'TERMINADO' && (
          <p className="rounded-md bg-sky-50 border border-sky-200 px-2.5 py-1.5 text-xs text-sky-800">
            La fábrica terminó tu pedido: listo para recoger.
          </p>
        )}
        {p.orderCode && (
          <p className="text-xs font-semibold text-emerald-700">Pedido de fábrica: {p.orderCode}</p>
        )}
        {p.estimatedDeliveryAt && ['PRODUCCION', 'TERMINADO'].includes(p.factory ?? '') && (
          <p className="text-xs text-stone-500">Entrega estimada de la fábrica: {formatDate(p.estimatedDeliveryAt)}</p>
        )}

        <div className="mt-auto pt-2 flex flex-wrap gap-1.5">
          {busy && <Loader2 className="w-4 h-4 animate-spin text-amber-600 self-center" aria-label="Actualizando" />}
          {onEdit && (
            <Button size="sm" variant="outline" onClick={onEdit} className="h-8 text-xs">
              <Pencil className="w-3 h-3" /> Editar
            </Button>
          )}
          {onSend && p.stage === 'BORRADOR' && (
            <Button size="sm" variant="outline" onClick={onSend} className="h-8 text-xs border-amber-200 text-amber-700 hover:bg-amber-50">
              <Send className="w-3 h-3" /> Enviar a mi cliente
            </Button>
          )}
          {onSell && (['BORRADOR', 'ENVIADA'].includes(p.stage) || p.factory === 'RECHAZADA') && (
            <Button size="sm" onClick={onSell} className="h-8 text-xs bg-brand-600 hover:bg-brand-700 text-white">
              <CheckCircle2 className="w-3 h-3" /> {p.factory === 'RECHAZADA' ? 'Reenviar venta' : 'Registrar venta'}
            </Button>
          )}
          {onWithdraw && p.factory === 'POR_APROBAR' && (
            <Button size="sm" variant="outline" onClick={onWithdraw} className="h-8 text-xs">
              <Undo2 className="w-3 h-3" /> Retirar venta
            </Button>
          )}
          {onInstall && ['TERMINADO', 'ENTREGADA'].includes(p.factory ?? '') && !p.installedAt && (
            <Button size="sm" onClick={onInstall} className="h-8 text-xs bg-teal-600 hover:bg-teal-700 text-white">
              <Wrench className="w-3 h-3" /> Ya la instalé
            </Button>
          )}
          {(['BORRADOR', 'ENVIADA', 'VENDIDA', 'INSTALADA'].includes(p.stage) || p.factory === 'RECHAZADA') && (
            <a
              href={`/api/portal/distributor/projects/${p.id}/pdf`}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-stone-200 bg-white px-2 text-xs font-medium text-stone-700 hover:bg-stone-50 outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              title="Cotización completa para tu cliente"
            >
              <FileText className="w-3 h-3" /> PDF
            </a>
          )}
          {(['BORRADOR', 'ENVIADA', 'VENDIDA', 'INSTALADA'].includes(p.stage) || p.factory === 'RECHAZADA') && (
            <a
              href={`/api/portal/distributor/projects/${p.id}/pdf?mode=summary`}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-stone-200 bg-white px-2 text-xs font-medium text-stone-700 hover:bg-stone-50 outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              title="Cotización resumida para tu cliente"
            >
              <FileStack className="w-3 h-3" /> Resumida
            </a>
          )}
          {onReopen && (
            <Button size="sm" variant="outline" onClick={onReopen} className="h-8 text-xs">
              <Undo2 className="w-3 h-3" /> Reactivar
            </Button>
          )}
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel} className="h-8 text-xs text-red-500 hover:text-red-600 hover:bg-red-50">
              <XCircle className="w-3 h-3" /> Cancelar
            </Button>
          )}
          {onDelete && (
            <Button size="sm" variant="ghost" onClick={onDelete} className="h-8 text-xs text-red-500 hover:text-red-600 hover:bg-red-50">
              <Trash2 className="w-3 h-3" /> Eliminar
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export type { EndCustomerDTO };
