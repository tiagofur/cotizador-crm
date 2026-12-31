'use client';

/* Diálogo de detalle de cotización / pedido.
   Para pedidos, divide el contenido en pestañas (Resumen, Cobros, Entregas, Posventa, Historial)
   y agrupa las descargas en un menú desplegable «Exportar / Imprimir». */

import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  FileSpreadsheet,
  FileText,
  History,
  Inbox,
  Layers,
  Loader2,
  MessageCircle,
  PackageCheck,
  Printer,
  RefreshCw,
  Scissors,
  Store,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore, profileOf, settingsLike } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import type { Finish, QuotationDTO, QuotationStatus } from '@/lib/types';
import { STATUS_LABELS } from '@/lib/types';
import { conversionProblem, statusOptions } from '@/lib/quotation-status';
import { getQuoteExpiry, isQuoteExpired } from '@/lib/quote-expiry';
import { discountBlockMessage, isDiscountApprovalBlocked } from '@/lib/discount-rules';
import { billableTotal } from '@/lib/payments';
import { dims, formatDate, money, num, toDateInput } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import PaymentsPanel from '@/components/quotes/payments-panel';
import DeliveriesPanel from '@/components/quotes/deliveries-panel';
import CasesPanel from '@/components/quotes/cases-panel';
import ProductionInstallCard from '@/components/quotes/production-install-card';
import { InstallationSection } from '@/components/crm/installation-section';
import { ConsumptionPanel } from '@/components/quotes/consumption-panel';
import { QuotationNotes } from '@/components/notes/quotation-notes';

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

export interface QuoteDetailDialogProps {
  detailId: string | null;
  onClose: () => void;
  onUpdateStatus: (qt: QuotationDTO, status: QuotationStatus) => Promise<void>;
  onGenerateOrder: (qt: QuotationDTO) => Promise<void>;
  orderingId: string | null;
  onOpenCutPlan: (qt: QuotationDTO) => void;
  onOpenWhatsApp: (qt: QuotationDTO) => void;
}

