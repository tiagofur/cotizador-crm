'use client';

/* ============================================================
 * DistributorsTab — Página de distribuidores de la fábrica
 * Lista con su embudo de conversión y detalle con sus proyectos
 * (incluso los que aún no se venden), acceso al portal y las
 * ventas por aprobar.
 * ============================================================ */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TabProps } from '@/app/page';
import type { DistributorFunnel, DistributorProjectInternalDTO } from '@/lib/distributors';
import { DISTRIBUTOR_STAGE_LABELS, FACTORY_STAGE_LABELS, STALE_QUOTE_DAYS } from '@/lib/distributors';
import type { ClientDTO, ClientKind, InteractionDTO } from '@/lib/types';
import { CLIENT_KINDS, CLIENT_KIND_LABELS, INTERACTION_TYPE_LABELS } from '@/lib/types';
import { money, formatDate } from '@/lib/format';
import { waPhone } from '@/lib/crm';
import { useAppStore } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import { toast } from 'sonner';
import LogInteractionDialog from '@/components/crm/log-interaction-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
import { Textarea } from '@/components/ui/textarea';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  History,
  KeyRound,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  Percent,
  Phone,
  Plus,
  Search,
  Send,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  XCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface Summary {
  client: ClientDTO;
  portalUser: { id: string; name: string; email: string | null; phone: string | null; active: boolean } | null;
  funnel: DistributorFunnel;
  porAprobar: number;
  lastProjectAt: string | null;
}

interface Detail {
  client: ClientDTO;
  portalUser: Summary['portalUser'];
  projects: DistributorProjectInternalDTO[];
  funnel: DistributorFunnel;
  porAprobar: number;
}

