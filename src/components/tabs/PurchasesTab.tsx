'use client';

/* ============================================================
 * PurchasesTab — Compras a proveedor y gestión de proveedores (solo ADMIN)
 * Folios CMP-YYYY-NNNN, estimado vs costo real recibido y vínculo a pedidos.
 * ============================================================ */

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Ban,
  Building2,
  Calendar,
  CheckCircle2,
  Loader2,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { money } from '@/lib/format';
import { todayIsoDate } from '@/lib/tasks';
import {
  PURCHASE_ITEM_KINDS,
  PURCHASE_ITEM_KIND_LABELS,
  PURCHASE_STATUSES,
  PURCHASE_STATUS_LABELS,
  type PurchaseDTO,
  type PurchaseItemKind,
  type PurchaseStatus,
  type SupplierDTO,
} from '@/lib/purchases';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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

const STATUS_BADGE_CLS: Record<PurchaseStatus, string> = {
  ORDENADA: 'border-amber-200 bg-amber-50 text-amber-800',
  RECIBIDA: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  CANCELADA: 'border-stone-200 bg-stone-100 text-stone-600',
};

interface DraftItem {
  kind: PurchaseItemKind;
  materialId: string;
  hardwareId: string;
  description: string;
  unit: string;
  estimatedQty: string;
  estimatedUnitCost: string;
}

const emptyItem = (): DraftItem => ({
  kind: 'TABLERO',
  materialId: '',
  hardwareId: '',
  description: '',
  unit: 'Hoja',
  estimatedQty: '1',
  estimatedUnitCost: '0',
});