export default function QuoteDetailDialog({
  detailId,
  onClose,
  onUpdateStatus,
  onGenerateOrder,
  orderingId,
  onOpenCutPlan,
  onOpenWhatsApp,
}: QuoteDetailDialogProps) {
  const catalog = useAppStore((s) => s.catalog);
  const quotations = useAppStore((s) => s.quotations);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const openCreateTask = useAppStore((s) => s.openCreateTask);
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';

  const detail = useMemo(
    () => quotations.find((qt) => qt.id === detailId) ?? null,
    [quotations, detailId]
  );

  const settings = settingsLike(catalog);
  const ivaPct = settings.ivaRate * 100;
  const pctLabel = (v: number) => `${v % 1 === 0 ? v : v.toFixed(1)}%`;

  const [detailState, setDetailState] = useState<{
    key: string;
    data: QuotationDTO | null;
    error: boolean;
  }>({ key: '', data: null, error: false });
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [tabState, setTabState] = useState<{ id: string | null; tab: string }>({ id: null, tab: 'resumen' });
  const activeTab = tabState.id === detailId ? tabState.tab : 'resumen';
  const setActiveTab = (tab: string) => setTabState({ id: detailId, tab });

  const fetchKey = detailId ? `${detailId}|${detailAttempt}|${detail?.status ?? ''}|${detail?.rev ?? ''}` : '';
  useEffect(() => {
    if (!detailId || !fetchKey) return;
    let alive = true;
    void fetch(`/api/quotations/${detailId}`, { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error('Error al cargar el detalle');
        return (await r.json()) as QuotationDTO;
      })
      .then((d) => {
        if (alive) setDetailState({ key: fetchKey, data: d, error: false });
      })
      .catch(() => {
        if (alive) setDetailState({ key: fetchKey, data: null, error: true });
      });
    return () => {
      alive = false;
    };
  }, [detailId, fetchKey]);

  const detailFull = detailState.key === fetchKey ? detailState.data : null;
  const detailError = detailState.key === fetchKey ? detailState.error : false;
  const revisions = detailFull?.revisions ?? [];
  const statusLogs = detailFull?.statusLogs ?? [];

  const savedDelivery = detail?.estimatedDeliveryAt ? toDateInput(detail.estimatedDeliveryAt) : '';
  const [deliveryEdit, setDeliveryEdit] = useState<{ id: string | null; value: string } | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [decidingDiscount, setDecidingDiscount] = useState<'APPROVE' | 'REJECT' | null>(null);
  const deliveryDraft = deliveryEdit && deliveryEdit.id === detailId ? deliveryEdit.value : savedDelivery;

  async function decideDiscount(qt: QuotationDTO, decision: 'APPROVE' | 'REJECT') {
    setDecidingDiscount(decision);
    try {
      const res = await fetch(`/api/quotations/${qt.id}/discount-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: approvalNote.trim() || null }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo procesar la aprobación de descuento');
        return;
      }
      setApprovalNote('');
      await fetchQuotations();
      toast.success(
        decision === 'APPROVE'
          ? `Descuento de ${qt.folio} aprobado`
          : `Descuento de ${qt.folio} rechazado`
      );
    } catch {
      toast.error('No se pudo procesar la aprobación de descuento');
    } finally {
      setDecidingDiscount(null);
    }
  }

  async function renewQuote(qt: QuotationDTO) {
    setRenewing(true);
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
      const updatedExpiry = data?.validUntil ? formatDate(data.validUntil) : null;
      toast.success(
        updatedExpiry
          ? `Vigencia de ${qt.folio} renovada hasta ${updatedExpiry}`
          : `Vigencia de ${qt.folio} renovada`
      );
    } catch {
      toast.error('No se pudo renovar la vigencia');
    } finally {
      setRenewing(false);
    }
  }

  async function updateDelivery(dateStr: string) {
    if (!detail) return;
    setDeliveryEdit({ id: detail.id, value: dateStr });
    if (dateStr === savedDelivery) {
      setDeliveryEdit(null);
      return;
    }
    try {
      const res = await fetch(`/api/quotations/${detail.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estimatedDeliveryAt: dateStr || null }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo actualizar la fecha de entrega');
        setDeliveryEdit(null);
        return;
      }
      await fetchQuotations();
      setDeliveryEdit(null);
      toast.success(
        dateStr
          ? `Entrega de ${detail.folio}: ${formatDate(dateStr)}`
          : `Entrega de ${detail.folio} sin fecha`
      );
    } catch {
      toast.error('No se pudo actualizar la fecha de entrega');
      setDeliveryEdit(null);
    }
  }

  const maquilaSplit = useMemo(() => {
    if (!detail || detail.kind !== 'MAQUILA') return null;
    const sheets = detail.maquilaLines.reduce((a, l) => a + l.sheetsQty * l.unitSheetCost, 0);
    const cut = detail.cutQty * detail.cutUnitCost;
    return {
      sheets,
      bandMat: detail.materialsTotal - sheets,
      cut,
      edge: detail.servicesTotal - cut,
    };
  }, [detail]);

  const openPdf = (id: string, prices: boolean) =>
    window.open(`/api/quotations/${id}/pdf?prices=${prices ? 1 : 0}`, '_blank');
  const openExcel = (id: string) => window.open(`/api/quotations/${id}/excel`, '_blank');
  const openCutPlanPdf = (id: string) => window.open(`/api/quotations/${id}/cut-plan/pdf`, '_blank');
  const openPiecesCsv = (id: string) => window.open(`/api/quotations/${id}/pieces-csv`, '_blank');

  const renderSummaryContent = (qt: QuotationDTO) => {
    const expiry = getQuoteExpiry(qt);
    return (
    <div className="space-y-4">
      {qt.discountApproval && (
        <div
          className={cn(
            'rounded-lg border px-3 py-2.5 text-xs space-y-2',
            qt.discountApproval === 'PENDIENTE'
              ? 'border-amber-300 bg-amber-50 text-amber-900'
              : qt.discountApproval === 'RECHAZADO'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>
              <strong>
                Descuento ({Math.round((qt.discountPercent ?? 0) * 1000) / 10}%):{' '}
                {qt.discountApproval === 'PENDIENTE'
                  ? 'pendiente de aprobación'
                  : qt.discountApproval === 'RECHAZADO'
                    ? 'rechazado'
                    : 'aprobado'}
              </strong>
              {qt.discountApprovalRequestedBy && ` · solicitado por ${qt.discountApprovalRequestedBy}`}
              {qt.discountApprovalBy && ` · ${qt.discountApprovalBy}`}
              {qt.discountApprovalNote && ` · «${qt.discountApprovalNote}»`}
            </p>
          </div>
          {isAdmin && (qt.discountApproval === 'PENDIENTE' || qt.discountApproval === 'RECHAZADO') && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Input
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
                placeholder="Nota opcional de aprobación/rechazo…"
                className="h-7 flex-1 min-w-[180px] bg-white text-xs"
              />
              <Button
                type="button"
                size="sm"
                disabled={decidingDiscount !== null}
                onClick={() => void decideDiscount(qt, 'APPROVE')}
                className="h-7 bg-emerald-700 text-xs text-white hover:bg-emerald-800"
              >
                {decidingDiscount === 'APPROVE' ? 'Aprobando…' : 'Aprobar descuento'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={decidingDiscount !== null}
                onClick={() => void decideDiscount(qt, 'REJECT')}
                className="h-7 border-rose-300 bg-white text-xs text-rose-700 hover:bg-rose-100"
              >
                {decidingDiscount === 'REJECT' ? 'Rechazando…' : 'Rechazar'}
              </Button>
            </div>
          )}
        </div>
      )}
      {expiry.state === 'EXPIRED' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-900">
          <div className="flex items-start gap-2">
            <TriangleAlert className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" aria-hidden />
            <p>
              <strong>Cotización vencida ({expiry.label}).</strong> Renuévala para volver a emitirla antes de aceptarla o convertirla en pedido.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={renewing}
            onClick={() => void renewQuote(qt)}
            className="h-7 border-rose-300 bg-white text-xs text-rose-800 hover:bg-rose-100"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', renewing && 'animate-spin')} aria-hidden />
            {renewing ? 'Renovando…' : 'Renovar vigencia'}
          </Button>
        </div>
      )}
      {expiry.state === 'EXPIRING_SOON' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>
            <strong>Por vencer:</strong> {expiry.label}.
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={renewing}
            onClick={() => void renewQuote(qt)}
            className="h-7 border-amber-300 bg-white text-xs text-amber-900 hover:bg-amber-100"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', renewing && 'animate-spin')} aria-hidden />
            Renovar vigencia
          </Button>
        </div>
      )}
      {expiry.state === 'ACTIVE' && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-1.5 text-xs text-emerald-800">
          <span>{expiry.label}</span>
        </div>
      )}
      {qt.cutsEstimated && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
          <TriangleAlert className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" aria-hidden />
          <p>
            <strong>Pre-cotización con cortes estimados.</strong> Las pasadas de sierra se calcularon
            con el promedio por hoja de Configuración. Abre el documento en el cotizador de maquila,
            captura las pasadas reales y guarda antes de enviarla al cliente.
          </p>
        </div>
      )}

      {/* Datos del cliente */}
      <div className="grid gap-2 sm:grid-cols-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-stone-400">
            {qt.source === 'DISTRIBUIDOR' ? 'Distribuidor' : 'Cliente'}
          </p>
          <p className="font-medium">
            {qt.source === 'DISTRIBUIDOR' && qt.client
              ? qt.client.company || qt.client.name
              : qt.clientName}
          </p>
          {qt.source === 'DISTRIBUIDOR' && qt.client?.company && (
            <p className="text-xs text-stone-500">{qt.client.name}</p>
          )}
        </div>
        <div className="space-y-0.5 text-xs text-stone-600">
          {qt.source === 'DISTRIBUIDOR' ? (
            <>
              {qt.client?.phone && <p>Tel: {qt.client.phone}</p>}
              {qt.client?.email && <p>Correo: {qt.client.email}</p>}
            </>
          ) : (
            <>
              {qt.clientPhone && <p>Tel: {qt.clientPhone}</p>}
              {qt.clientEmail && <p>Correo: {qt.clientEmail}</p>}
            </>
          )}
        </div>
        {qt.source === 'DISTRIBUIDOR' && (
          <div className="sm:col-span-2 border-t border-stone-200 pt-2">
            <p className="text-[11px] uppercase tracking-wide text-stone-400">Cliente final</p>
            <p className="text-xs text-stone-600">
              <strong className="text-stone-800">{qt.clientName}</strong>
              {qt.clientPhone ? ` · Tel: ${qt.clientPhone}` : ''}
              {qt.clientEmail ? ` · ${qt.clientEmail}` : ''}
              {' — '}el precio a su cliente es{' '}
              <strong className="text-stone-800 tabular-nums">{money(qt.customerTotal ?? 0)}</strong>{' '}
              (ajuste{' '}
              {qt.customerMarkup != null && qt.customerMarkup !== 0
                ? `${qt.customerMarkup > 0 ? '+' : ''}${Math.round(qt.customerMarkup * 100)}%`
                : '0%'}
              ) · pago a fábrica:{' '}
              <strong className="text-stone-800 tabular-nums">{money(qt.distributorTotal)}</strong>
            </p>
          </div>
        )}
        <div className="sm:col-span-2 flex flex-wrap items-center gap-2 border-t border-stone-200 pt-2">
          <Label htmlFor="delivery-date" className="text-[11px] uppercase tracking-wide text-stone-400">
            Entrega estimada
          </Label>
          <Input
            id="delivery-date"
            type="date"
            value={deliveryDraft}
            onChange={(e) => void updateDelivery(e.target.value)}
            className="h-8 w-[170px] bg-white border-stone-200 text-xs"
            aria-label="Fecha estimada de entrega"
          />
          <span className="text-[11px] text-stone-400">
            Plazo por defecto:{' '}
            {qt.kind === 'MAQUILA' ? settings.deliveryDaysMaquila : settings.deliveryDaysCocina} días
          </span>
        </div>
        {qt.notes && (
          <p className="sm:col-span-2 text-xs text-stone-500 italic border-t border-stone-200 pt-2">
            «{qt.notes}»
          </p>
        )}
      </div>

      {/* Seguimiento de producción e instalación (solo pedidos) */}
      {qt.orderCode && <ProductionInstallCard qt={qt} />}
      {qt.orderCode && qt.kind === 'MUEBLE' && qt.source !== 'DISTRIBUIDOR' && qt.status !== 'CANCELADA' && (
        <InstallationSection
          quotationId={qt.id}
          orderCode={qt.orderCode}
          clientName={qt.clientName}
        />
      )}

      {/* Despiece del cliente (maquila) */}
      {qt.kind === 'MAQUILA' && !!qt.maquilaPieces?.length && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-stone-700">
              Despiece del cliente ({qt.maquilaPieces.length}{' '}
              {qt.maquilaPieces.length === 1 ? 'fila' : 'filas'} ·{' '}
              {qt.maquilaPieces.reduce((a, p) => a + p.qty, 0)} piezas)
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenCutPlan(qt)}
                className="h-7 text-xs border-stone-200"
              >
                <Layers className="w-3.5 h-3.5 text-amber-600" aria-hidden />
                Ver planos
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openPiecesCsv(qt.id)}
                className="h-7 text-xs border-stone-200"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" aria-hidden />
                Piezas (CSV)
              </Button>
            </div>
          </div>
          <div className="rounded-lg border border-stone-200 overflow-x-auto">
            <Table>
              <TableHeader className="bg-stone-100">
                <TableRow className="hover:bg-stone-100 border-b border-stone-200">
                  <TableHead className="text-stone-600 text-center w-12">Cant</TableHead>
                  <TableHead className="text-stone-600">Pieza</TableHead>
                  <TableHead className="text-stone-600 text-right">Medidas (mm)</TableHead>
                  <TableHead className="text-stone-600">Material</TableHead>
                  <TableHead className="text-stone-600 text-center">Veta</TableHead>
                  <TableHead className="text-stone-600">Cantos</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {qt.maquilaPieces.map((p) => {
                  const cantos = [
                    p.bandL1 && 'L1',
                    p.bandL2 && 'L2',
                    p.bandA1 && 'A1',
                    p.bandA2 && 'A2',
                  ].filter((x): x is string => !!x);
                  return (
                    <TableRow key={p.id} className="border-b border-stone-100">
                      <TableCell className="text-center tabular-nums font-medium">{p.qty}</TableCell>
                      <TableCell className="max-w-[200px]">
                        <span className="block truncate font-medium" title={p.name}>
                          {p.name}
                        </span>
                        {p.notes && (
                          <span className="block text-[11px] text-stone-500 italic">{p.notes}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right text-xs text-stone-600 whitespace-nowrap tabular-nums">
                        {num(p.length, 0)} × {num(p.width, 0)}
                      </TableCell>
                      <TableCell className="max-w-[170px]">
                        <span className="block truncate text-xs" title={p.material?.name}>
                          {p.material?.name ?? '—'}
                        </span>
                      </TableCell>
                      <TableCell className="text-center text-xs text-stone-500">
                        {p.grain ? '≡' : '—'}
                      </TableCell>
                      <TableCell>
                        {cantos.length ? (
                          <span className="flex flex-wrap gap-1">
                            {cantos.map((c) => (
                              <span
                                key={c}
                                className="inline-flex items-center rounded bg-brand-50 border border-brand-200 px-1.5 py-px text-[10px] font-bold text-brand-700"
                              >
                                {c}
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="text-xs text-stone-400">Sin cantos</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* Partidas / Líneas */}
      {qt.kind === 'MAQUILA' ? (
        <div className="space-y-1.5">
          {qt.sheetsEstimated && (
            <p className="text-[11px] text-amber-700">
              Hojas estimadas desde el despiece — optimízalas al editar en Maquila para cotizar
              tableros completos.
            </p>
          )}
          <div className="rounded-lg border border-stone-200 overflow-x-auto">
            <Table>
              <TableHeader className="bg-stone-100">
                <TableRow className="hover:bg-stone-100 border-b border-stone-200">
                  <TableHead className="text-stone-600">Material</TableHead>
                  <TableHead className="text-stone-600 text-center">Tableros</TableHead>
                  <TableHead className="text-stone-600 text-right">Costo hoja</TableHead>
                  <TableHead className="text-stone-600 text-right">Cintilla (m)</TableHead>
                  <TableHead className="text-stone-600 text-right">Cintilla/m</TableHead>
                  <TableHead className="text-stone-600 text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {qt.maquilaLines.map((ln) => (
                  <TableRow key={ln.id} className="border-b border-stone-100">
                    <TableCell className="font-medium max-w-[220px]">
                      <span className="block truncate" title={ln.material?.name}>
                        {ln.material?.name ?? '—'}
                      </span>
                      {ln.notes && (
                        <span className="block text-[11px] text-stone-500 italic">{ln.notes}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-center tabular-nums">{ln.sheetsQty}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(ln.unitSheetCost)}</TableCell>
                    <TableCell className="text-right tabular-nums">{num(ln.edgeBandMl)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(ln.unitBandCostMl)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {money(ln.sheetsQty * ln.unitSheetCost + ln.edgeBandMl * ln.unitBandCostMl)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-stone-200 overflow-x-auto">
          <Table className="text-xs">
            <TableHeader className="bg-stone-100">
              <TableRow className="hover:bg-stone-100 border-b border-stone-200">
                <TableHead className="text-stone-600 w-10 px-2 py-1.5 text-center">Cant</TableHead>
                <TableHead className="text-stone-600 px-2 py-1.5">Código</TableHead>
                <TableHead className="text-stone-600 px-2 py-1.5">Mueble</TableHead>
                <TableHead className="text-stone-600 px-2 py-1.5 text-right">Dimensiones</TableHead>
                <TableHead className="text-stone-600 px-2 py-1.5 text-right">Precio unit.</TableHead>
                <TableHead className="text-stone-600 px-2 py-1.5 text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {qt.items.map((it) => (
                <TableRow key={it.id} className="border-b border-stone-100">
                  <TableCell className="px-2 py-1.5 text-center tabular-nums">{it.qty}</TableCell>
                  <TableCell className="px-2 py-1.5 font-mono text-[11px] text-stone-500 whitespace-nowrap">
                    {it.code}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 max-w-[165px]">
                    <span className="block truncate" title={it.name}>
                      {it.name}
                    </span>
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-right text-[11px] text-stone-500 whitespace-nowrap">
                    {dims(it.width, it.height, it.depth)}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">
                    {money(it.unitPrice)}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-right font-medium tabular-nums whitespace-nowrap">
                    {money(it.unitPrice * it.qty)}
                  </TableCell>
                </TableRow>
              ))}
              {qt.countertopMaterial && (
                <TableRow className="border-b border-stone-100 bg-amber-50/50">
                  <TableCell className="px-2 py-1.5 text-center text-stone-400">—</TableCell>
                  <TableCell className="px-2 py-1.5 font-mono text-[11px] text-stone-500">
                    CUBIERTA
                  </TableCell>
                  <TableCell className="px-2 py-1.5 font-medium">
                    {qt.countertopMaterial.name}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-right text-[11px] text-stone-500 whitespace-nowrap">
                    {num(qt.countertopMl)} m
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">
                    {money(qt.countertopMl > 0 ? qt.countertopSale / qt.countertopMl : 0)}/ML
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-right font-medium tabular-nums whitespace-nowrap">
                    {money(qt.countertopSale)}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Totales */}
      {qt.kind === 'MAQUILA' && maquilaSplit ? (
        <div className="flex justify-end">
          <div className="w-full sm:max-w-xs space-y-1">
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Tableros (al costo)</span>
              <span className="tabular-nums">{money(maquilaSplit.sheets)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Cintilla (material)</span>
              <span className="tabular-nums">{money(maquilaSplit.bandMat)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Corte ({qt.cutQty} pasadas)</span>
              <span className="tabular-nums">{money(maquilaSplit.cut)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Encintado ({num(qt.edgeBandMl)} m)</span>
              <span className="tabular-nums">{money(maquilaSplit.edge)}</span>
            </div>
            <Separator />
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Subtotal</span>
              <span className="tabular-nums">{money(qt.materialsTotal + qt.servicesTotal)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">IVA ({pctLabel(ivaPct)})</span>
              <span className="tabular-nums">{money(qt.ivaAmount)}</span>
            </div>
            <div className="flex justify-between items-baseline py-1">
              <span className="text-sm font-bold text-stone-900">TOTAL (CON IVA)</span>
              <span className="text-lg font-bold text-amber-700 tabular-nums">
                {money(qt.totalWithIva)}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex justify-end">
          <div className="w-full sm:max-w-xs space-y-1">
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Venta de muebles</span>
              <span className="tabular-nums">{money(qt.furnitureSale)}</span>
            </div>
            {qt.countertopMaterial && (
              <div className="flex justify-between text-sm">
                <span className="text-stone-500">Cubierta ({qt.countertopMaterial.name})</span>
                <span className="tabular-nums">{money(qt.countertopSale)}</span>
              </div>
            )}
            <Separator />
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">Subtotal</span>
              <span className="tabular-nums">{money(qt.furnitureSale + qt.countertopSale)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-stone-500">
                IVA (
                {pctLabel(
                  qt.furnitureSale + qt.countertopSale > 0
                    ? (qt.ivaAmount / (qt.furnitureSale + qt.countertopSale)) * 100
                    : ivaPct
                )}
                )
              </span>
              <span className="tabular-nums">{money(qt.ivaAmount)}</span>
            </div>
            <div className="flex justify-between items-baseline py-1">
              <span className="text-sm font-bold text-stone-900">TOTAL (CON IVA)</span>
              <span className="text-lg font-bold text-amber-700 tabular-nums">
                {money(qt.totalWithIva)}
              </span>
            </div>
            {qt.applyDistributor && (
              <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                  Precio distribuidor
                </p>
                <div className="flex justify-between text-sm">
                  <span className="text-stone-600">Venta distribuidor</span>
                  <span className="tabular-nums">{money(qt.distributorFurniture)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-stone-600">Cubierta distribuidor</span>
                  <span className="tabular-nums">{money(qt.distributorCountertop)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-stone-600">IVA</span>
                  <span className="tabular-nums">{money(qt.distributorIva)}</span>
                </div>
                <Separator className="bg-emerald-200" />
                <div className="flex justify-between text-sm font-bold text-emerald-700">
                  <span>Total distribuidor</span>
                  <span className="tabular-nums">{money(qt.distributorTotal)}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <QuotationNotes quotationId={qt.id} />
    </div>
    );
  };

  const renderHistoryContent = (qt: QuotationDTO) => (
    <div className="space-y-4">
      {detailError ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          <span>No se pudo cargar el historial del documento.</span>
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setDetailAttempt((a) => a + 1)}
          >
            Reintentar
          </Button>
        </div>
      ) : !detailFull ? (
        <div className="flex items-center gap-2 py-6 text-xs text-stone-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Cargando historial…
        </div>
      ) : (
        <>
          {/* Bitácora de cambios de estado */}
          <div className="rounded-lg border border-stone-200 bg-white p-3 space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-800">
              <History className="h-4 w-4 text-amber-600" aria-hidden /> Bitácora de estados
            </h3>
            {statusLogs.length === 0 ? (
              <p className="text-xs text-stone-500">Sin cambios de estado registrados.</p>
            ) : (
              <ol className="space-y-2 border-l-2 border-stone-200 pl-3 ml-1">
                {statusLogs.map((log) => (
                  <li key={log.id} className="relative text-xs">
                    <span
                      className={cn(
                        'absolute -left-[17px] top-1 h-2.5 w-2.5 rounded-full ring-2 ring-white',
                        STATUS_DOT[log.toStatus] ?? 'bg-stone-400'
                      )}
                      aria-hidden
                    />
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium text-stone-800">
                        {log.fromStatus
                          ? `${STATUS_LABELS[log.fromStatus as QuotationStatus] ?? log.fromStatus} → `
                          : ''}
                        {STATUS_LABELS[log.toStatus] ?? log.toStatus}
                      </span>
                      <span className="text-[11px] text-stone-400">
                        {formatDate(log.createdAt)}
                        {log.byName ? ` · ${log.byName}` : ''}
                      </span>
                    </div>
                    {log.reason && (
                      <p className="mt-0.5 text-stone-600 italic">Motivo: «{log.reason}»</p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>

          {/* Revisiones anteriores (solo pedidos) */}
          {qt.orderCode && (
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 space-y-2">
              <p className="text-xs font-semibold text-stone-700">
                Revisiones anteriores{' '}
                <span className="font-normal text-stone-500">(actual: Rev. {qt.rev})</span>
              </p>
              {revisions.length === 0 ? (
                <p className="text-xs text-stone-500">Sin cambios desde que se creó el pedido.</p>
              ) : (
                <ul className="space-y-1.5">
                  {revisions.map((r) => (
                    <li key={r.id} className="text-xs text-stone-600">
                      <details>
                        <summary className="cursor-pointer select-none">
                          <span className="font-semibold text-stone-800">Rev. {r.rev}</span> ·{' '}
                          {formatDate(r.createdAt)} · {money(r.totalWithIva)}
                          {r.note && <span className="text-stone-500"> — {r.note}</span>}
                        </summary>
                        <ul className="mt-1 ml-4 border-l border-stone-200 pl-3 space-y-0.5">
                          {qt.kind === 'MAQUILA'
                            ? (
                                JSON.parse(r.itemsJson) as {
                                  material: string;
                                  sheetsQty: number;
                                  edgeBandMl: number;
                                }[]
                              ).map((it, i) => (
                                <li key={i}>
                                  {it.sheetsQty}× tablero {it.material} + {num(it.edgeBandMl)} m
                                  cintilla
                                </li>
                              ))
                            : (
                                JSON.parse(r.itemsJson) as {
                                  code: string;
                                  name: string;
                                  qty: number;
                                  unitPrice: number;
                                }[]
                              ).map((it, i) => (
                                <li key={i}>
                                  {it.qty}× {it.name} — {money(it.unitPrice)} c/u
                                </li>
                              ))}
                        </ul>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <Dialog open={!!detailId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] flex flex-col overflow-hidden bg-white">
        {detail && (
          <>
            <DialogHeader className="shrink-0">
              <div className="flex flex-wrap items-center gap-2 pr-6">
                <DialogTitle className="text-xl font-bold text-stone-900">
                  {detail.folio}
                </DialogTitle>
                {detail.orderCode && (
                  <span className="rounded-full bg-emerald-100 border border-emerald-200 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                    {detail.orderCode}
                  </span>
                )}
                {detail.kind === 'MAQUILA' ? (
                  <Badge className="bg-sky-100 text-sky-800 border border-sky-200 hover:bg-sky-100 font-medium">
                    Maquila
                  </Badge>
                ) : (
                  <FinishBadge finish={detail.finish} />
                )}
                {detail.source === 'PORTAL' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-xs font-medium text-indigo-800">
                    <Inbox className="w-3 h-3" aria-hidden />
                    Portal
                  </span>
                )}
                {detail.source === 'DISTRIBUIDOR' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 border border-violet-200 px-2.5 py-0.5 text-xs font-medium text-violet-800">
                    <Store className="w-3 h-3" aria-hidden />
                    Distribuidor
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 border border-stone-200 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                  <span
                    className={cn('h-2 w-2 rounded-full', STATUS_DOT[detail.status])}
                    aria-hidden
                  />
                  {STATUS_LABELS[detail.status]}
                </span>
              </div>
              <DialogDescription className="text-xs">
                {detail.title && (
                  <span className="font-medium text-stone-700">{detail.title} · </span>
                )}
                {formatDate(detail.createdAt)} ·{' '}
                {detail.applyDistributor || detail.source === 'DISTRIBUIDOR' ? (
                  <>
                    Total fábrica{' '}
                    <span className="font-bold text-emerald-700">
                      {money(billableTotal(detail))}
                    </span>
                    {' · Lista '}
                    <span className="font-medium text-stone-600">{money(detail.totalWithIva)}</span>
                  </>
                ) : (
                  <>
                    Total con IVA{' '}
                    <span className="font-bold text-amber-700">{money(detail.totalWithIva)}</span>
                  </>
                )}
              </DialogDescription>
            </DialogHeader>

            <div className="flex-1 min-h-0 overflow-y-auto pr-1">
              {detail.orderCode ? (
                <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-3">
                  <TabsList className="w-full justify-start overflow-x-auto no-scrollbar bg-stone-100 p-1">
                    <TabsTrigger value="resumen" className="text-xs">
                      Resumen
                    </TabsTrigger>
                    <TabsTrigger value="cobros" className="text-xs gap-1.5">
                      Cobros
                      {detail.summary && (
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-px text-[10px] font-semibold',
                            detail.summary.hasOverdueDue
                              ? 'bg-rose-100 text-rose-700'
                              : detail.summary.paymentStatus === 'PAGADO'
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-amber-100 text-amber-800'
                          )}
                        >
                          {detail.summary.paymentStatus === 'PAGADO'
                            ? 'Pagado'
                            : detail.summary.hasOverdueDue
                              ? 'Vencido'
                              : 'Saldo'}
                        </span>
                      )}
                    </TabsTrigger>
                    <TabsTrigger value="entregas" className="text-xs gap-1.5">
                      Entregas
                      {detail.summary && detail.summary.orderedQty > 0 && (
                        <span className="rounded-full bg-stone-200 px-1.5 py-px text-[10px] font-semibold text-stone-700 tabular-nums">
                          {detail.summary.deliveredQty}/{detail.summary.orderedQty}
                        </span>
                      )}
                    </TabsTrigger>
                    <TabsTrigger value="consumo" className="text-xs">
                      Consumo
                    </TabsTrigger>
                    <TabsTrigger value="posventa" className="text-xs gap-1.5">
                      Posventa
                      {!!detail.summary?.openCasesCount && (
                        <span className="rounded-full bg-rose-500 px-1.5 py-px text-[10px] font-semibold text-white">
                          {detail.summary.openCasesCount}
                        </span>
                      )}
                    </TabsTrigger>
                    <TabsTrigger value="historial" className="text-xs gap-1.5">
                      Historial
                      {statusLogs.length + revisions.length > 0 && (
                        <span className="rounded-full bg-stone-200 px-1.5 py-px text-[10px] font-semibold text-stone-700">
                          {statusLogs.length + revisions.length}
                        </span>
                      )}
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="resumen" className="mt-0">
                    {renderSummaryContent(detail)}
                  </TabsContent>
                  <TabsContent value="cobros" className="mt-0">
                    <PaymentsPanel
                      quotationId={detail.id}
                      total={billableTotal(detail)}
                      cancelled={detail.status === 'CANCELADA'}
                      onChanged={() => void fetchQuotations()}
                    />
                  </TabsContent>
                  <TabsContent value="entregas" className="mt-0">
                    <DeliveriesPanel
                      quotationId={detail.id}
                      kind={detail.kind === 'MAQUILA' ? 'MAQUILA' : 'MUEBLE'}
                      cancelled={detail.status === 'CANCELADA'}
                      refreshKey={`${detail.rev}|${billableTotal(detail)}`}
                      orderStatus={detail.status}
                      onMarkDelivered={
                        statusOptions(detail).includes('ENTREGADA')
                          ? () => void onUpdateStatus(detail, 'ENTREGADA')
                          : undefined
                      }
                      onChanged={() => void fetchQuotations()}
                    />
                  </TabsContent>
                  <TabsContent value="consumo" className="mt-0">
                    <ConsumptionPanel
                      quotationId={detail.id}
                      cancelled={detail.status === 'CANCELADA'}
                    />
                  </TabsContent>
                  <TabsContent value="posventa" className="mt-0">
                    <CasesPanel
                      quotationId={detail.id}
                      refreshKey={`${detail.rev}|${billableTotal(detail)}`}
                      onChanged={() => void fetchQuotations()}
                    />
                  </TabsContent>
                  <TabsContent value="historial" className="mt-0">
                    {renderHistoryContent(detail)}
                  </TabsContent>
                </Tabs>
              ) : (
                <div className="space-y-4">
                  {renderSummaryContent(detail)}
                  {statusLogs.length > 0 && (
                    <details className="rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs">
                      <summary className="cursor-pointer font-semibold text-stone-700">
                        Historial de estados ({statusLogs.length})
                      </summary>
                      <div className="mt-3">{renderHistoryContent(detail)}</div>
                    </details>
                  )}
                </div>
              )}
            </div>

            <DialogFooter className="shrink-0 flex-col sm:flex-row gap-2 sm:justify-between sm:items-center border-t border-stone-100 pt-3">
              <Button variant="ghost" size="sm" onClick={onClose} className="text-stone-500">
                Cerrar
              </Button>
              <div className="flex flex-wrap gap-2 justify-end">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    openCreateTask({
                      quotationId: detail.id,
                      clientId: detail.clientId,
                    })
                  }
                  className="border-amber-200 text-amber-800 hover:bg-amber-50"
                >
                  + Tarea
                </Button>
                {detail.clientId && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenWhatsApp(detail)}
                    className="border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                  >
                    <MessageCircle className="w-4 h-4" aria-hidden />
                    WhatsApp
                  </Button>
                )}
                {((detail.kind === 'MAQUILA' && detail.maquilaPieces.length > 0) ||
                  (detail.kind !== 'MAQUILA' && detail.items.length > 0)) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenCutPlan(detail)}
                    className="border-stone-200"
                  >
                    <Layers className="w-4 h-4 text-amber-600" aria-hidden />
                    Plan y compras
                  </Button>
                )}

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="border-stone-200 gap-1.5">
                      <FileText className="w-4 h-4 text-amber-600" aria-hidden />
                      Exportar / Imprimir
                      <ChevronDown className="w-3.5 h-3.5 opacity-60" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem
                      disabled={isDiscountApprovalBlocked(detail)}
                      onSelect={() => openPdf(detail.id, true)}
                    >
                      <FileText className="text-amber-600" aria-hidden />
                      PDF con precios
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={isDiscountApprovalBlocked(detail)}
                      onSelect={() => openPdf(detail.id, false)}
                    >
                      <FileText className="text-stone-400" aria-hidden />
                      {detail.kind === 'MAQUILA'
                        ? detail.maquilaPieces.length > 0
                          ? 'Listado de piezas (PDF)'
                          : 'Hoja de corte (sin precios)'
                        : 'PDF sin precios'}
                    </DropdownMenuItem>
                    {detail.kind === 'MAQUILA' && detail.maquilaPieces.length > 0 && (
                      <>
                        <DropdownMenuItem onSelect={() => openCutPlanPdf(detail.id)}>
                          <Scissors className="text-amber-600" aria-hidden />
                          Planos de corte (PDF)
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openPiecesCsv(detail.id)}>
                          <FileSpreadsheet className="text-emerald-600" aria-hidden />
                          Piezas (CSV)
                        </DropdownMenuItem>
                      </>
                    )}
                    {detail.kind !== 'MAQUILA' && (
                      <>
                        <DropdownMenuItem onSelect={() => openExcel(detail.id)}>
                          <FileSpreadsheet className="text-emerald-600" aria-hidden />
                          Excel producción
                        </DropdownMenuItem>
                        {detail.items.length > 0 && (
                          <DropdownMenuItem onSelect={() => openCutPlanPdf(detail.id)}>
                            <Scissors className="text-amber-600" aria-hidden />
                            PDF taller (planos y compras)
                          </DropdownMenuItem>
                        )}
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => window.print()}>
                      <Printer aria-hidden />
                      Imprimir
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                {!detail.orderCode ? (
                  <Button
                    size="sm"
                    disabled={!!conversionProblem(detail) || isQuoteExpired(detail) || isDiscountApprovalBlocked(detail) || orderingId === detail.id}
                    title={
                      discountBlockMessage(detail) ??
                      (isQuoteExpired(detail)
                        ? 'Cotización vencida: renueva su vigencia antes de convertirla en pedido'
                        : conversionProblem(detail) ?? 'Convertir cotización en pedido')
                    }
                    onClick={() => void onGenerateOrder(detail)}
                    className="bg-emerald-700 text-white hover:bg-emerald-800"
                  >
                    {orderingId === detail.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                    ) : (
                      <PackageCheck className="w-4 h-4" aria-hidden />
                    )}
                    Convertir en pedido
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    onClick={() => openPdf(detail.id, true)}
                    className="bg-brand-600 text-white hover:bg-brand-700"
                  >
                    <FileText className="w-4 h-4" aria-hidden />
                    PDF con precios
                  </Button>
                )}
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