const STAGE_BADGE: Record<string, string> = {
  BORRADOR: 'bg-stone-100 text-stone-700 border-stone-200',
  ENVIADA: 'bg-amber-50 text-amber-800 border-amber-200',
  VENDIDA: 'bg-violet-50 text-violet-800 border-violet-200',
  INSTALADA: 'bg-teal-50 text-teal-800 border-teal-200',
  CANCELADA: 'bg-red-50 text-red-600 border-red-200',
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Mensaje de WhatsApp para avisar al distribuidor el estatus de su pedido */
function orderWaMessage(p: DistributorProjectInternalDTO): string {
  const folio = p.orderCode ?? p.folio;
  const entrega = p.estimatedDeliveryAt
    ? new Date(p.estimatedDeliveryAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' })
    : '';
  switch (p.factory) {
    case 'POR_APROBAR':
      return `Hola! Recibimos tu pedido ${folio}${p.title ? ` (${p.title})` : ''}. Lo estamos revisando y te avisamos en cuanto lo aprobemos.`;
    case 'PRODUCCION':
      return `Hola! Tu pedido ${folio} está aprobado y en producción.${entrega ? ` Entrega estimada: ${entrega}.` : ''}`;
    case 'TERMINADO':
      return `Hola! ¡Tu pedido ${folio} está terminado y listo para recoger en la fábrica!`;
    case 'ENTREGADA':
      return `Hola! Tu pedido ${folio} ya fue entregado por la fábrica. Queda de tu lado la entrega e instalación con tu cliente.`;
    case 'RECHAZADA':
      return `Hola! Sobre tu pedido ${folio}: ${p.rejectReason ?? 'necesita ajustes'}. Lo puedes corregir desde tu portal y reenviarlo cuando gustes.`;
    default:
      return `Hola! Sobre tu pedido ${folio}.`;
  }
}

export default function DistributorsTab(_props: TabProps) {
  /* Los accesos al portal (crear, reactivar, quitar) y el borrado son de ADMIN; TIENDA solo consulta */
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';
  const fetchClients = useAppStore((s) => s.fetchClients);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const [summaries, setSummaries] = useState<Summary[] | null>(null);
  const [search, setSearch] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  /* Alta de distribuidor desde esta pestaña, sin pasar por el CRM */
  const [createOpen, setCreateOpen] = useState(false);
  /** Distribuidor recién creado: al cerrar el alta se ofrece dar acceso al portal */
  const [pendingAccess, setPendingAccess] = useState<{ id: string; name: string; phone: string | null } | null>(null);

  const loadSummaries = useCallback(async () => {
    try {
      const res = await fetch('/api/distributors', { cache: 'no-store' });
      if (res.ok) setSummaries(await res.json());
      else toast.error('No se pudo cargar la lista de distribuidores');
    } catch {
      toast.error('No se pudo conectar con el servidor');
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/distributors/${id}`, { cache: 'no-store' });
      if (!res.ok) {
        toast.error('No se pudo cargar el distribuidor');
        setDetailId(null);
        return;
      }
      setDetail(await res.json());
    } catch {
      toast.error('No se pudo conectar con el servidor');
      setDetailId(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummaries();
  }, [loadSummaries]);

  useEffect(() => {
    setDetail(null);
    if (detailId) void loadDetail(detailId);
  }, [detailId, loadDetail]);

  /* Un cambio en esta ficha también mueve datos del CRM y los contadores de la barra superior */
  const refreshAll = useCallback(() => {
    void loadSummaries();
    void fetchClients();
    void fetchQuotations();
  }, [loadSummaries, fetchClients, fetchQuotations]);

  const filtered = useMemo(() => {
    const q = norm(search.trim());
    if (!summaries) return [];
    if (!q) return summaries;
    return summaries.filter((d) => norm([d.client.name, d.client.company, d.client.phone, d.client.email].filter(Boolean).join(' ')).includes(q));
  }, [summaries, search]);

  const porAprobarTotal = summaries?.reduce((a, d) => a + d.porAprobar, 0) ?? 0;

  /** La ficha dejó de ser de distribuidor (cambio de tipo o baja): se cierra y se refresca todo */
  const handleRemoved = (message: string) => {
    setDetail(null);
    setDetailId(null);
    refreshAll();
    toast.success(message);
  };

  if (detailId && detail) {
    return (
      <DistributorDetail
        detail={detail}
        isAdmin={isAdmin}
        onBack={() => setDetailId(null)}
        onChanged={() => {
          void loadDetail(detailId);
          refreshAll();
        }}
        onRemoved={handleRemoved}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold">Distribuidores</h2>
          <p className="text-sm text-stone-500">
            Sus proyectos, su acceso al portal y cómo convierten.
            {porAprobarTotal > 0 && (
              <strong className="ml-1 text-violet-700">{porAprobarTotal} venta(s) por aprobar.</strong>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-72">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400 pointer-events-none" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar distribuidor…" className="pl-8 h-9 bg-white border-stone-200" aria-label="Buscar distribuidores" />
          </div>
          <Button onClick={() => setCreateOpen(true)} className="bg-brand-600 hover:bg-brand-700 text-white h-9 shrink-0">
            <Plus className="w-4 h-4" aria-hidden />
            Nuevo distribuidor
          </Button>
        </div>
      </div>

      {!summaries ? (
        <div className="flex items-center justify-center py-20 text-stone-500">
          <Loader2 className="w-6 h-6 animate-spin text-amber-600" aria-label="Cargando" />
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center text-stone-500">
            <Users className="w-8 h-8 text-stone-300" aria-hidden />
            <p className="text-sm">
              {summaries.length === 0
                ? 'Aún no hay distribuidores. Da de alta uno con «Nuevo distribuidor», o en Clientes (CRM) cambia el tipo de un prospecto a Distribuidor.'
                : 'Sin resultados para tu búsqueda.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((d) => {
            const contact = d.client.phone ?? d.client.email ?? 'Sin teléfono ni correo';
            return (
              <button
                key={d.client.id}
                type="button"
                onClick={() => setDetailId(d.client.id)}
                className="text-left rounded-xl border border-stone-200 bg-white p-4 shadow-sm hover:border-amber-300 hover:shadow transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500 min-w-0"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-stone-900 truncate">{d.client.company || d.client.name}</p>
                    <p className="text-xs text-stone-500 truncate">{d.client.company ? d.client.name : contact}</p>
                  </div>
                  {d.porAprobar > 0 ? (
                    <Badge className="bg-violet-500 text-white shrink-0">{d.porAprobar} por aprobar</Badge>
                  ) : d.portalUser?.active ? (
                    <Badge variant="secondary" className="bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">Portal activo</Badge>
                  ) : d.portalUser ? (
                    <Badge variant="secondary" className="bg-stone-100 text-stone-500 border border-stone-200 shrink-0">Portal desactivado</Badge>
                  ) : (
                    <Badge variant="secondary" className="bg-stone-100 text-stone-500 border border-stone-200 shrink-0">Sin portal</Badge>
                  )}
                </div>
                {d.client.discountPercent != null && (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <Percent className="w-3 h-3" aria-hidden />
                    Descuento propio: −{d.client.discountPercent}%{d.portalUser ? ' (su precio de compra)' : ''}
                  </p>
                )}
                <FunnelBar funnel={d.funnel} />
                <div className="mt-2 flex items-center justify-between text-xs text-stone-500">
                  <span>Venta acumulada: <strong className="text-stone-700 tabular-nums">{money(d.funnel.ventaAcumulada)}</strong></span>
                  {d.lastProjectAt && <span>Último movimiento {formatDate(d.lastProjectAt)}</span>}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <NewDistributorDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(id, name, phone) => {
          setCreateOpen(false);
          void fetchClients();
          // Nada más crear, ofrece darle acceso al portal en el mismo flujo (solo ADMIN lo puede dar)
          if (isAdmin) {
            setPendingAccess({ id, name, phone });
          } else {
            toast.info('Distribuidor creado. Un administrador puede darle acceso al portal desde su ficha.');
          }
          void loadSummaries();
        }}
      />
      {pendingAccess && (
        <PortalAccessDialog
          open
          clientId={pendingAccess.id}
          clientName={pendingAccess.name}
          phone={pendingAccess.phone}
          onClose={() => setPendingAccess(null)}
          onChanged={() => void loadSummaries()}
        />
      )}
    </div>
  );
}

function FunnelBar({ funnel }: { funnel: DistributorFunnel }) {
  const items: { label: string; value: number; cls: string; dot: string }[] = [
    { label: 'Borrador', value: funnel.borradores, cls: 'bg-stone-300', dot: 'bg-stone-400' },
    { label: 'Enviada', value: funnel.enviadas, cls: 'bg-amber-400', dot: 'bg-amber-400' },
    { label: 'Vendida', value: funnel.vendidas, cls: 'bg-violet-500', dot: 'bg-violet-500' },
    { label: 'Instalada', value: funnel.instaladas, cls: 'bg-teal-500', dot: 'bg-teal-500' },
    { label: 'Rechazada', value: funnel.rechazadas, cls: 'bg-rose-400', dot: 'bg-rose-400' },
    { label: 'Cancelada', value: funnel.canceladas, cls: 'bg-red-300', dot: 'bg-red-300' },
  ];
  const total = items.reduce((a, i) => a + i.value, 0);
  return (
    <div className="mt-3" title={`${items.map((i) => `${i.label}: ${i.value}`).join(' · ')}`}>
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-stone-100" role="img" aria-label={`Embudo: ${items.map((i) => `${i.label} ${i.value}`).join(', ')}`}>
        {total > 0 && items.map((i) => (i.value > 0 ? <div key={i.label} className={cn('h-full', i.cls)} style={{ width: `${(i.value / total) * 100}%` }} /> : null))}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-stone-500">
        <span>
          Cierre: <strong className={cn(funnel.cierre == null ? 'text-stone-400' : funnel.cierre >= 0.5 ? 'text-emerald-700' : 'text-amber-700')}>{funnel.cierre == null ? '—' : `${Math.round(funnel.cierre * 100)}%`}</strong>
        </span>
        {items.filter((i) => i.value > 0 || i.label === 'Enviada').map((i) => (
          <span key={i.label} className="inline-flex items-center gap-1">
            <span className={cn('h-2 w-2 rounded-full shrink-0', i.dot)} aria-hidden />
            {i.label}: <strong className="text-stone-700 tabular-nums">{i.value}</strong>
          </span>
        ))}
        {funnel.sinRespuesta > 0 && <span className="text-orange-600 font-medium">{funnel.sinRespuesta} sin respuesta (+{STALE_QUOTE_DAYS}d)</span>}
        {funnel.ticketPromedio != null && <span>Ticket: {money(funnel.ticketPromedio)}</span>}
      </div>
    </div>
  );
}

/* ---------------- Detalle ---------------- */

function DistributorDetail({
  detail,
  isAdmin,
  onBack,
  onChanged,
  onRemoved,
}: {
  detail: Detail;
  isAdmin: boolean;
  onBack: () => void;
  onChanged: () => void;
  /** La ficha dejó de ser de distribuidor (cambio de tipo o baja) */
  onRemoved: (message: string) => void;
}) {
  const { client, portalUser, projects, funnel } = detail;
  const [rejectFor, setRejectFor] = useState<DistributorProjectInternalDTO | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmRemoveAccess, setConfirmRemoveAccess] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);

  async function approve(p: DistributorProjectInternalDTO) {
    setBusyId(p.id);
    try {
      const res = await fetch(`/api/quotations/${p.id}/order`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo aprobar el pedido');
        return;
      }
      toast.success(`Pedido ${data.orderCode} aprobado y en producción`);
      onChanged();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setBusyId(null);
    }
  }

  async function reject() {
    if (!rejectFor) return;
    setBusyId(rejectFor.id);
    try {
      const res = await fetch(`/api/quotations/${rejectFor.id}/reject`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo rechazar');
        return;
      }
      toast.success(`${rejectFor.folio} devuelto al distribuidor`);
      setRejectFor(null);
      setRejectReason('');
      onChanged();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setBusyId(null);
    }
  }

  /* Acceso al portal: desactivar conserva el usuario, quitar lo borra */
  async function setPortalActive(active: boolean) {
    if (!portalUser) return;
    setAccessBusy(true);
    try {
      const res = await fetch(`/api/users/${portalUser.id}`, {
        method: 'PATCH',
        headers: JSON_HEADERS,
        body: JSON.stringify({ active }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo actualizar el acceso');
        return;
      }
      toast.success(active ? 'Acceso al portal reactivado' : 'Acceso al portal desactivado: ya no puede entrar');
      onChanged();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setAccessBusy(false);
    }
  }

  async function removeAccess() {
    if (!portalUser) return;
    setAccessBusy(true);
    try {
      const res = await fetch(`/api/users/${portalUser.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo quitar el acceso');
        return;
      }
      setConfirmRemoveAccess(false);
      toast.success(`Acceso al portal eliminado. ${client.name} sigue siendo distribuidor y conserva sus proyectos.`);
      onChanged();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setAccessBusy(false);
    }
  }

  async function removeDistributor() {
    setDeleting(true);
    try {
      const res = await fetch(`/api/clients/${client.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // El servidor explica qué lo impide (cotizaciones, acceso al portal, clientes finales)
        toast.error(data.error ?? 'No se pudo eliminar al distribuidor');
        return;
      }
      onRemoved(`Distribuidor ${client.name} eliminado`);
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setDeleting(false);
    }
  }

  /* Número en formato internacional para wa.me (sin duplicar la lada 52) */
  const wa = waPhone(client.phone);

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack} className="text-stone-500 -ml-2">
        <ArrowLeft className="w-4 h-4" aria-hidden />
        Todos los distribuidores
      </Button>

      {/* Ficha */}
      <Card>
        <CardContent className="p-4 grid gap-4 lg:grid-cols-3">
          <div className="min-w-0 space-y-2 lg:col-span-1">
            <div>
              <h2 className="text-lg font-bold leading-tight">{client.company || client.name}</h2>
              <p className="text-sm text-stone-500">{client.company ? client.name : 'Distribuidor'}</p>
            </div>
            <div className="space-y-1.5 text-sm">
              {client.phone &&
                (wa ? (
                  <a
                    href={`https://wa.me/${wa}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 text-stone-600 hover:text-emerald-700 outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded w-fit"
                  >
                    <MessageCircle className="w-4 h-4 text-emerald-600" aria-hidden /> {client.phone}
                  </a>
                ) : (
                  <p
                    className="flex items-center gap-2 text-stone-600"
                    title="El teléfono no parece completo: no se puede abrir WhatsApp con él"
                  >
                    <Phone className="w-4 h-4 text-stone-400" aria-hidden /> {client.phone}
                  </p>
                ))}
              {client.email && (
                <p className="flex items-center gap-2 text-stone-600">
                  <Mail className="w-4 h-4 text-stone-400" aria-hidden /> {client.email}
                </p>
              )}
              {client.city && (
                <p className="flex items-center gap-2 text-stone-600">
                  <MapPin className="w-4 h-4 text-stone-400" aria-hidden /> {client.city}
                </p>
              )}
              <p className="flex items-center gap-2 text-stone-600">
                <Percent className="w-4 h-4 text-emerald-600" aria-hidden />
                Descuento: <strong>{client.discountPercent != null ? `${client.discountPercent}%` : 'el base de Configuración'}</strong>
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="outline" size="sm" onClick={() => setEditOpen(true)} className="h-8 text-xs">
                  <Pencil className="w-3.5 h-3.5" aria-hidden />
                  Editar datos y descuento
                </Button>
                {isAdmin && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmDelete(true)}
                    className="h-8 text-xs border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden />
                    Eliminar distribuidor
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* Embudo del distribuidor */}
          <div className="min-w-0 lg:col-span-2">
            <FunnelBar funnel={funnel} />
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <Metric label="Venta acumulada" value={money(funnel.ventaAcumulada)} strong />
              <Metric label="Ticket promedio" value={funnel.ticketPromedio != null ? money(funnel.ticketPromedio) : '—'} />
              <Metric label="Proyectos" value={String(projects.length)} />
              <Metric label="Sin respuesta" value={String(funnel.sinRespuesta)} tone={funnel.sinRespuesta > 0 ? 'warn' : undefined} />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Acceso al portal */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between text-base">
            <span className="flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-amber-600" aria-hidden />
              Acceso al portal
            </span>
            {portalUser ? (
              portalUser.active ? (
                <Badge className="bg-emerald-500 text-white">Activo</Badge>
              ) : (
                <Badge variant="secondary" className="bg-stone-100 text-stone-500 border border-stone-200">Desactivado</Badge>
              )
            ) : (
              <Badge variant="secondary" className="bg-stone-100 text-stone-500 border border-stone-200">Sin cuenta</Badge>
            )}
          </CardTitle>
          <CardDescription>
            {portalUser
              ? `Entra con ${portalUser.email ?? ''}${portalUser.email && portalUser.phone ? ' o ' : ''}${portalUser.phone ?? ''}.`
              : 'Crea su cuenta para que cotice desde su propio portal.'}
          </CardDescription>
        </CardHeader>
        {isAdmin ? (
          <CardContent className="flex flex-wrap gap-2">
            {portalUser ? (
              <>
                <Button variant="outline" onClick={() => setAccessOpen(true)} className="h-9">
                  <KeyRound className="w-4 h-4" aria-hidden />
                  Restablecer contraseña
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void setPortalActive(!portalUser.active)}
                  disabled={accessBusy}
                  className="h-9"
                >
                  {portalUser.active ? <UserX className="w-4 h-4" aria-hidden /> : <UserCheck className="w-4 h-4" aria-hidden />}
                  {portalUser.active ? 'Desactivar acceso' : 'Reactivar acceso'}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setConfirmRemoveAccess(true)}
                  disabled={accessBusy}
                  className="h-9 border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                >
                  <Trash2 className="w-4 h-4" aria-hidden />
                  Quitar acceso
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => setAccessOpen(true)} className="h-9">
                <UserPlus className="w-4 h-4" aria-hidden />
                Dar acceso al portal
              </Button>
            )}
          </CardContent>
        ) : (
          <CardContent>
            <p className="text-sm text-stone-500">Solo un administrador crea, restablece o retira el acceso.</p>
          </CardContent>
        )}
      </Card>

      {/* Proyectos */}
      <Card className="min-w-0">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Sus proyectos ({projects.length})</CardTitle>
          <CardDescription>
            Los borradores y cotizaciones enviadas son privados del distribuidor: míralos para ayudarlo a cerrar. Solo vendes tú cuando registra la venta.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 min-w-0">
          {projects.length === 0 ? (
            <p className="text-sm text-stone-500 py-6 text-center">Todavía no tiene proyectos en su portal.</p>
          ) : (
            projects.map((p) => {
              const editable = p.status === 'POR_APROBAR';
              const unidades = p.items.reduce((a, it) => a + it.qty, 0);
              return (
                <div key={p.id} className={cn('rounded-lg border p-3 space-y-2 min-w-0', editable ? 'border-violet-300 bg-violet-50/40' : 'border-stone-200 bg-white')}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-amber-700">{p.folio}{p.orderCode ? <span className="ml-2 font-semibold text-emerald-700">{p.orderCode}</span> : null}</p>
                      <p className="text-sm text-stone-800 truncate">
                        {p.title || 'Sin título'} · <span className="text-stone-500">{p.endCustomer?.name ?? p.clientName}</span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 shrink-0">
                      <Badge className={STAGE_BADGE[p.stage]}>{DISTRIBUTOR_STAGE_LABELS[p.stage]}</Badge>
                      {p.factory && (
                        <Badge className={p.factory === 'RECHAZADA' ? 'bg-red-50 text-red-700 border border-red-200' : p.factory === 'POR_APROBAR' ? 'bg-violet-500 text-white' : 'bg-stone-100 text-stone-600 border border-stone-200'}>
                          {FACTORY_STAGE_LABELS[p.factory]}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-stone-500">
                    <span>{unidades} mueble{unidades === 1 ? '' : 's'} · {p.finishName}{p.countertopMaterial ? ' · con cubierta' : ''}</span>
                    {(p.customerMarkup ?? 0) !== 0 && <span>Ajuste a su cliente: {(p.customerMarkup ?? 0) > 0 ? '+' : ''}{Math.round((p.customerMarkup ?? 0) * 100)}%</span>}
                    <span>Fábrica: <strong className="text-stone-700 tabular-nums">{money(p.distributorTotal)}</strong></span>
                    <span>Su cliente: <strong className="text-stone-700 tabular-nums">{money(p.customerTotal ?? 0)}</strong></span>
                    <span>Costo interno: <strong className="text-stone-600 tabular-nums">{money(p.furnitureCost + (p.countertopCost ?? 0))}</strong></span>
                    <span>Actualizado {formatDate(p.updatedAt)}</span>
                  </div>
                  {p.rejectReason && <p className="text-xs text-red-600">Rechazado: {p.rejectReason}</p>}
                  {editable && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {busyId === p.id && <Loader2 className="w-4 h-4 animate-spin text-violet-600" aria-label="Procesando" />}
                      <Button size="sm" onClick={() => approve(p)} className="h-7 text-xs bg-brand-600 hover:bg-brand-700 text-white">
                        <CheckCircle2 className="w-3 h-3" /> Aprobar y mandar a producción
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setRejectFor(p)} className="h-7 text-xs border-red-200 text-red-600 hover:bg-red-50">
                        <XCircle className="w-3 h-3" /> Rechazar
                      </Button>
                    </div>
                  )}
                  {/* Venta ya registrada: avisa al distribuidor el estatus de su pedido */}
                  {p.submittedAt && !p.installedAt && wa && (
                    <div className="pt-0.5">
                      <a
                        href={`https://wa.me/${wa}?text=${encodeURIComponent(orderWaMessage(p))}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        title="Avisar al distribuidor por WhatsApp"
                      >
                        <MessageCircle className="w-3 h-3" aria-hidden />
                        Avisar por WhatsApp
                      </a>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <DistributorHistory key={client.id} client={client} onChanged={onChanged} />

      {/* Rechazo con motivo */}
      <AlertDialog open={!!rejectFor} onOpenChange={(o) => !o && setRejectFor(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rechazar {rejectFor?.folio}</AlertDialogTitle>
            <AlertDialogDescription>
              El proyecto vuelve al portal del distribuidor con tu motivo para que lo corrija y lo reenvíe.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Motivo del rechazo (obligatorio)…" aria-label="Motivo del rechazo" />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyId === rejectFor?.id}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (rejectReason.trim().length === 0) {
                  toast.error('Escribe el motivo del rechazo');
                  return;
                }
                void reject();
              }}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              Rechazar pedido
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* La llave cambia al abrir: el formulario arranca siempre con los datos vigentes de la ficha */}
      {portalUser ? (
        <PortalAccessDialog
          key={accessOpen ? `acceso-${client.updatedAt}` : 'acceso-cerrado'}
          open={accessOpen}
          existing={{ userId: portalUser.id, label: portalUser.email ?? portalUser.phone ?? portalUser.name }}
          clientName={client.company || client.name}
          phone={portalUser.phone ?? client.phone}
          onClose={() => setAccessOpen(false)}
          onChanged={onChanged}
        />
        ) : (
          <PortalAccessDialog
            key={accessOpen ? `acceso-${client.updatedAt}` : 'acceso-cerrado'}
            open={accessOpen}
            clientId={client.id}
          clientName={client.company || client.name}
          phone={client.phone}
          email={client.email}
          onClose={() => setAccessOpen(false)}
          onChanged={onChanged}
        />
      )}

      <EditDistributorDialog
        key={editOpen ? `editar-${client.updatedAt}` : 'editar-cerrado'}
        open={editOpen}
        client={client}
        hasPortal={!!portalUser}
        onClose={() => setEditOpen(false)}
        onSaved={onChanged}
        onLeft={onRemoved}
      />

      {/* Baja del distribuidor */}
      <AlertDialog open={confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar a {client.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borra su ficha y su historial de comunicación; no se puede deshacer. Si tiene proyectos en su portal,
              acceso al portal o clientes finales, el sistema no lo permite y te dice qué falta por quitar.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void removeDistributor();
              }}
              disabled={deleting}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deleting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Trash2 className="w-4 h-4" aria-hidden />}
              Sí, eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Quitar el acceso al portal */}
      <AlertDialog open={confirmRemoveAccess} onOpenChange={(o) => !o && setConfirmRemoveAccess(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Quitar el acceso al portal?</AlertDialogTitle>
            <AlertDialogDescription>
              {client.name} deja de tener usuario para entrar. Sus proyectos y sus clientes finales se conservan en esta
              ficha. Si vuelve a entrar, se le crea un acceso nuevo con otra contraseña temporal.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={accessBusy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void removeAccess();
              }}
              disabled={accessBusy}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              Sí, quitar acceso
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/* ---------------- Historial de comunicación ---------------- */

/** Llamadas, WhatsApp y notas del distribuidor. Es el mismo historial del CRM: se usa la
 *  ruta de interacciones de la ficha, así no se duplica nada si después cambia de tipo. */
function DistributorHistory({ client, onChanged }: { client: ClientDTO; onChanged: () => void }) {
  const [history, setHistory] = useState<InteractionDTO[]>([]);
  /** null = cargando · ok = cargado · !ok = falló (se ofrece reintentar) */
  const [load, setLoad] = useState<{ ok: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/clients/${client.id}/interactions`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error('Error al cargar el historial');
        return (await res.json()) as InteractionDTO[];
      })
      .then((data) => {
        if (!alive) return;
        setHistory(data);
        setLoad({ ok: true });
      })
      .catch(() => {
        if (alive) setLoad({ ok: false });
      });
    return () => {
      alive = false;
    };
  }, [client.id, attempt]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-1.5">
            <History className="w-4 h-4 text-amber-600" aria-hidden />
            Historial de comunicación
          </span>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)} className="h-8 shrink-0">
            <Plus className="w-3.5 h-3.5" aria-hidden />
            Registrar contacto
          </Button>
        </CardTitle>
        <CardDescription>
          Llamadas, WhatsApp, correos y notas. Si el distribuidor pasa al CRM, este historial va con él.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {load === null ? (
          <div className="flex items-center justify-center py-8 text-stone-500">
            <Loader2 className="w-5 h-5 animate-spin text-amber-600" aria-label="Cargando" />
          </div>
        ) : !load.ok ? (
          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
            <p className="text-sm text-stone-500">No se pudo cargar el historial.</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setLoad(null);
                setAttempt((a) => a + 1);
              }}
            >
              Reintentar
            </Button>
          </div>
        ) : history.length === 0 ? (
          <p className="py-6 text-center text-sm text-stone-500">Aún no hay contactos registrados.</p>
        ) : (
          <ul className="max-h-80 space-y-2 overflow-y-auto">
            {history.map((it) => (
              <li key={it.id} className="rounded-lg border border-stone-200 bg-white p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="min-w-0 text-sm font-medium leading-tight">
                    <span className="mr-2 rounded bg-stone-100 px-1.5 py-0.5 text-[11px] font-semibold text-stone-600">
                      {INTERACTION_TYPE_LABELS[it.type]}
                    </span>
                    {it.subject || <span className="font-normal text-stone-500">Sin asunto</span>}
                  </p>
                  <span className="shrink-0 text-[11px] text-stone-400">{formatDate(it.occurredAt)}</span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-stone-600">{it.content}</p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <LogInteractionDialog
        open={open}
        onOpenChange={setOpen}
        client={client}
        onLogged={(it) => {
          setHistory((h) => [it, ...h.filter((x) => x.id !== it.id)]);
          onChanged();
        }}
      />
    </Card>
  );
}

function Metric({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: 'warn' }) {
  return (
    <div className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-2">
      <p className="text-[10px] uppercase tracking-wide text-stone-500">{label}</p>
      <p className={cn('text-sm font-semibold tabular-nums', strong && 'text-brand-700', tone === 'warn' && 'text-orange-600')}>{value}</p>
    </div>
  );
}

/* ---------------- Acceso al portal ---------------- */

function PortalAccessDialog({
  open,
  existing,
  clientId,
  clientName,
  phone,
  email,
  onClose,
  onChanged,
}: {
  open: boolean;
  /** Usuario ya creado: se restablece su contraseña. `label` es su correo o teléfono de acceso */
  existing?: { userId: string; label: string };
  clientId?: string;
  clientName: string;
  phone?: string | null;
  email?: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [contact, setContact] = useState(phone ?? email ?? '');
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const companyName = useAppStore((s) => s.catalog?.settings.companyName) || 'la fábrica';
  /* Destino del aviso por WhatsApp: el teléfono del acceso, o el que se esté capturando */
  const waNumber = waPhone(phone ?? contact);
  const waMessage = tempPassword
    ? encodeURIComponent(`Hola, tu acceso al portal de ${companyName} ya está listo.\nUsuario: ${existing?.label ?? contact}\nContraseña temporal: ${tempPassword}\nEntra en la dirección que te compartimos y cámbiala al primer inicio.`)
    : '';

  async function submit() {
    setBusy(true);
    try {
      const isPhone = !contact.includes('@');
      const res = await fetch(existing ? `/api/users/${existing.userId}` : '/api/users', {
        method: existing ? 'PATCH' : 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(
          existing
            ? { resetPassword: true }
            : { name: clientName, role: 'DISTRIBUIDOR', clientId, [isPhone ? 'phone' : 'email']: contact.trim() }
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo guardar el acceso');
        return;
      }
      if (data.tempPassword) {
        setTempPassword(data.tempPassword as string);
        toast.success(existing ? 'Contraseña restablecida' : 'Acceso creado');
      } else {
        toast.success('Acceso actualizado');
        onClose();
      }
      onChanged();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setTempPassword(null);
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{existing ? 'Restablecer contraseña' : 'Dar acceso al portal'}</DialogTitle>
          <DialogDescription>
            {tempPassword
              ? 'Comparte la contraseña temporal por WhatsApp: el distribuidor tendrá que cambiarla al entrar.'
              : 'El distribuidor entra con su teléfono o correo y una contraseña temporal.'}
          </DialogDescription>
        </DialogHeader>
        {tempPassword ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="text-xs text-amber-700">Contraseña temporal</p>
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-lg font-bold text-amber-900 select-all">{tempPassword}</code>
                <Button
                  size="icon"
                  variant="outline"
                  className="h-7 w-7"
                  onClick={() => {
                    void navigator.clipboard.writeText(tempPassword);
                    toast.success('Contraseña copiada');
                  }}
                  aria-label="Copiar contraseña temporal"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden />
                </Button>
              </div>
            </div>
            {waNumber && (
              <a
                href={`https://wa.me/${waNumber}?text=${waMessage}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-100 outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <MessageCircle className="w-4 h-4" aria-hidden />
                Enviar por WhatsApp
              </a>
            )}
            <Button onClick={close} className="w-full bg-brand-600 hover:bg-brand-700 text-white">Listo</Button>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="access-contact">{existing ? 'Se restablecerá para su contacto actual' : 'Teléfono o correo para iniciar sesión'}</Label>
            {existing ? (
              <Input id="access-contact" value={existing.label} disabled readOnly />
            ) : (
                <Input id="access-contact" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="322 000 0000 · distribuidor@correo.com" autoFocus />
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={close} disabled={busy}>Cancelar</Button>
              <Button onClick={submit} disabled={busy || (!existing && !contact.trim())} className="bg-brand-600 hover:bg-brand-700 text-white">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Send className="w-4 h-4" aria-hidden />}
                {existing ? 'Restablecer' : 'Crear acceso'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Alta y edición de distribuidores ---------------- */

interface DistForm {
  name: string;
  company: string;
  phone: string;
  email: string;
  city: string;
  discountPercent: string;
  /** Tipo de ficha del CRM: el distribuidor es uno más, solo que vive en esta pestaña */
  kind: ClientKind;
}

const EMPTY_DIST: DistForm = { name: '', company: '', phone: '', email: '', city: '', discountPercent: '', kind: 'DISTRIBUIDOR' };

/** Descuento % con coma o punto; '' = usar el base de Configuración (null) */
function parseDiscount(value: string): number | null {
  const v = value.trim();
  if (v === '') return null;
  const n = Number(v.replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

/** Crea un distribuidor directamente desde esta pestaña (nunca pasa por el CRM). */
function NewDistributorDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string, name: string, phone: string | null) => void;
}) {
  const [form, setForm] = useState<DistForm>(EMPTY_DIST);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof DistForm>(key: K, value: DistForm[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  async function submit() {
    if (!form.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const discount = parseDiscount(form.discountPercent);
      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name.trim(),
          kind: 'DISTRIBUIDOR',
          stage: 'CONTACTADO',
          company: form.company.trim() || null,
          phone: form.phone.trim() || null,
          email: form.email.trim() || null,
          city: form.city.trim() || null,
          discountPercent: discount,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo crear el distribuidor');
        return;
      }
      setForm(EMPTY_DIST);
      onCreated(data.id as string, data.name as string, (data.phone as string | null) ?? null);
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Nuevo distribuidor</DialogTitle>
          <DialogDescription>
            Vive aquí, separado del CRM de prospectos. Después puedes darle acceso al portal para que cotice solo.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="dist-name">Nombre o contacto *</Label>
            <Input id="dist-name" value={form.name} onChange={(e) => set('name', e.target.value)} required autoFocus placeholder="Juan Pérez" />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="dist-company">Empresa</Label>
            <Input id="dist-company" value={form.company} onChange={(e) => set('company', e.target.value)} placeholder="Nombre comercial (opcional)" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dist-phone">Teléfono</Label>
            <Input id="dist-phone" type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="322 000 0000" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dist-email">Correo</Label>
            <Input id="dist-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="ventas@distribuidor.mx" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dist-city">Ciudad</Label>
            <Input id="dist-city" value={form.city} onChange={(e) => set('city', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dist-discount">Descuento propio (%)</Label>
            <Input
              id="dist-discount"
              inputMode="decimal"
              value={form.discountPercent}
              onChange={(e) => set('discountPercent', e.target.value)}
              placeholder="Vacío = el base"
              aria-describedby="dist-discount-help"
            />
            <p className="text-[11px] text-stone-500" id="dist-discount-help">
              Precio de compra de este distribuidor; distinto para cada uno.
            </p>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={submit} disabled={busy || !form.name.trim()} className="bg-brand-600 hover:bg-brand-700 text-white">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <UserPlus className="w-4 h-4" aria-hidden />}
            Crear distribuidor
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Edita los datos y el descuento de un distribuidor desde su detalle, y su tipo: si deja de
 *  ser distribuidor pasa a Clientes (CRM) conservando su historial. */
function EditDistributorDialog({
  open,
  client,
  hasPortal,
  onClose,
  onSaved,
  onLeft,
}: {
  open: boolean;
  client: ClientDTO;
  /** Tiene usuario del portal: el servidor no permite cambiar el tipo hasta quitarlo */
  hasPortal: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** Cambió a un tipo que ya no es distribuidor: se cierra la ficha */
  onLeft: (message: string) => void;
}) {
  const [form, setForm] = useState<DistForm>({
    name: client.name,
    company: client.company ?? '',
    phone: client.phone ?? '',
    email: client.email ?? '',
    city: client.city ?? '',
    discountPercent: client.discountPercent != null ? String(client.discountPercent) : '',
    kind: client.kind,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof DistForm>(key: K, value: DistForm[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  async function submit() {
    if (!form.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const leaves = form.kind !== client.kind && form.kind !== 'DISTRIBUIDOR';
      const res = await fetch(`/api/clients/${client.id}`, {
        method: 'PATCH',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          name: form.name.trim(),
          company: form.company.trim() || null,
          phone: form.phone.trim() || null,
          email: form.email.trim() || null,
          city: form.city.trim() || null,
          discountPercent: parseDiscount(form.discountPercent),
          kind: form.kind,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo guardar');
        return;
      }
      if (leaves) {
        onLeft(`${client.name} pasa a ${CLIENT_KIND_LABELS[form.kind]}: lo encontrarás en Clientes (CRM), con su historial`);
      } else {
        toast.success('Distribuidor actualizado');
        onSaved();
      }
      onClose();
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Editar distribuidor</DialogTitle>
          <DialogDescription>
            Su precio de compra cambia en cuanto guardas el descuento. Si ya no es distribuidor, cambia su tipo aquí.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="ed-name">Nombre o razón social *</Label>
            <Input id="ed-name" value={form.name} onChange={(e) => set('name', e.target.value)} required autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ed-phone">Teléfono</Label>
            <Input id="ed-phone" type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ed-email">Correo</Label>
            <Input id="ed-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ed-city">Ciudad</Label>
            <Input id="ed-city" value={form.city} onChange={(e) => set('city', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ed-company">Empresa</Label>
            <Input id="ed-company" value={form.company} onChange={(e) => set('company', e.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="ed-discount">Descuento propio (%)</Label>
            <Input
              id="ed-discount"
              inputMode="decimal"
              value={form.discountPercent}
              onChange={(e) => set('discountPercent', e.target.value)}
              placeholder="Vacío = el base"
            />
            <p className="text-[11px] text-stone-500">
              Actual: {client.discountPercent != null ? `−${client.discountPercent}%` : 'el base de Configuración'} · afecta sus proyectos nuevos y su portal.
            </p>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="ed-kind">Tipo</Label>
            <Select value={form.kind} onValueChange={(v) => set('kind', v as ClientKind)}>
              <SelectTrigger id="ed-kind" className="w-full bg-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLIENT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {CLIENT_KIND_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {form.kind === 'DISTRIBUIDOR' ? (
              <p className="text-[11px] text-stone-500">
                Como distribuidor vive en esta pestaña, separado del CRM de prospectos.
              </p>
            ) : hasPortal ? (
              <p className="text-[11px] font-medium text-red-600">
                Tiene acceso al portal: quítalo antes de cambiarlo de tipo.
              </p>
            ) : (
              <p className="text-[11px] text-stone-500">
                Al guardar deja de aparecer aquí y pasa a Clientes (CRM), conservando su historial.
              </p>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={submit} disabled={busy || !form.name.trim()} className="bg-brand-600 hover:bg-brand-700 text-white">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