export default function PurchasesTab({ onNavigate }: TabProps) {
  const catalog = useAppStore((s) => s.catalog);
  const quotations = useAppStore((s) => s.quotations);
  const orders = useMemo(
    () => quotations.filter((q) => q.orderCode && q.status !== 'CANCELADA'),
    [quotations]
  );

  const [view, setView] = useState<'compras' | 'proveedores'>('compras');
  const [purchases, setPurchases] = useState<PurchaseDTO[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);

  const [statusFilter, setStatusFilter] = useState<'ALL' | PurchaseStatus>('ALL');
  const [search, setSearch] = useState('');

  // Supplier dialog
  const [supplierDialogOpen, setSupplierDialogOpen] = useState(false);
  const [supName, setSupName] = useState('');
  const [supContact, setSupContact] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supNotes, setSupNotes] = useState('');
  const [savingSupplier, setSavingSupplier] = useState(false);

  // Purchase create dialog
  const [purchaseDialogOpen, setPurchaseDialogOpen] = useState(false);
  const [pSupplierId, setPSupplierId] = useState('');
  const [pQuotationId, setPQuotationId] = useState('NONE');
  const [pOrderedDate, setPOrderedDate] = useState(todayIsoDate());
  const [pExpectedDate, setPExpectedDate] = useState('');
  const [pNotes, setPNotes] = useState('');
  const [pItems, setPItems] = useState<DraftItem[]>([emptyItem()]);
  const [savingPurchase, setSavingPurchase] = useState(false);

  // Receive dialog
  const [receiving, setReceiving] = useState<PurchaseDTO | null>(null);
  const [recvDate, setRecvDate] = useState(todayIsoDate());
  const [recvInvoice, setRecvInvoice] = useState('');
  const [recvNotes, setRecvNotes] = useState('');
  const [recvItems, setRecvItems] = useState<{ id: string; receivedQty: string; actualUnitCost: string }[]>([]);
  const [savingReceive, setSavingReceive] = useState(false);

  // Cancel confirmation
  const [cancelTarget, setCancelTarget] = useState<PurchaseDTO | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetch('/api/purchases', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/purchases/suppliers', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([pData, sData]) => {
        if (!alive) return;
        if (Array.isArray(pData?.purchases)) setPurchases(pData.purchases);
        if (Array.isArray(sData?.suppliers)) setSuppliers(sData.suppliers);
      })
      .catch(() => {
        if (alive) toast.error('No se pudieron cargar las compras');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const refresh = () => setReloadTick((t) => t + 1);

  const activeSuppliers = useMemo(() => suppliers.filter((s) => s.active), [suppliers]);

  const filteredPurchases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return purchases.filter((p) => {
      if (statusFilter !== 'ALL' && p.status !== statusFilter) return false;
      if (!q) return true;
      return [p.folio, p.supplierName, p.quotationOrderCode, p.quotationFolio, p.invoiceNumber]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [purchases, statusFilter, search]);

  const kpis = useMemo(() => {
    const openCount = purchases.filter((p) => p.status === 'ORDENADA').length;
    const received = purchases.filter((p) => p.status === 'RECIBIDA');
    const estTotal = received.reduce((s, p) => s + p.estimatedTotal, 0);
    const actTotal = received.reduce((s, p) => s + (p.actualTotal ?? p.estimatedTotal), 0);
    const diff = actTotal - estTotal;
    const diffPct = estTotal > 0 ? (diff / estTotal) * 100 : 0;
    return { openCount, receivedCount: received.length, estTotal, actTotal, diff, diffPct };
  }, [purchases]);

  const draftEstimatedTotal = useMemo(
    () =>
      pItems.reduce((sum, it) => {
        const q = Number(it.estimatedQty);
        const c = Number(it.estimatedUnitCost);
        return sum + (Number.isFinite(q) && Number.isFinite(c) ? q * c : 0);
      }, 0),
    [pItems]
  );

  const receiveActualPreview = useMemo(
    () =>
      recvItems.reduce((sum, it) => {
        const q = Number(it.receivedQty);
        const c = Number(it.actualUnitCost);
        return sum + (Number.isFinite(q) && Number.isFinite(c) ? q * c : 0);
      }, 0),
    [recvItems]
  );

  const openNewPurchase = () => {
    setPSupplierId(activeSuppliers[0]?.id ?? '');
    setPQuotationId('NONE');
    setPOrderedDate(todayIsoDate());
    setPExpectedDate('');
    setPNotes('');
    setPItems([emptyItem()]);
    setPurchaseDialogOpen(true);
  };

  const openReceive = (p: PurchaseDTO) => {
    setReceiving(p);
    setRecvDate(todayIsoDate());
    setRecvInvoice(p.invoiceNumber ?? '');
    setRecvNotes(p.notes ?? '');
    setRecvItems(
      p.items.map((it) => ({
        id: it.id,
        receivedQty: String(it.receivedQty ?? it.estimatedQty),
        actualUnitCost: String(it.actualUnitCost ?? it.estimatedUnitCost),
      }))
    );
  };

  const pickCatalogItem = (idx: number, val: string) => {
    if (!catalog) return;
    if (val === 'MANUAL') {
      setPItems((prev) =>
        prev.map((it, i) => (i === idx ? { ...it, materialId: '', hardwareId: '' } : it))
      );
      return;
    }
    if (val.startsWith('mat:')) {
      const id = val.slice(4);
      const m = catalog.materials.find((x) => x.id === id);
      if (!m) return;
      const isCubierta = m.type === 'CUBIERTA';
      setPItems((prev) =>
        prev.map((it, i) =>
          i === idx
            ? {
                ...it,
                kind: isCubierta ? 'CUBIERTA' : 'TABLERO',
                materialId: m.id,
                hardwareId: '',
                description: m.name,
                unit: isCubierta ? 'ml' : 'Hoja',
                estimatedUnitCost: String(isCubierta ? (m.costPerMl ?? 0) : (m.sheetCost ?? 0)),
              }
            : it
        )
      );
    } else if (val.startsWith('hw:')) {
      const id = val.slice(3);
      const h = catalog.hardware.find((x) => x.id === id);
      if (!h) return;
      setPItems((prev) =>
        prev.map((it, i) =>
          i === idx
            ? {
                ...it,
                kind: 'HERRAJE',
                materialId: '',
                hardwareId: h.id,
                description: h.name,
                unit: h.unit || 'Pieza',
                estimatedUnitCost: String(h.unitCost),
              }
            : it
        )
      );
    }
  };

  async function submitSupplier() {
    if (!supName.trim()) {
      toast.error('Escribe el nombre del proveedor');
      return;
    }
    setSavingSupplier(true);
    try {
      const res = await fetch('/api/purchases/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: supName.trim(),
          contactName: supContact.trim() || null,
          phone: supPhone.trim() || null,
          email: supEmail.trim() || null,
          notes: supNotes.trim() || null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo crear el proveedor');
      toast.success(`Proveedor "${data.supplier.name}" registrado`);
      setSupplierDialogOpen(false);
      setSupName('');
      setSupContact('');
      setSupPhone('');
      setSupEmail('');
      setSupNotes('');
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al crear proveedor');
    } finally {
      setSavingSupplier(false);
    }
  }

  async function toggleSupplierActive(s: SupplierDTO) {
    try {
      const res = await fetch(`/api/purchases/suppliers/${s.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !s.active }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Error al actualizar proveedor');
      toast.success(`${s.name}: ${!s.active ? 'activado' : 'desactivado'}`);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al actualizar proveedor');
    }
  }

  async function submitPurchase() {
    if (!pSupplierId) {
      toast.error('Selecciona un proveedor');
      return;
    }
    setSavingPurchase(true);
    try {
      const res = await fetch('/api/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: pSupplierId,
          quotationId: pQuotationId === 'NONE' ? null : pQuotationId,
          orderedDate: pOrderedDate,
          expectedDate: pExpectedDate || null,
          notes: pNotes.trim() || null,
          items: pItems.map((it) => ({
            kind: it.kind,
            materialId: it.materialId || null,
            hardwareId: it.hardwareId || null,
            description: it.description.trim(),
            unit: it.unit.trim() || 'Pieza',
            estimatedQty: Number(it.estimatedQty),
            estimatedUnitCost: Number(it.estimatedUnitCost),
          })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo emitir la orden de compra');
      toast.success(`Orden ${data.purchase.folio} emitida`);
      setPurchaseDialogOpen(false);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al emitir la orden');
    } finally {
      setSavingPurchase(false);
    }
  }

  async function submitReceive() {
    if (!receiving) return;
    setSavingReceive(true);
    try {
      const res = await fetch(`/api/purchases/${receiving.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'RECIBIDA',
          receivedDate: recvDate,
          invoiceNumber: recvInvoice.trim() || null,
          notes: recvNotes.trim() || null,
          items: recvItems.map((it) => ({
            id: it.id,
            receivedQty: Number(it.receivedQty),
            actualUnitCost: Number(it.actualUnitCost),
          })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo registrar la recepción');
      toast.success(`Compra ${receiving.folio} marcada como recibida`);
      setReceiving(null);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al recibir la compra');
    } finally {
      setSavingReceive(false);
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      const res = await fetch(`/api/purchases/${cancelTarget.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'CANCELADA' }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo cancelar la compra');
      toast.success(`Orden ${cancelTarget.folio} cancelada`);
      setCancelTarget(null);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al cancelar la compra');
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-stone-900 flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-teal-700" aria-hidden />
            Compras a proveedor
          </h2>
          <p className="text-xs text-stone-500">
            Órdenes de compra de tableros, cubiertas, cintillas y herrajes con comparación estimado vs real.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={refresh} className="bg-white h-8">
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
          <Button variant="outline" size="sm" onClick={() => setSupplierDialogOpen(true)} className="bg-white h-8">
            <Building2 className="h-3.5 w-3.5" />
            Nuevo proveedor
          </Button>
          <Button
            size="sm"
            onClick={openNewPurchase}
            disabled={activeSuppliers.length === 0}
            className="bg-teal-700 hover:bg-teal-800 text-white h-8"
          >
            <Plus className="h-3.5 w-3.5" />
            Nueva orden
          </Button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid gap-3 sm:grid-cols-4">
        <Card>
          <CardContent className="p-3.5">
            <p className="text-[11px] uppercase tracking-wide text-stone-500">Órdenes abiertas</p>
            <p className="text-2xl font-bold tabular-nums text-amber-700">{kpis.openCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <p className="text-[11px] uppercase tracking-wide text-stone-500">Recibidas</p>
            <p className="text-2xl font-bold tabular-nums text-emerald-700">{kpis.receivedCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <p className="text-[11px] uppercase tracking-wide text-stone-500">Estimado vs Real</p>
            <p className="text-sm font-bold tabular-nums text-stone-900 mt-1">
              {money(kpis.estTotal)} → {money(kpis.actTotal)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <p className="text-[11px] uppercase tracking-wide text-stone-500">Desviación neta</p>
            <p
              className={cn(
                'text-xl font-bold tabular-nums',
                kpis.diff > 0 ? 'text-rose-600' : kpis.diff < 0 ? 'text-emerald-700' : 'text-stone-700'
              )}
            >
              {kpis.diff > 0 ? '+' : ''}
              {money(kpis.diff)}{' '}
              <span className="text-xs font-medium">({kpis.diffPct.toFixed(1)}%)</span>
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Sub-pestañas */}
      <div role="tablist" className="flex gap-1 rounded-lg bg-stone-100 p-1 w-fit">
        <button
          role="tab"
          aria-selected={view === 'compras'}
          onClick={() => setView('compras')}
          className={cn(
            'px-4 py-1.5 text-sm font-medium rounded-md transition-colors',
            view === 'compras' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
          )}
        >
          Órdenes ({purchases.length})
        </button>
        <button
          role="tab"
          aria-selected={view === 'proveedores'}
          onClick={() => setView('proveedores')}
          className={cn(
            'px-4 py-1.5 text-sm font-medium rounded-md transition-colors',
            view === 'proveedores' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
          )}
        >
          Proveedores ({suppliers.length})
        </button>
      </div>

      {view === 'compras' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar folio CMP-, proveedor, pedido o factura…"
                className="pl-8 bg-white h-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}>
              <SelectTrigger className="w-[170px] bg-white h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todos los estados</SelectItem>
                {PURCHASE_STATUSES.map((st) => (
                  <SelectItem key={st} value={st}>
                    {PURCHASE_STATUS_LABELS[st]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="rounded-xl border border-stone-200 bg-white overflow-x-auto">
            <Table>
              <TableHeader className="bg-stone-50">
                <TableRow>
                  <TableHead>Folio</TableHead>
                  <TableHead>Proveedor</TableHead>
                  <TableHead>Pedido</TableHead>
                  <TableHead>Fechas</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Estimado</TableHead>
                  <TableHead className="text-right">Real</TableHead>
                  <TableHead className="text-right">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading && purchases.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-10 text-center text-stone-500">
                      <Loader2 className="h-5 w-5 animate-spin mx-auto mb-1 text-teal-700" />
                      Cargando compras…
                    </TableCell>
                  </TableRow>
                ) : filteredPurchases.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-10 text-center text-stone-500 text-sm">
                      {activeSuppliers.length === 0
                        ? 'Primero registra un proveedor para emitir órdenes de compra.'
                        : 'Sin órdenes de compra para mostrar.'}
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredPurchases.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-mono text-xs font-semibold text-stone-900">
                        {p.folio}
                        {p.invoiceNumber && (
                          <span className="block font-sans font-normal text-[11px] text-stone-400">
                            Fact. {p.invoiceNumber}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="font-medium text-sm">{p.supplierName}</span>
                        <span className="block text-[11px] text-stone-400">
                          {p.items.length} partida(s)
                        </span>
                      </TableCell>
                      <TableCell className="text-xs">
                        {p.quotationOrderCode ? (
                          <button
                            type="button"
                            onClick={() => onNavigate?.('cotizaciones', { cot: p.quotationOrderCode! })}
                            className="font-semibold text-brand-700 hover:underline"
                          >
                            {p.quotationOrderCode}
                          </button>
                        ) : (
                          <span className="text-stone-400">Stock / general</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-stone-600 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3 text-stone-400" />
                          {p.orderedDate}
                        </span>
                        {p.status === 'RECIBIDA' && p.receivedDate && (
                          <span className="block text-[11px] text-emerald-700">
                            Recibida: {p.receivedDate}
                          </span>
                        )}
                        {p.status === 'ORDENADA' && p.expectedDate && (
                          <span className="block text-[11px] text-amber-700">
                            Entrega est.: {p.expectedDate}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={cn('text-xs', STATUS_BADGE_CLS[p.status])}>
                          {PURCHASE_STATUS_LABELS[p.status]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {money(p.estimatedTotal)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {p.actualTotal !== null ? (
                          <>
                            <span className="font-semibold">{money(p.actualTotal)}</span>
                            {p.variance !== null && p.variance !== 0 && (
                              <span
                                className={cn(
                                  'block text-[11px] font-medium',
                                  p.variance > 0 ? 'text-rose-600' : 'text-emerald-700'
                                )}
                              >
                                {p.variance > 0 ? '+' : ''}
                                {money(p.variance)}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {p.status === 'ORDENADA' ? (
                          <div className="inline-flex gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openReceive(p)}
                              className="h-7 text-xs border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                            >
                              <PackageCheck className="h-3.5 w-3.5" />
                              Recibir
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setCancelTarget(p)}
                              className="h-7 px-2 text-rose-600 hover:bg-rose-50"
                              aria-label={`Cancelar ${p.folio}`}
                            >
                              <Ban className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-stone-400">
                            {p.status === 'RECIBIDA' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                            Cerrada
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-stone-200 bg-white overflow-x-auto">
          <Table>
            <TableHeader className="bg-stone-50">
              <TableRow>
                <TableHead>Proveedor</TableHead>
                <TableHead>Contacto</TableHead>
                <TableHead>Teléfono / Correo</TableHead>
                <TableHead className="text-center">Órdenes</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="text-right">Acción</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {suppliers.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-stone-500 text-sm">
                    Aún no hay proveedores registrados.
                  </TableCell>
                </TableRow>
              ) : (
                suppliers.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-medium text-sm">{s.name}</TableCell>
                    <TableCell className="text-xs text-stone-600">{s.contactName ?? '—'}</TableCell>
                    <TableCell className="text-xs text-stone-600">
                      {[s.phone, s.email].filter(Boolean).join(' · ') || '—'}
                    </TableCell>
                    <TableCell className="text-center tabular-nums text-xs">{s.purchasesCount}</TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          s.active
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-stone-200 bg-stone-100 text-stone-500'
                        }
                      >
                        {s.active ? 'Activo' : 'Inactivo'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void toggleSupplierActive(s)}>
                        {s.active ? 'Desactivar' : 'Activar'}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Dialog: Nuevo Proveedor */}
      <Dialog open={supplierDialogOpen} onOpenChange={setSupplierDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Nuevo proveedor</DialogTitle>
            <DialogDescription>Registra un proveedor de tableros, cubiertas, cintillas o herrajes.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="sup-name">Nombre / razón social *</Label>
              <Input id="sup-name" value={supName} onChange={(e) => setSupName(e.target.value)} placeholder="Ej. Maderas del Pacífico" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="sup-contact">Contacto</Label>
                <Input id="sup-contact" value={supContact} onChange={(e) => setSupContact(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sup-phone">Teléfono</Label>
                <Input id="sup-phone" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="sup-email">Correo</Label>
              <Input id="sup-email" type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sup-notes">Notas</Label>
              <Textarea id="sup-notes" rows={2} value={supNotes} onChange={(e) => setSupNotes(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSupplierDialogOpen(false)}>Cancelar</Button>
            <Button onClick={() => void submitSupplier()} disabled={savingSupplier} className="bg-teal-700 hover:bg-teal-800 text-white">
              {savingSupplier && <Loader2 className="h-4 w-4 animate-spin" />}
              Guardar proveedor
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Nueva Orden de Compra */}
      <Dialog open={purchaseDialogOpen} onOpenChange={setPurchaseDialogOpen}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Nueva orden de compra</DialogTitle>
            <DialogDescription>Se asignará un folio consecutivo CMP-YYYY-NNNN automáticamente.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Proveedor *</Label>
                <Select value={pSupplierId} onValueChange={setPSupplierId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecciona proveedor" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeSuppliers.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Pedido vinculado (opcional)</Label>
                <Select value={pQuotationId} onValueChange={setPQuotationId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">Stock / general</SelectItem>
                    {orders.map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {o.orderCode} · {o.clientName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="p-ordered">Fecha de orden</Label>
                <Input id="p-ordered" type="date" value={pOrderedDate} onChange={(e) => setPOrderedDate(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="p-expected">Entrega estimada</Label>
                <Input id="p-expected" type="date" value={pExpectedDate} onChange={(e) => setPExpectedDate(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Partidas</Label>
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => setPItems((prev) => [...prev, emptyItem()])}>
                  <Plus className="h-3.5 w-3.5" />
                  Agregar partida
                </Button>
              </div>
              <div className="space-y-2">
                {pItems.map((it, idx) => (
                  <div key={idx} className="grid gap-2 sm:grid-cols-12 rounded-lg border border-stone-200 bg-stone-50/60 p-2.5 items-end">
                    <div className="sm:col-span-3 space-y-1">
                      <Label className="text-[11px]">Desde catálogo</Label>
                      <Select
                        value={it.materialId ? `mat:${it.materialId}` : it.hardwareId ? `hw:${it.hardwareId}` : 'MANUAL'}
                        onValueChange={(v) => pickCatalogItem(idx, v)}
                      >
                        <SelectTrigger className="h-8 text-xs bg-white">
                          <SelectValue placeholder="Manual" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="MANUAL">Captura manual</SelectItem>
                          {catalog?.materials.map((m) => (
                            <SelectItem key={m.id} value={`mat:${m.id}`}>{m.name}</SelectItem>
                          ))}
                          {catalog?.hardware.map((h) => (
                            <SelectItem key={h.id} value={`hw:${h.id}`}>{h.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <Label className="text-[11px]">Tipo</Label>
                      <Select
                        value={it.kind}
                        onValueChange={(v) =>
                          setPItems((prev) => prev.map((x, i) => (i === idx ? { ...x, kind: v as PurchaseItemKind } : x)))
                        }
                      >
                        <SelectTrigger className="h-8 text-xs bg-white">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PURCHASE_ITEM_KINDS.map((k) => (
                            <SelectItem key={k} value={k}>{PURCHASE_ITEM_KIND_LABELS[k]}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="sm:col-span-3 space-y-1">
                      <Label className="text-[11px]">Descripción *</Label>
                      <Input
                        className="h-8 text-xs bg-white"
                        value={it.description}
                        onChange={(e) =>
                          setPItems((prev) => prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))
                        }
                      />
                    </div>
                    <div className="sm:col-span-1 space-y-1">
                      <Label className="text-[11px]">Cant.</Label>
                      <Input
                        type="number"
                        min="0.01"
                        step="any"
                        className="h-8 text-xs bg-white"
                        value={it.estimatedQty}
                        onChange={(e) =>
                          setPItems((prev) => prev.map((x, i) => (i === idx ? { ...x, estimatedQty: e.target.value } : x)))
                        }
                      />
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <Label className="text-[11px]">Costo est.</Label>
                      <Input
                        type="number"
                        min="0"
                        step="any"
                        className="h-8 text-xs bg-white"
                        value={it.estimatedUnitCost}
                        onChange={(e) =>
                          setPItems((prev) => prev.map((x, i) => (i === idx ? { ...x, estimatedUnitCost: e.target.value } : x)))
                        }
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-rose-500"
                        disabled={pItems.length === 1}
                        onClick={() => setPItems((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Quitar partida"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-right text-sm font-semibold text-stone-800 tabular-nums">
                Total estimado: {money(draftEstimatedTotal)}
              </p>
            </div>

            <div className="space-y-1">
              <Label htmlFor="p-notes">Notas</Label>
              <Textarea id="p-notes" rows={2} value={pNotes} onChange={(e) => setPNotes(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPurchaseDialogOpen(false)}>Cancelar</Button>
            <Button onClick={() => void submitPurchase()} disabled={savingPurchase} className="bg-teal-700 hover:bg-teal-800 text-white">
              {savingPurchase && <Loader2 className="h-4 w-4 animate-spin" />}
              Emitir orden
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Recibir compra */}
      <Dialog open={!!receiving} onOpenChange={(o) => !o && setReceiving(null)}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Registrar recepción · {receiving?.folio}</DialogTitle>
            <DialogDescription>
              Ajusta las cantidades y costos unitarios reales facturados por {receiving?.supplierName}.
            </DialogDescription>
          </DialogHeader>
          {receiving && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="r-date">Fecha real de recepción</Label>
                  <Input id="r-date" type="date" value={recvDate} onChange={(e) => setRecvDate(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="r-invoice">Folio factura / remisión</Label>
                  <Input id="r-invoice" value={recvInvoice} onChange={(e) => setRecvInvoice(e.target.value)} placeholder="Ej. FAC-4581" />
                </div>
              </div>

              <div className="rounded-lg border border-stone-200 overflow-x-auto">
                <Table className="text-xs">
                  <TableHeader className="bg-stone-50">
                    <TableRow>
                      <TableHead>Partida</TableHead>
                      <TableHead className="text-right">Est.</TableHead>
                      <TableHead className="w-24 text-right">Cant. real</TableHead>
                      <TableHead className="w-28 text-right">Costo real</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {receiving.items.map((it) => {
                      const draft = recvItems.find((r) => r.id === it.id);
                      return (
                        <TableRow key={it.id}>
                          <TableCell className="font-medium">{it.description}</TableCell>
                          <TableCell className="text-right tabular-nums text-stone-500">
                            {it.estimatedQty} × {money(it.estimatedUnitCost)}
                          </TableCell>
                          <TableCell>
                            <Input
                              type="number"
                              min="0"
                              step="any"
                              className="h-7 text-right text-xs"
                              value={draft?.receivedQty ?? ''}
                              onChange={(e) =>
                                setRecvItems((prev) =>
                                  prev.map((r) => (r.id === it.id ? { ...r, receivedQty: e.target.value } : r))
                                )
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              type="number"
                              min="0"
                              step="any"
                              className="h-7 text-right text-xs"
                              value={draft?.actualUnitCost ?? ''}
                              onChange={(e) =>
                                setRecvItems((prev) =>
                                  prev.map((r) => (r.id === it.id ? { ...r, actualUnitCost: e.target.value } : r))
                                )
                              }
                            />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                <span>Estimado: <strong>{money(receiving.estimatedTotal)}</strong></span>
                <span>Real: <strong>{money(receiveActualPreview)}</strong></span>
                <span
                  className={cn(
                    'font-semibold',
                    receiveActualPreview - receiving.estimatedTotal > 0 ? 'text-rose-600' : 'text-emerald-700'
                  )}
                >
                  Desviación: {receiveActualPreview - receiving.estimatedTotal > 0 ? '+' : ''}
                  {money(receiveActualPreview - receiving.estimatedTotal)}
                </span>
              </div>

              <div className="space-y-1">
                <Label htmlFor="r-notes">Notas de recepción</Label>
                <Textarea id="r-notes" rows={2} value={recvNotes} onChange={(e) => setRecvNotes(e.target.value)} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReceiving(null)}>Cancelar</Button>
            <Button onClick={() => void submitReceive()} disabled={savingReceive} className="bg-emerald-700 hover:bg-emerald-800 text-white">
              {savingReceive && <Loader2 className="h-4 w-4 animate-spin" />}
              Confirmar recepción
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!cancelTarget} onOpenChange={(o) => !o && setCancelTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cancelar {cancelTarget?.folio}?</AlertDialogTitle>
            <AlertDialogDescription>
              La orden quedará marcada como cancelada y ya no podrá editarse ni recibirse.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>Volver</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelling}
              onClick={(e) => {
                e.preventDefault();
                void confirmCancel();
              }}
              className="bg-rose-600 hover:bg-rose-700 text-white"
            >
              Cancelar orden
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
