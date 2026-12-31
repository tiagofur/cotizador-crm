'use client';

/* ============================================================
 * QuotesTab — Cotizaciones guardadas y Pedidos
 * Toolbar de búsqueda completa, filtros por tipo/origen/urgencia,
 * ordenamiento, tabla con indicadores operativos (cobro, entrega,
 * posventa), vista Kanban y diálogo modular de detalle.
 * ============================================================ */

import { useEffect, useMemo, useState } from 'react';
import type { TabProps } from '@/app/page';
import { updateUrlState } from '@/lib/url-state';
import { useAppStore, profileOf } from '@/lib/store';
import type { ClientDTO, Finish, QuotationDTO, QuotationStatus } from '@/lib/types';
import { COTIZACION_STATUSES, PEDIDO_STATUSES, STATUS_LABELS } from '@/lib/types';
import {
  conversionProblem,
  isDeliveryOverdue,
  isEditable,
  statusOptions,
} from '@/lib/quotation-status';
import { getQuoteExpiry } from '@/lib/quote-expiry';
import { discountBlockMessage, isDiscountApprovalBlocked } from '@/lib/discount-rules';
import { useSession } from '@/lib/use-session';
import WhatsAppTemplateDialog from '@/components/crm/whatsapp-template-dialog';
import { InstallationsBoard } from '@/components/crm/installations-board';
import { billableTotal } from '@/lib/payments';
import CutPlanDialog from '@/components/quotes/cut-plan-dialog';
import QuotesKanban from '@/components/quotes/quotes-kanban';
import QuoteDetailDialog from '@/components/quotes/quote-detail-dialog';
import { money, formatDate } from '@/lib/format';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Banknote,
  Calculator,
  Columns3,
  Copy,
  FileSpreadsheet,
  FileText,
  Layers,
  LayoutList,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  PackageCheck,
  Pencil,
  RefreshCw,
  Scissors,
  Search,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import { cn } from '@/lib/utils';
import { useFillHeight } from '@/hooks/use-fill-height';

type SortOption = 'recientes' | 'fifo' | 'entrega' | 'monto_desc' | 'monto_asc';

/** Normaliza texto para búsqueda (minúsculas y sin acentos) */
function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function matchesSearch(qt: QuotationDTO, qNorm: string): boolean {
  if (!qNorm) return true;
  const hay = norm(
    [
      qt.folio,
      qt.orderCode,
      qt.title,
      qt.clientName,
      qt.client?.company,
      qt.client?.name,
      qt.clientPhone,
    ]
      .filter(Boolean)
      .join(' ')
  );
  return hay.includes(qNorm);
}

const STATUS_DOT: Record<QuotationStatus, string> = {
  SOLICITUD: 'bg-indigo-500',
  BORRADOR: 'bg-stone-400',
  ENVIADA: 'bg-amber-500',
  ACEPTADA: 'bg-emerald-500',
  PRODUCCION: 'bg-orange-500',
  TERMINADO: 'bg-brand-600',
  ENTREGADA: 'bg-emerald-600',
  RECHAZADA: 'bg-red-500',
  POR_APROBAR: 'bg-violet-500',
  CANCELADA: 'bg-stone-600',
};

const STATUS_BADGE: Record<QuotationStatus, string> = {
  SOLICITUD: 'border border-indigo-200 bg-indigo-50 text-indigo-800',
  BORRADOR: 'border border-stone-200 bg-stone-100 text-stone-700',
  ENVIADA: 'border border-amber-200 bg-amber-50 text-amber-800',
  ACEPTADA: 'border border-emerald-200 bg-emerald-50 text-emerald-800',
  PRODUCCION: 'border border-orange-200 bg-orange-50 text-orange-800',
  TERMINADO: 'border border-brand-200 bg-brand-50 text-brand-700',
  ENTREGADA: 'border border-emerald-200 bg-emerald-50 text-emerald-800',
  RECHAZADA: 'border border-red-200 bg-red-50 text-red-700',
  POR_APROBAR: 'border border-violet-200 bg-violet-50 text-violet-800',
  CANCELADA: 'border border-stone-200 bg-stone-100 text-stone-600',
};

function FinishBadge({ finish }: { finish: Finish }) {
  const catalog = useAppStore((st) => st.catalog);
  const profile = profileOf(catalog, finish);
  const name = profile?.name ?? (finish === 'MADERADO' ? 'Maderado' : 'Blanco');
  const colored = finish !== 'BLANCO';
  return (
    <Badge
      className={
        colored
          ? 'bg-amber-100 text-amber-800 border border-amber-200 hover:bg-amber-100 font-medium'
          : 'bg-stone-100 text-stone-700 border border-stone-200 hover:bg-stone-100 font-medium'
      }
    >
      {name}
    </Badge>
  );
}

function MaquilaBadge() {
  return (
    <Badge className="bg-sky-100 text-sky-800 border border-sky-200 hover:bg-sky-100 font-medium">
      Maquila
    </Badge>
  );
}

function DistribuidorBadge() {
  return (
    <Badge className="bg-violet-100 text-violet-800 border border-violet-200 hover:bg-violet-100 font-medium">
      Distribuidor
    </Badge>
  );
}

function describeForDelete(qt: QuotationDTO | null): { documento: string; partidas: string } {
  if (!qt) return { documento: '', partidas: '' };
  const documento = qt.orderCode
    ? `el pedido ${qt.orderCode} (${qt.folio})`
    : `la cotización ${qt.folio}`;
  const partidas =
    qt.kind === 'MAQUILA'
      ? `${qt.maquilaLines.length} ${qt.maquilaLines.length === 1 ? 'línea' : 'líneas'} de material${
          qt.maquilaPieces.length > 0 ? ` y sus ${qt.maquilaPieces.length} piezas de despiece` : ''
        }`
      : `${qt.items.length} ${qt.items.length === 1 ? 'línea' : 'líneas'}`;
  return { documento, partidas };
}

