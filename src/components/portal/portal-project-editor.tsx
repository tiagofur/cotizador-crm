'use client';

/* Cotizador del portal: catálogo con precios de lista, carrito, acabado, cubierta,
   ajuste de precio para su cliente y totales en vivo (lista / fábrica / cliente). */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DistributorCatalogDTO, DistributorFurnitureDTO, DistributorProjectDTO, EndCustomerDTO } from '@/lib/distributors';
import { computeDistributorTotals, MARKUP_MAX, MARKUP_MIN } from '@/lib/distributors';
import { money, num } from '@/lib/format';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Calculator,
  Loader2,
  Minus,
  Plus,
  Save,
  Search,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ALL, LineChips, useLineCategoryFilter } from '@/components/furniture/furniture-filters';

interface Props {
  catalog: DistributorCatalogDTO;
  customers: EndCustomerDTO[];
  editing: DistributorProjectDTO | null;
  onSaved: () => Promise<void> | void;
  onCancel: () => void;
  onRefreshCustomers: () => Promise<void>;
}

interface CartLine {
  furnitureId: string;
  qty: number;
}

function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export default function PortalProjectEditor({ catalog, customers, editing, onSaved, onCancel, onRefreshCustomers }: Props) {
  const activeCustomers = customers.filter((c) => c.active);
  const [endCustomerId, setEndCustomerId] = useState<string>('none');
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [finish, setFinish] = useState(catalog.finishes[0]?.id ?? 'BLANCO');
  const [countertopId, setCountertopId] = useState<string>('none');
  const [overrideStr, setOverrideStr] = useState('');
  const [markupStr, setMarkupStr] = useState('0');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const hydratedId = useRef<string | null>(null);

  /* Hidrata el formulario al editar */
  useEffect(() => {
    if (!editing || hydratedId.current === editing.id) return;
    hydratedId.current = editing.id;
    setEndCustomerId(editing.endCustomer?.id ?? 'none');
    setTitle(editing.title ?? '');
    setNotes(editing.notes ?? '');
    setFinish(editing.finish);
    setCountertopId(editing.countertop?.id ?? 'none');
    setOverrideStr('');
    setMarkupStr(String(Math.round(editing.customerMarkup * 1000) / 10));
    setCart(editing.items.map((it) => ({ furnitureId: it.furnitureId!, qty: it.qty })));
  }, [editing]);

  const furnitureById = useMemo(() => {
    const map: Record<string, DistributorFurnitureDTO> = {};
    for (const f of catalog.furniture) map[f.id] = f;
    return map;
  }, [catalog]);

  const { lineId, setLineId, category, setCategory, categories, counts, matches } =
    useLineCategoryFilter(catalog.furniture);

  const filtered = useMemo(() => {
    const q = norm(search.trim());
    return catalog.furniture.filter((f) => {
      if (!matches(f)) return false;
      if (!q) return true;
      return norm(f.code).includes(q) || norm(f.name).includes(q);
    });
  }, [catalog, search, matches]);

  const markup = useMemo(() => {
    const v = Number(markupStr.replace(',', '.'));
    return Number.isFinite(v) ? Math.min(MARKUP_MAX, Math.max(MARKUP_MIN, v / 100)) : 0;
  }, [markupStr]);

  const countertop = countertopId !== 'none' ? (catalog.countertops.find((c) => c.id === countertopId) ?? null) : null;

  const totals = useMemo(() => {
    const parsedOverride = Number(overrideStr);
    return computeDistributorTotals({
      items: cart
        .filter((c) => furnitureById[c.furnitureId])
        .map((c) => ({ furniture: furnitureById[c.furnitureId], qty: c.qty })),
      finish,
      countertop,
      countertopMlOverride: overrideStr.trim() !== '' && Number.isFinite(parsedOverride) && parsedOverride > 0 ? parsedOverride : null,
      countertopMultipleM: catalog.countertopMultipleM,
      discount: catalog.distributor.discount,
      markup,
      ivaRate: catalog.ivaRate,
    });
  }, [cart, furnitureById, finish, countertop, overrideStr, markup, catalog]);

  const canSave = cart.length > 0 && (endCustomerId !== 'none' || newCustomerName.trim().length > 0) && !saving;

  /* ----- carrito ----- */
  function addToCart(id: string) {
    setCart((prev) => (prev.some((c) => c.furnitureId === id) ? prev : [...prev, { furnitureId: id, qty: 1 }]));
  }
  function changeQty(id: string, delta: number) {
    setCart((prev) => prev.map((c) => (c.furnitureId === id ? { ...c, qty: c.qty + delta } : c)).filter((c) => c.qty > 0));
  }

  /* Cliente que se usará en el proyecto; `created` marca al recién dado de alta para
     eliminarlo si el proyecto no llega a guardarse. */
  async function resolveCustomer(): Promise<{ id: string; created: boolean } | null> {
    if (endCustomerId !== 'none') return { id: endCustomerId, created: false };
    const res = await fetch('/api/portal/distributor/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newCustomerName.trim(), phone: newCustomerPhone.trim() || null }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error ?? 'No se pudo crear el cliente');
      return null;
    }
    await onRefreshCustomers();
    return { id: data.id as string, created: true };
  }

  /* Si el cliente se creó para este proyecto y el guardado falló, se elimina para no
     dejarlo huérfano (el servidor solo lo borra si no le quedan proyectos). */
  async function discardCreatedCustomer(id: string | null) {
    if (!id) return;
    try {
      await fetch(`/api/portal/distributor/customers/${id}`, { method: 'DELETE' });
      await onRefreshCustomers();
    } catch {
      // La limpieza es lo mejor posible; el error original del proyecto se muestra igual
    }
  }

  async function handleSave() {
    if (!canSave) return;
    setSaving(true);
    let createdId: string | null = null;
    try {
      const customer = await resolveCustomer();
      if (!customer) return;
      createdId = customer.created ? customer.id : null;
      const parsedOverride = Number(overrideStr);
      const payload = {
        endCustomerId: customer.id,
        title: title.trim() || null,
        notes: notes.trim() || null,
        finish,
        countertopMaterialId: countertop ? countertop.id : null,
        countertopMlOverride:
          overrideStr.trim() !== '' && Number.isFinite(parsedOverride) && parsedOverride > 0 ? parsedOverride : null,
        customerMarkup: markup,
        items: cart.map((c) => ({ furnitureId: c.furnitureId, qty: c.qty })),
      };
      const res = await fetch(
        editing ? `/api/portal/distributor/projects/${editing.id}` : '/api/portal/distributor/projects',
        { method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
      );
      const data = await res.json();
      if (!res.ok) {
        await discardCreatedCustomer(createdId);
        toast.error(data.error ?? 'No se pudo guardar el proyecto');
        return;
      }
      toast.success(editing ? `Proyecto ${data.folio} actualizado` : `Proyecto ${data.folio} creado`);
      await onSaved();
    } catch {
      await discardCreatedCustomer(createdId);
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-5">
      {/* Catálogo */}
      <Card className="lg:col-span-3 min-w-0">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Catálogo de muebles</CardTitle>
          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400 pointer-events-none" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por código o nombre…" className="pl-8 h-9 bg-white border-stone-200" aria-label="Buscar muebles" />
            </div>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger size="sm" className="w-full sm:w-[180px] bg-white border-stone-200 h-9" aria-label="Filtrar por categoría">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Todas las categorías</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c} value={c}>{c}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <LineChips
            lines={catalog.lines}
            lineId={lineId}
            onChange={setLineId}
            counts={counts}
            total={catalog.furniture.length}
          />
        </CardHeader>
        <CardContent className="max-h-[62vh] overflow-y-auto">
          <div className="grid gap-2 sm:grid-cols-2">
            {filtered.map((f) => {
              const price = f.listPrice[finish] ?? 0;
              const inCart = cart.some((c) => c.furnitureId === f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => addToCart(f.id)}
                  disabled={price <= 0}
                  className={cn(
                    'flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                    inCart ? 'border-brand-300 bg-brand-50/40' : 'border-stone-200 bg-white hover:border-amber-300 hover:bg-amber-50/40',
                    price <= 0 && 'opacity-50 cursor-not-allowed'
                  )}
                >
                  <span className="text-sm font-medium leading-tight line-clamp-1">{f.name}</span>
                  <span className="font-mono text-[11px] text-stone-500">{f.code} · {f.category}</span>
                  <span className="text-sm font-semibold tabular-nums text-stone-800">
                    {price > 0 ? money(price) : 'sin precio'}
                    {f.appliesCountertop && <span className="ml-1 text-[10px] text-amber-700">· cubierta</span>}
                  </span>
                </button>
              );
            })}
            {filtered.length === 0 && <p className="text-sm text-stone-500 col-span-2 py-8 text-center">Sin resultados.</p>}
          </div>
        </CardContent>
      </Card>

      {/* Configuración y resumen */}
      <div className="lg:col-span-2 space-y-4 min-w-0">
        <Card className="min-w-0">
          <CardContent className="space-y-3 p-4">
            <div className="space-y-1.5">
              <Label htmlFor="p-customer">Cliente final *</Label>
              <Select value={endCustomerId} onValueChange={setEndCustomerId}>
                <SelectTrigger id="p-customer" className="w-full bg-white" aria-label="Cliente final">
                  <SelectValue placeholder="Elige un cliente o captura uno nuevo" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">+ Cliente nuevo</SelectItem>
                  {activeCustomers.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {endCustomerId === 'none' && (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor="p-new-name">Nombre *</Label>
                  <Input id="p-new-name" value={newCustomerName} onChange={(e) => setNewCustomerName(e.target.value)} placeholder="Cliente final" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="p-new-phone">Teléfono</Label>
                  <Input id="p-new-phone" type="tel" value={newCustomerPhone} onChange={(e) => setNewCustomerPhone(e.target.value)} placeholder="322 000 0000" />
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="p-title">Nombre del proyecto</Label>
              <Input id="p-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ej. Clóset Recámara Principal" className="border-stone-200" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="p-finish">Acabado</Label>
                <Select value={finish} onValueChange={setFinish}>
                  <SelectTrigger id="p-finish" className="w-full bg-white" aria-label="Acabado">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {catalog.finishes.map((f) => (
                      <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="p-countertop">Cubierta</Label>
                <Select value={countertopId} onValueChange={setCountertopId}>
                  <SelectTrigger id="p-countertop" className="w-full bg-white" aria-label="Cubierta">
                    <SelectValue placeholder="Sin cubierta" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin cubierta</SelectItem>
                    {catalog.countertops.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name} · {money(c.pricePerMl)}/m</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {countertop && (
              <div className="space-y-1.5">
                <Label htmlFor="p-ml">Metros de cubierta (vacío = automático)</Label>
                <Input id="p-ml" inputMode="decimal" value={overrideStr} onChange={(e) => setOverrideStr(e.target.value)} placeholder={`${num(totals.countertopMl, 2)} m`} className="border-stone-200 sm:max-w-32" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="p-markup">Ajuste para tu cliente (%)</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="p-markup"
                  inputMode="decimal"
                  value={markupStr}
                  onChange={(e) => setMarkupStr(e.target.value)}
                  className="border-stone-200 sm:max-w-28"
                  aria-describedby="p-markup-help"
                />
                <span className="text-xs text-stone-500" id="p-markup-help">
                  0 = precio de lista · −90 a +200
                </span>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-notes">Notas</Label>
              <textarea
                id="p-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Observaciones para esta cotización…"
                className="w-full rounded-md border border-stone-200 bg-white px-3 py-2 text-sm placeholder:text-stone-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 resize-none"
              />
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-1.5">
                <ShoppingCart className="w-4 h-4 text-amber-600" aria-hidden />
                Partidas
              </span>
              <Badge variant="secondary" className="bg-stone-100 text-stone-600 border border-stone-200">{cart.length}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 p-4">
            {cart.length === 0 ? (
              <p className="text-sm text-stone-500 py-4 text-center">Selecciona muebles del catálogo.</p>
            ) : (
              <div className="max-h-52 overflow-y-auto divide-y divide-stone-100">
                {cart.map((c) => {
                  const f = furnitureById[c.furnitureId];
                  if (!f) return null;
                  const unit = f.listPrice[finish] ?? 0;
                  const custUnit = Math.round(unit * (1 + markup) * 100) / 100;
                  return (
                    <div key={c.furnitureId} className="flex items-center gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium leading-tight line-clamp-1">{f.name}</p>
                        <p className="font-mono text-[11px] text-stone-500">{money(custUnit)} c/u</p>
                      </div>
                      <div className="flex items-center shrink-0 rounded-md border border-stone-200 bg-white overflow-hidden" role="group" aria-label={`Cantidad de ${f.name}`}>
                        <button type="button" onClick={() => changeQty(c.furnitureId, -1)} aria-label="Quitar una unidad" className="h-7 w-7 flex items-center justify-center text-stone-600 hover:bg-stone-100 outline-none focus-visible:ring-2 focus-visible:ring-amber-500">
                          <Minus className="w-3 h-3" aria-hidden />
                        </button>
                        <span className="w-6 text-center text-xs font-bold tabular-nums">{c.qty}</span>
                        <button type="button" onClick={() => changeQty(c.furnitureId, 1)} aria-label="Agregar una unidad" className="h-7 w-7 flex items-center justify-center text-stone-600 hover:bg-stone-100 outline-none focus-visible:ring-2 focus-visible:ring-amber-500">
                          <Plus className="w-3 h-3" aria-hidden />
                        </button>
                      </div>
                      <span className="w-24 text-right text-sm font-semibold tabular-nums shrink-0">{money(custUnit * c.qty)}</span>
                      <Button variant="ghost" size="icon" onClick={() => changeQty(c.furnitureId, -c.qty)} aria-label={`Eliminar ${f.name}`} title="Eliminar" className="h-7 w-7 shrink-0 text-red-500 hover:text-red-600 hover:bg-red-50">
                        <Trash2 className="w-3.5 h-3.5" aria-hidden />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}

            <Separator className="my-2" />

            <div className="space-y-1 text-sm" aria-live="polite">
              <div className="flex justify-between text-xs">
                <span className="text-stone-500">Lista (con IVA)</span>
                <span className="tabular-nums text-stone-500">{money(totals.listTotal)}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-stone-500">Tu pago a la fábrica</span>
                <span className="tabular-nums text-stone-600">{money(totals.distributorTotal)}</span>
              </div>
              <div className="flex justify-between items-baseline pt-1">
                <span className="text-sm font-bold text-stone-900">A TU CLIENTE (CON IVA)</span>
                <span className="text-xl font-bold text-amber-700 tabular-nums">{money(totals.customerTotal)}</span>
              </div>
            </div>

            <Button onClick={handleSave} disabled={!canSave} className="w-full h-11 text-sm font-semibold bg-brand-600 hover:bg-brand-700 text-white" aria-label={editing ? 'Guardar cambios' : 'Guardar proyecto'}>
              {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Save className="w-4 h-4" aria-hidden />}
              {editing ? 'Guardar cambios' : 'Guardar proyecto'}
            </Button>
            <Button variant="outline" onClick={onCancel} className="w-full" disabled={saving}>
              Cancelar
            </Button>
            {!canSave && cart.length > 0 && (
              <p className="text-[11px] text-center text-stone-400 flex items-center justify-center gap-1">
                <Calculator className="w-3 h-3" aria-hidden /> Elige o captura el cliente final para guardar
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