export default function QuotesTab({ onNavigate }: TabProps) {
  const { ref: fillRef, style: fillStyle } = useFillHeight<HTMLDivElement>();
  const quotations = useAppStore((s) => s.quotations);
  const clients = useAppStore((s) => s.clients);
  const fetchClients = useAppStore((s) => s.fetchClients);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const setEditingQuotation = useAppStore((st) => st.setEditingQuotation);
  const openQuotationId = useAppStore((s) => s.openQuotationId);
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);
  const loading = useAppStore((s) => s.loadingQuotations);
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';

  const [search, setSearch] = useState('');
  const [view, setView] = useState<'cotizaciones' | 'pedidos' | 'instalaciones'>('cotizaciones');
  const [displayMode, setDisplayMode] = useState<'table' | 'kanban'>('table');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [kindFilter, setKindFilter] = useState<'ALL' | 'MUEBLE' | 'MAQUILA'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'TIENDA' | 'PORTAL' | 'DISTRIBUIDOR'>('ALL');
  const [onlyOverdueDelivery, setOnlyOverdueDelivery] = useState(false);
  const [onlyPendingBalance, setOnlyPendingBalance] = useState(false);
  const [onlyDiscountApproval, setOnlyDiscountApproval] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('recientes');

  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [orderingId, setOrderingId] = useState<string | null>(null);
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const [cutPlanQuotation, setCutPlanQuotation] = useState<QuotationDTO | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<QuotationDTO | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [waQuotation, setWaQuotation] = useState<QuotationDTO | null>(null);

  /* Diálogo controlado para devolver una entrega a producción (reemplaza window.prompt) */
  const [returnTarget, setReturnTarget] = useState<QuotationDTO | null>(null);
  const [returnReason, setReturnReason] = useState('');

  const openDetail = (qt: QuotationDTO) => {
    setView(qt.orderCode ? 'pedidos' : 'cotizaciones');
    setDetailId(qt.id);
    updateUrlState({ tab: 'cotizaciones', cot: qt.orderCode ?? qt.folio, cli: null }, { replace: true });
  };

  const closeDetail = () => {
    setDetailId(null);
    updateUrlState({ cot: null }, { replace: true });
  };

  async function renewQuote(qt: QuotationDTO) {
    setRenewingId(qt.id);
    try {
      const res = await fetch(`/api/quotations/${qt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ renew: true }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo renovar la vigencia');
        return;
      }
      await fetchQuotations();
      toast.success(
        data?.validUntil
          ? `Vigencia de ${qt.folio} renovada hasta ${formatDate(data.validUntil)}`
          : `Vigencia de ${qt.folio} renovada`
      );
    } catch {
      toast.error('No se pudo renovar la vigencia');
    } finally {
      setRenewingId(null);
    }
  }

  /* Deep-link desde URL (?cot=<folio|orderCode|id>), Inicio, Cobros, Posventa, CRM o Cmd+K */
  useEffect(() => {
    if (!openQuotationId || quotations.length === 0) return;
    const key = openQuotationId.trim().toLowerCase();
    const found = quotations.find(
      (q) =>
        q.id === openQuotationId ||
        q.folio.toLowerCase() === key ||
        (q.orderCode ? q.orderCode.toLowerCase() === key : false)
    );
    if (!found) return;
    setView(found.orderCode ? 'pedidos' : 'cotizaciones');
    setDetailId(found.id);
    setOpenQuotationId(null);
  }, [openQuotationId, quotations, setOpenQuotationId]);

  const isPedido = (qt: QuotationDTO) => !!qt.orderCode;
  const cotizaciones = useMemo(() => quotations.filter((qt) => !isPedido(qt)), [quotations]);
  const pedidos = useMemo(() => quotations.filter(isPedido), [quotations]);
  const instalablesCount = useMemo(
    () =>
      pedidos.filter(
        (qt) => qt.kind === 'MUEBLE' && qt.source !== 'DISTRIBUIDOR' && qt.status !== 'CANCELADA'
      ).length,
    [pedidos]
  );
  const visible = view === 'cotizaciones' ? cotizaciones : pedidos;
  const allowedStatuses: QuotationStatus[] =
    view === 'cotizaciones' ? COTIZACION_STATUSES : PEDIDO_STATUSES;

  const isRowOverdue = (qt: QuotationDTO) =>
    qt.summary?.delay ? qt.summary.delay.state === 'ATRASADO' : isDeliveryOverdue(qt.estimatedDeliveryAt, qt.status);

  const overdueDeliveryCount = useMemo(
    () => visible.filter(isRowOverdue).length,
    [visible]
  );
  const pendingBalanceCount = useMemo(
    () => pedidos.filter((qt) => qt.status !== 'CANCELADA' && (qt.summary?.balance ?? 0) > 0.005).length,
    [pedidos]
  );
  const pendingDiscountCount = useMemo(
    () => quotations.filter((qt) => qt.discountApproval === 'PENDIENTE').length,
    [quotations]
  );

  const filtered = useMemo(() => {
    const q = norm(search.trim());
    const list = visible.filter((qt) => {
      if (statusFilter !== 'ALL' && qt.status !== statusFilter) return false;
      if (kindFilter !== 'ALL' && qt.kind !== kindFilter) return false;
      if (sourceFilter !== 'ALL' && qt.source !== sourceFilter) return false;
      if (onlyOverdueDelivery && !isRowOverdue(qt)) return false;
      if (onlyDiscountApproval && qt.discountApproval !== 'PENDIENTE') return false;
      if (
        onlyPendingBalance &&
        view === 'pedidos' &&
        (qt.status === 'CANCELADA' || (qt.summary?.balance ?? 0) <= 0.005)
      ) {
        return false;
      }
      return matchesSearch(qt, q);
    });
    const sorted = [...list];
    if (sortBy === 'fifo') {
      sorted.sort((a, b) => {
        const qa = a.summary?.delay?.queuePosition ?? Infinity;
        const qb = b.summary?.delay?.queuePosition ?? Infinity;
        return qa - qb;
      });
    } else if (sortBy === 'entrega') {
      sorted.sort((a, b) => {
        const ta = a.estimatedDeliveryAt ? new Date(a.estimatedDeliveryAt).getTime() : Infinity;
        const tb = b.estimatedDeliveryAt ? new Date(b.estimatedDeliveryAt).getTime() : Infinity;
        return ta - tb;
      });
    } else if (sortBy === 'monto_desc') {
      sorted.sort((a, b) => billableTotal(b) - billableTotal(a));
    } else if (sortBy === 'monto_asc') {
      sorted.sort((a, b) => billableTotal(a) - billableTotal(b));
    }
    return sorted;
  }, [
    visible,
    search,
    statusFilter,
    kindFilter,
    sourceFilter,
    onlyOverdueDelivery,
    onlyPendingBalance,
    onlyDiscountApproval,
    view,
    sortBy,
  ]);

  const kanbanFiltered = useMemo(() => {
    const q = norm(search.trim());
    return quotations.filter((qt) => {
      if (kindFilter !== 'ALL' && qt.kind !== kindFilter) return false;
      if (sourceFilter !== 'ALL' && qt.source !== sourceFilter) return false;
      if (onlyOverdueDelivery && !isRowOverdue(qt)) return false;
      if (onlyDiscountApproval && qt.discountApproval !== 'PENDIENTE') return false;
      return matchesSearch(qt, q);
    });
  }, [quotations, search, kindFilter, sourceFilter, onlyOverdueDelivery]);

  const waClient: ClientDTO | null = waQuotation
    ? (clients.find((c) => c.id === waQuotation.clientId) ?? null)
    : null;

  async function submitStatusChange(qt: QuotationDTO, status: QuotationStatus, reason?: string) {
    setUpdatingId(qt.id);
    try {
      const res = await fetch(`/api/quotations/${qt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error ?? `No se pudo actualizar el estado de ${qt.folio}`);
        return;
      }
      await fetchQuotations();
      toast.success(`${qt.folio} → ${STATUS_LABELS[status]}`);
    } catch {
      toast.error(`No se pudo actualizar el estado de ${qt.folio}`);
    } finally {
      setUpdatingId(null);
    }
  }

  async function updateStatus(qt: QuotationDTO, status: QuotationStatus) {
    if (qt.status === status) return;
    if (qt.status === 'ENTREGADA' && status === 'PRODUCCION') {
      setReturnReason('');
      setReturnTarget(qt);
      return;
    }
    await submitStatusChange(qt, status);
  }

  async function confirmReturnToProduction() {
    if (!returnTarget) return;
    const reason = returnReason.trim();
    if (!reason) {
      toast.error('Escribe el motivo para devolver a producción');
      return;
    }
    const target = returnTarget;
    setReturnTarget(null);
    setReturnReason('');
    await submitStatusChange(target, 'PRODUCCION', reason);
  }

  async function duplicate(qt: QuotationDTO) {
    setDuplicatingId(qt.id);
    try {
      const res = await fetch(`/api/quotations/${qt.id}/duplicate`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Error al duplicar');
      await fetchQuotations();
      toast.success(`Cotización ${data.folio} duplicada`);
    } catch {
      toast.error(`No se pudo duplicar ${qt.folio}`);
    } finally {
      setDuplicatingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/quotations/${deleteTarget.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar la cotización');
      toast.success(`Cotización ${deleteTarget.folio} eliminada`);
      setDeleteTarget(null);
      await Promise.all([fetchQuotations(), fetchClients()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo eliminar la cotización');
    } finally {
      setDeleting(false);
    }
  }

  async function generateOrder(qt: QuotationDTO) {
    setOrderingId(qt.id);
    try {
      const res = await fetch(`/api/quotations/${qt.id}/order`, { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error((data as { error?: string } | null)?.error || 'No se pudo generar el pedido');
        return;
      }
      toast.success(`Pedido ${data.orderCode} generado para ${qt.folio}`);
      await Promise.all([fetchQuotations(), fetchClients()]);
    } catch {
      toast.error('No se pudo generar el pedido');
    } finally {
      setOrderingId(null);
    }
  }

  const openPdf = (id: string, prices: boolean) =>
    window.open(`/api/quotations/${id}/pdf?prices=${prices ? 1 : 0}`, '_blank');
  const openExcel = (id: string) => window.open(`/api/quotations/${id}/excel`, '_blank');
  const openCutPlanPdf = (id: string) => window.open(`/api/quotations/${id}/cut-plan/pdf`, '_blank');
  const openPiecesCsv = (id: string) => window.open(`/api/quotations/${id}/pieces-csv`, '_blank');

  if (loading && quotations.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-3 py-20 text-stone-500">
          <Loader2 className="w-8 h-8 animate-spin text-amber-600" aria-hidden />
          <p className="text-sm">Cargando cotizaciones…</p>
        </CardContent>
      </Card>
    );
  }

  if (quotations.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-4 py-20 text-center">
          <div className="w-16 h-16 rounded-2xl bg-stone-100 flex items-center justify-center">
            <FileText className="w-8 h-8 text-stone-400" aria-hidden />
          </div>
          <div className="space-y-1">
            <h3 className="font-semibold text-stone-900">Aún no hay cotizaciones</h3>
            <p className="text-sm text-stone-500 max-w-sm">
              Cotiza muebles o proyectos en vivo: elige módulos del catálogo, ajusta acabado y
              cubierta, y guárdala. Las maquilas se crean en la pestaña Maquila.
            </p>
          </div>
          <Button
            onClick={() => onNavigate?.('cotizador')}
            className="bg-brand-600 hover:bg-brand-700 text-white"
          >
            <Calculator className="w-4 h-4" aria-hidden />
            Cotizar proyecto
          </Button>
        </CardContent>
      </Card>
    );
  }

  const colCount = view === 'pedidos' ? 10 : 9;

  return (
    <div className="space-y-4">
      {/* Cabecera: Documentos y Switch de Modo */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {displayMode === 'table' ? (
          <div
            role="tablist"
            aria-label="Tipo de documento"
            className="flex gap-1 rounded-lg bg-stone-100 p-1 w-fit"
          >
            {(
              [
                { id: 'cotizaciones', label: 'Cotizaciones', count: cotizaciones.length },
                { id: 'pedidos', label: 'Pedidos', count: pedidos.length },
                { id: 'instalaciones', label: 'Instalaciones', count: instalablesCount },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={view === t.id}
                onClick={() => {
                  setView(t.id);
                  setStatusFilter('ALL');
                  setOnlyPendingBalance(false);
                }}
                className={cn(
                  'px-4 py-1.5 text-sm font-medium rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                  view === t.id
                    ? 'bg-white text-stone-900 shadow-sm'
                    : 'text-stone-500 hover:text-stone-800'
                )}
              >
                {t.label}
                <span
                  className={cn(
                    'ml-1.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1 text-[11px] font-semibold',
                    view === t.id ? 'bg-brand-600 text-white' : 'bg-stone-200 text-stone-600'
                  )}
                >
                  {t.count}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-stone-800 flex items-center gap-1.5">
              <Columns3 className="w-4 h-4 text-amber-600" />
              Tablero Integral de Cotizaciones y Pedidos
            </h2>
            <Badge variant="secondary" className="bg-stone-100 text-stone-600 text-xs">
              {quotations.length} documentos
            </Badge>
          </div>
        )}

        <div className="flex gap-1 rounded-lg bg-stone-100 p-1 border border-stone-200">
          <button
            type="button"
            onClick={() => setDisplayMode('table')}
            aria-pressed={displayMode === 'table'}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
              displayMode === 'table'
                ? 'bg-white text-stone-900 shadow-sm'
                : 'text-stone-500 hover:text-stone-800'
            )}
          >
            <LayoutList className="w-3.5 h-3.5" />
            Tabla
          </button>
          <button
            type="button"
            onClick={() => {
              if (view === 'instalaciones') setView('cotizaciones');
              setDisplayMode('kanban');
            }}
            aria-pressed={displayMode === 'kanban'}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
              displayMode === 'kanban'
                ? 'bg-white text-stone-900 shadow-sm'
                : 'text-stone-500 hover:text-stone-800'
            )}
          >
            <Columns3 className="w-3.5 h-3.5" />
            Tablero
          </button>
        </div>
      </div>

      {/* Toolbar de búsqueda, filtros y ordenamiento */}
      {!(displayMode === 'table' && view === 'instalaciones') && (
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-col lg:flex-row gap-2.5 lg:items-center">
            <div className="relative flex-1">
              <Search
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400 pointer-events-none"
                aria-hidden
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por folio, pedido (PED-), título, cliente o teléfono…"
                aria-label="Buscar cotizaciones y pedidos"
                className="pl-8 h-9 bg-white border-stone-200"
              />
            </div>

            <Select value={kindFilter} onValueChange={(v) => setKindFilter(v as typeof kindFilter)}>
              <SelectTrigger size="sm" className="w-full lg:w-[160px] bg-white h-9" aria-label="Filtrar por tipo">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todos los tipos</SelectItem>
                <SelectItem value="MUEBLE">Muebles</SelectItem>
                <SelectItem value="MAQUILA">Maquila</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={sourceFilter}
              onValueChange={(v) => setSourceFilter(v as typeof sourceFilter)}
            >
              <SelectTrigger size="sm" className="w-full lg:w-[155px] bg-white h-9" aria-label="Filtrar por origen">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todo origen</SelectItem>
                <SelectItem value="TIENDA">Tienda</SelectItem>
                <SelectItem value="PORTAL">Portal</SelectItem>
                <SelectItem value="DISTRIBUIDOR">Distribuidor</SelectItem>
              </SelectContent>
            </Select>

            {displayMode === 'table' && (
              <>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger
                    size="sm"
                    className="w-full lg:w-[170px] bg-white border-stone-200 h-9"
                    aria-label="Filtrar por estado"
                  >
                    <SelectValue placeholder="Estado" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">Todos los estados</SelectItem>
                    {allowedStatuses.map((st) => (
                      <SelectItem key={st} value={st}>
                        {STATUS_LABELS[st]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortOption)}>
                  <SelectTrigger
                    size="sm"
                    className="w-full lg:w-[170px] bg-white border-stone-200 h-9"
                    aria-label="Ordenar documentos"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="recientes">Orden: recientes</SelectItem>
                    <SelectItem value="fifo">Orden: cola FIFO</SelectItem>
                    <SelectItem value="entrega">Orden: entrega próx.</SelectItem>
                    <SelectItem value="monto_desc">Orden: mayor monto</SelectItem>
                    <SelectItem value="monto_asc">Orden: menor monto</SelectItem>
                  </SelectContent>
                </Select>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && pendingDiscountCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyDiscountApproval((v) => !v)}
                  aria-pressed={onlyDiscountApproval}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    onlyDiscountApproval
                      ? 'border-amber-300 bg-amber-100 text-amber-900'
                      : 'border-stone-200 bg-white text-stone-600 hover:bg-amber-50 hover:text-amber-800'
                  )}
                >
                  <AlertTriangle className="h-3 w-3" aria-hidden />
                  Desc. por aprobar ({pendingDiscountCount})
                </button>
              )}
              {overdueDeliveryCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyOverdueDelivery((v) => !v)}
                  aria-pressed={onlyOverdueDelivery}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    onlyOverdueDelivery
                      ? 'border-rose-300 bg-rose-50 text-rose-700'
                      : 'border-stone-200 bg-white text-stone-600 hover:bg-rose-50 hover:text-rose-700'
                  )}
                >
                  <AlertTriangle className="h-3 w-3" aria-hidden />
                  Entregas vencidas ({overdueDeliveryCount})
                </button>
              )}
              {displayMode === 'table' && view === 'pedidos' && pendingBalanceCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyPendingBalance((v) => !v)}
                  aria-pressed={onlyPendingBalance}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    onlyPendingBalance
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-stone-200 bg-white text-stone-600 hover:bg-amber-50 hover:text-amber-800'
                  )}
                >
                  <Banknote className="h-3 w-3" aria-hidden />
                  Con saldo pendiente ({pendingBalanceCount})
                </button>
              )}
            </div>
            <Badge
              variant="secondary"
              className="bg-stone-100 text-stone-600 border border-stone-200"
            >
              {displayMode === 'table'
                ? `${filtered.length} de ${visible.length} ${view === 'cotizaciones' ? 'cotizaciones' : 'pedidos'}`
                : `${kanbanFiltered.length} de ${quotations.length} documentos`}
            </Badge>
          </div>
        </CardContent>
      </Card>
      )}

      {/* Contenido: Instalaciones, Tabla o Kanban */}
      {displayMode === 'table' && view === 'instalaciones' ? (
        <InstallationsBoard />
      ) : displayMode === 'kanban' ? (
        <QuotesKanban
          quotations={kanbanFiltered}
          onOpenDetail={openDetail}
          onStatusChange={updateStatus}
          onConvertToOrder={generateOrder}
          onDuplicate={duplicate}
          onWhatsApp={(qt) => setWaQuotation(qt)}
          onEdit={(qt) => {
            setEditingQuotation(qt);
            onNavigate?.(qt.kind === 'MAQUILA' ? 'maquila' : 'cotizador');
          }}
        />
      ) : (
        <div ref={fillRef} style={fillStyle} className="max-h-[65vh] overflow-auto rounded-xl border border-stone-200 bg-white shadow-sm">
          <Table className="w-full">
            <TableHeader className="sticky top-0 z-10 bg-stone-100">
              <TableRow className="hover:bg-stone-100 border-b border-stone-200">
                <TableHead className="text-stone-600">Folio</TableHead>
                <TableHead className="text-stone-600">Fecha</TableHead>
                <TableHead className="text-stone-600">Cliente</TableHead>
                <TableHead className="text-stone-600">Tipo</TableHead>
                <TableHead className="text-stone-600">Estado</TableHead>
                {view === 'pedidos' && <TableHead className="text-stone-600">Avance</TableHead>}
                <TableHead className="text-stone-600">Entrega est.</TableHead>
                <TableHead className="text-stone-600 text-center">Items</TableHead>
                <TableHead className="text-stone-600 text-right">Total con IVA</TableHead>
                <TableHead className="text-stone-600 text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={colCount} className="py-12 text-center text-stone-500">
                    {visible.length > 0
                      ? 'Sin resultados para tus filtros.'
                      : view === 'pedidos'
                        ? 'Aún no hay pedidos. Convierte una cotización con «Convertir en pedido».'
                        : 'Aún no hay cotizaciones. Crea la primera en Cotizador o en Maquila.'}
                  </TableCell>
                </TableRow>
              )}
              {filtered.map((qt) => {
                const units = qt.items.reduce((acc, it) => acc + it.qty, 0);
                const entrega = qt.estimatedDeliveryAt ? new Date(qt.estimatedDeliveryAt) : null;
                const entregaVencida = isDeliveryOverdue(qt.estimatedDeliveryAt, qt.status);
                const statusOpts = statusOptions(qt);
                const expiry = getQuoteExpiry(qt);
                const expired = expiry.state === 'EXPIRED';
                const discountBlocked = isDiscountApprovalBlocked(qt);
                const noConvierte = qt.orderCode
                  ? null
                  : discountBlocked
                    ? discountBlockMessage(qt)
                    : expired
                      ? 'Cotización vencida: renueva su vigencia antes de convertirla en pedido'
                      : conversionProblem(qt);
                const sum = qt.summary;
                return (
                  <TableRow key={qt.id} className="border-b border-stone-100 hover:bg-stone-50/60">
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => openDetail(qt)}
                        className="font-bold text-amber-700 hover:text-amber-800 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
                        aria-label={`Ver detalle de ${qt.folio}`}
                      >
                        {qt.folio}
                      </button>
                      {qt.orderCode && (
                        <span className="mt-0.5 block text-[10px] font-semibold text-emerald-700">
                          {qt.orderCode}
                        </span>
                      )}
                      {!qt.orderCode && qt.discountApproval === 'PENDIENTE' && (
                        <span className="mt-0.5 inline-flex items-center rounded bg-amber-100 border border-amber-300 px-1.5 py-px text-[10px] font-semibold text-amber-900">
                          Desc. pendiente
                        </span>
                      )}
                      {!qt.orderCode && qt.discountApproval === 'RECHAZADO' && (
                        <span className="mt-0.5 inline-flex items-center rounded bg-rose-100 border border-rose-200 px-1.5 py-px text-[10px] font-semibold text-rose-700">
                          Desc. rechazado
                        </span>
                      )}
                      {!qt.orderCode && expiry.state === 'EXPIRED' && (
                        <span className="mt-0.5 inline-flex items-center rounded bg-rose-100 border border-rose-200 px-1.5 py-px text-[10px] font-semibold text-rose-700">
                          {expiry.label}
                        </span>
                      )}
                      {!qt.orderCode && expiry.state === 'EXPIRING_SOON' && (
                        <span className="mt-0.5 inline-flex items-center rounded bg-amber-100 border border-amber-200 px-1.5 py-px text-[10px] font-semibold text-amber-800">
                          {expiry.label}
                        </span>
                      )}
                      {!qt.orderCode && expiry.state === 'ACTIVE' && (
                        <span className="mt-0.5 block text-[10px] text-stone-400">
                          {expiry.label}
                        </span>
                      )}
                      {qt.title && (
                        <span
                          className="block max-w-[140px] truncate text-[11px] font-normal text-stone-500"
                          title={qt.title}
                        >
                          {qt.title}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-stone-500 whitespace-nowrap">
                      {formatDate(qt.createdAt)}
                    </TableCell>
                    <TableCell className="max-w-[180px]">
                      {qt.source === 'DISTRIBUIDOR' && qt.client ? (
                        <>
                          <span
                            className="block truncate font-medium"
                            title={qt.client.company || qt.client.name}
                          >
                            {qt.client.company || qt.client.name}
                          </span>
                          <span
                            className="block truncate text-[11px] text-stone-400"
                            title={`Cliente final: ${qt.clientName}`}
                          >
                            Cliente: {qt.clientName}
                          </span>
                        </>
                      ) : (
                        <span className="block truncate font-medium" title={qt.clientName}>
                          {qt.clientName}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        {qt.kind === 'MAQUILA' ? (
                          <MaquilaBadge />
                        ) : (
                          <FinishBadge finish={qt.finish} />
                        )}
                        {qt.source === 'DISTRIBUIDOR' && <DistribuidorBadge />}
                      </div>
                    </TableCell>
                    <TableCell>
                      {statusOpts.length === 0 ? (
                        <Badge
                          variant="secondary"
                          className={cn(
                            'h-8 rounded-full px-2.5 text-xs font-medium',
                            STATUS_BADGE[qt.status]
                          )}
                        >
                          {STATUS_LABELS[qt.status]}
                        </Badge>
                      ) : (
                        <Select
                          value={qt.status}
                          onValueChange={(v) => updateStatus(qt, v as QuotationStatus)}
                          disabled={updatingId === qt.id}
                        >
                          <SelectTrigger
                            size="sm"
                            className={cn(
                              'h-8 w-[132px] rounded-full text-xs bg-white border-stone-200 px-2.5',
                              updatingId === qt.id && 'opacity-60'
                            )}
                            aria-label={`Estado de ${qt.folio}`}
                          >
                            {updatingId === qt.id ? (
                              <Loader2 className="w-3 h-3 animate-spin text-amber-600" aria-hidden />
                            ) : (
                              <span
                                className={cn('h-2 w-2 rounded-full shrink-0', STATUS_DOT[qt.status])}
                                aria-hidden
                              />
                            )}
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {statusOpts.map((st) => (
                              <SelectItem key={st} value={st}>
                                {STATUS_LABELS[st]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </TableCell>
                    {view === 'pedidos' && (
                      <TableCell>
                        {sum ? (
                          <div className="flex flex-col items-start gap-1">
                            {sum.hasOverdueDue ? (
                              <span className="inline-flex rounded-full bg-rose-100 border border-rose-200 px-1.5 py-px text-[10px] font-semibold text-rose-700 whitespace-nowrap">
                                Vencido {money(sum.overdueAmount)}
                              </span>
                            ) : sum.paymentStatus === 'PAGADO' ? (
                              <span className="inline-flex rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-px text-[10px] font-medium text-emerald-700 whitespace-nowrap">
                                Pagado
                              </span>
                            ) : (
                              <span className="inline-flex rounded-full bg-amber-50 border border-amber-200 px-1.5 py-px text-[10px] font-medium text-amber-800 whitespace-nowrap">
                                Saldo {money(sum.balance)}
                              </span>
                            )}
                            <div className="flex items-center gap-1">
                              {sum.orderedQty > 0 && (
                                <span
                                  className={cn(
                                    'inline-flex rounded-full border px-1.5 py-px text-[10px] font-medium tabular-nums whitespace-nowrap',
                                    sum.deliveryStatus === 'COMPLETA'
                                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                      : sum.deliveryStatus === 'PARCIAL'
                                        ? 'bg-sky-50 border-sky-200 text-sky-700'
                                        : 'bg-stone-50 border-stone-200 text-stone-500'
                                  )}
                                >
                                  {sum.deliveryStatus === 'COMPLETA'
                                    ? 'Entregado'
                                    : sum.deliveryStatus === 'PARCIAL'
                                      ? `Parcial ${sum.deliveredQty}/${sum.orderedQty}`
                                      : 'Sin entregas'}
                                </span>
                              )}
                              {sum.openCasesCount > 0 && (
                                <span className="inline-flex rounded-full bg-rose-50 border border-rose-200 px-1.5 py-px text-[10px] font-semibold text-rose-700 whitespace-nowrap">
                                  Posv. ({sum.openCasesCount})
                                </span>
                              )}
                              {sum.installationStatus === 'PENDIENTE_AGENDAR' && (
                                <span className="inline-flex rounded-full bg-violet-50 border border-violet-200 px-1.5 py-px text-[10px] font-medium text-violet-700 whitespace-nowrap">
                                  Inst. sin agendar
                                </span>
                              )}
                              {sum.installationStatus === 'AGENDADA' && (
                                <span className="inline-flex rounded-full bg-violet-100 border border-violet-200 px-1.5 py-px text-[10px] font-semibold text-violet-800 whitespace-nowrap">
                                  Inst. {sum.installationScheduledAt ? formatDate(sum.installationScheduledAt) : ''}
                                </span>
                              )}
                              {sum.installationStatus === 'INSTALADA' && (
                                <span className="inline-flex rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-px text-[10px] font-medium text-emerald-700 whitespace-nowrap">
                                  Instalada
                                </span>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-stone-400">—</span>
                        )}
                      </TableCell>
                    )}
                    <TableCell className="whitespace-nowrap">
                      {qt.summary?.delay ? (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="rounded bg-stone-100 border border-stone-200 px-1 py-px text-[10px] font-semibold text-stone-600 tabular-nums"
                              title={`Turno #${qt.summary.delay.queuePosition} en cola FIFO (${qt.summary.delay.daysOpen} d abierto)`}
                            >
                              #{qt.summary.delay.queuePosition}
                            </span>
                            <span
                              className={cn(
                                'text-xs font-medium',
                                qt.summary.delay.state === 'ATRASADO'
                                  ? 'text-rose-600'
                                  : qt.summary.delay.state === 'POR_VENCER'
                                    ? 'text-amber-700'
                                    : 'text-stone-600'
                              )}
                              title={
                                qt.summary.delay.commitmentIsEstimated
                                  ? 'Fecha compromiso estimada por plazo del catálogo'
                                  : 'Fecha compromiso capturada'
                              }
                            >
                              {formatDate(qt.summary.delay.commitmentDate)}
                              {qt.summary.delay.commitmentIsEstimated && ' est.'}
                            </span>
                          </div>
                          <span
                            className={cn(
                              'inline-flex items-center rounded border px-1.5 py-px text-[10px] font-semibold',
                              qt.summary.delay.state === 'ATRASADO'
                                ? 'bg-rose-100 border-rose-200 text-rose-700'
                                : qt.summary.delay.state === 'POR_VENCER'
                                  ? 'bg-amber-100 border-amber-200 text-amber-800'
                                  : 'bg-stone-50 border-stone-200 text-stone-600'
                            )}
                          >
                            {qt.summary.delay.label}
                          </span>
                        </div>
                      ) : entrega ? (
                        <span
                          className={cn(
                            'text-xs font-medium',
                            entregaVencida ? 'text-red-600' : 'text-stone-600'
                          )}
                          title={
                            entregaVencida ? 'Fecha estimada vencida' : 'Fecha estimada de entrega'
                          }
                        >
                          {formatDate(qt.estimatedDeliveryAt!)}
                          {entregaVencida && ' · vencida'}
                        </span>
                      ) : (
                        <span className="text-xs text-stone-400">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-center text-sm tabular-nums">
                      {qt.kind === 'MAQUILA' ? (
                        <>
                          <span className="font-semibold">{qt.maquilaLines.length}</span>
                          <span className="text-stone-400 text-xs">
                            {' '}
                            · {qt.maquilaLines.reduce((a, l) => a + l.sheetsQty, 0)} tab
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="font-semibold">{qt.items.length}</span>
                          <span className="text-stone-400 text-xs"> · {units} u</span>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {qt.applyDistributor || qt.source === 'DISTRIBUIDOR' ? (
                        <>
                          <span className="block font-bold tabular-nums text-emerald-700">
                            {money(billableTotal(qt))}
                          </span>
                          <span className="block text-[11px] text-stone-400 tabular-nums">
                            Lista: {money(qt.totalWithIva)}
                          </span>
                        </>
                      ) : (
                        <span className="block font-bold tabular-nums">
                          {money(qt.totalWithIva)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-stone-500 hover:text-stone-900"
                            aria-label={`Acciones para ${qt.folio}`}
                          >
                            <MoreHorizontal className="w-4 h-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          {qt.clientId && (
                            <DropdownMenuItem onSelect={() => setWaQuotation(qt)}>
                              <MessageCircle className="text-emerald-600" aria-hidden />
                              Enviar por WhatsApp
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            disabled={discountBlocked}
                            onSelect={() => openPdf(qt.id, true)}
                          >
                            <FileText className="text-amber-600" aria-hidden />
                            PDF con precios
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={discountBlocked}
                            onSelect={() => openPdf(qt.id, false)}
                          >
                            <FileText className="text-stone-400" aria-hidden />
                            {qt.kind === 'MAQUILA'
                              ? qt.maquilaPieces.length > 0
                                ? 'Listado de piezas (PDF)'
                                : 'PDF hoja de corte (sin precios)'
                              : 'PDF sin precios'}
                          </DropdownMenuItem>
                          {qt.kind === 'MAQUILA' && qt.maquilaPieces.length > 0 && (
                            <>
                              <DropdownMenuItem onSelect={() => setCutPlanQuotation(qt)}>
                                <Layers className="text-amber-600" aria-hidden />
                                Ver planos de corte
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => openCutPlanPdf(qt.id)}>
                                <Scissors className="text-amber-600" aria-hidden />
                                Planos de corte (PDF)
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => openPiecesCsv(qt.id)}>
                                <FileSpreadsheet className="text-emerald-600" aria-hidden />
                                Listado de piezas (CSV)
                              </DropdownMenuItem>
                            </>
                          )}
                          {qt.kind !== 'MAQUILA' && (
                            <DropdownMenuItem onSelect={() => openExcel(qt.id)}>
                              <FileSpreadsheet className="text-emerald-600" aria-hidden />
                              Excel producción
                            </DropdownMenuItem>
                          )}
                          {isEditable(qt) && (
                            <DropdownMenuItem
                              onSelect={() => {
                                setEditingQuotation(qt);
                                onNavigate?.(qt.kind === 'MAQUILA' ? 'maquila' : 'cotizador');
                              }}
                            >
                              <Pencil className="text-stone-500" aria-hidden />
                              {qt.orderCode ? 'Editar (crea revisión)' : 'Editar'}
                            </DropdownMenuItem>
                          )}
                          {qt.kind !== 'MAQUILA' && qt.items.length > 0 && (
                            <>
                              <DropdownMenuItem onSelect={() => setCutPlanQuotation(qt)}>
                                <Layers className="text-amber-600" aria-hidden />
                                Plan de corte y compras
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => openCutPlanPdf(qt.id)}>
                                <Scissors className="text-amber-600" aria-hidden />
                                Planos y compras (PDF)
                              </DropdownMenuItem>
                            </>
                          )}
                          <DropdownMenuSeparator />
                          {!qt.orderCode && (
                            <>
                              {(expiry.state === 'EXPIRED' || expiry.state === 'EXPIRING_SOON') && (
                                <DropdownMenuItem
                                  onSelect={() => void renewQuote(qt)}
                                  disabled={renewingId === qt.id}
                                >
                                  <RefreshCw className={renewingId === qt.id ? 'animate-spin' : ''} aria-hidden />
                                  Renovar vigencia
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                onSelect={() => void generateOrder(qt)}
                                disabled={!!noConvierte || orderingId === qt.id}
                              >
                                {orderingId === qt.id ? (
                                  <Loader2 className="animate-spin" aria-hidden />
                                ) : (
                                  <PackageCheck aria-hidden />
                                )}
                                Convertir en pedido
                              </DropdownMenuItem>
                              {noConvierte && (
                                <p className="px-2 py-1 text-[11px] leading-snug text-stone-500">
                                  {noConvierte}
                                </p>
                              )}
                            </>
                          )}
                          {qt.orderCode && (
                            <DropdownMenuItem disabled>
                              <PackageCheck className="text-emerald-600" aria-hidden />
                              Pedido {qt.orderCode}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onSelect={() => duplicate(qt)}
                            disabled={duplicatingId === qt.id}
                          >
                            {duplicatingId === qt.id ? (
                              <Loader2 className="animate-spin" aria-hidden />
                            ) : (
                              <Copy aria-hidden />
                            )}
                            Duplicar
                          </DropdownMenuItem>
                          {isAdmin && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() => setDeleteTarget(qt)}
                                className="text-red-600 focus:text-red-600 focus:bg-red-50"
                              >
                                <Trash2 aria-hidden />
                                Eliminar
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Diálogo modular de detalle */}
      <QuoteDetailDialog
        detailId={detailId}
        onClose={closeDetail}
        onUpdateStatus={updateStatus}
        onGenerateOrder={generateOrder}
        orderingId={orderingId}
        onOpenCutPlan={(qt) => setCutPlanQuotation(qt)}
        onOpenWhatsApp={(qt) => setWaQuotation(qt)}
      />

      {/* Diálogo controlado para devolver a producción (antes window.prompt) */}
      <Dialog
        open={!!returnTarget}
        onOpenChange={(o) => !o && (setReturnTarget(null), setReturnReason(''))}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Devolver a producción</DialogTitle>
            <DialogDescription>
              {returnTarget
                ? `Indica por qué se devuelve ${returnTarget.orderCode ?? returnTarget.folio} a producción. El motivo queda guardado en la bitácora de estados.`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="return-reason" className="text-xs">
              Motivo (obligatorio)
            </Label>
            <Textarea
              id="return-reason"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              maxLength={300}
              rows={3}
              placeholder="Ej. Ajuste en puerta superior por golpe en traslado"
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => (setReturnTarget(null), setReturnReason(''))}
            >
              Cancelar
            </Button>
            <Button
              onClick={() => void confirmReturnToProduction()}
              disabled={!returnReason.trim()}
              className="bg-orange-600 hover:bg-orange-700 text-white"
            >
              Devolver a producción
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmar eliminación */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar la cotización {deleteTarget?.folio}?</AlertDialogTitle>
            <AlertDialogDescription>
              Esta acción es permanente. Se eliminará {describeForDelete(deleteTarget).documento} de
              «{deleteTarget?.clientName}» con {describeForDelete(deleteTarget).partidas}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deleting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {waQuotation && waClient && (
        <WhatsAppTemplateDialog
          open={!!waQuotation}
          onOpenChange={(o) => !o && setWaQuotation(null)}
          client={waClient}
          quotations={quotations}
          initialTemplate="cotizacion"
          initialQuotationId={waQuotation.id}
          onLogged={() => void fetchClients()}
        />
      )}

      <CutPlanDialog
        quotation={cutPlanQuotation}
        open={!!cutPlanQuotation}
        onOpenChange={(o) => !o && setCutPlanQuotation(null)}
      />
    </div>
  );
}
