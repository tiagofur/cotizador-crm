'use client';

/* Clientes finales del distribuidor: alta, edición, archivar y eliminar. */

import { useMemo, useState } from 'react';
import type { EndCustomerDTO } from '@/lib/distributors';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Textarea } from '@/components/ui/textarea';
import {
  Archive,
  Loader2,
  Pencil,
  Search,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';

interface Props {
  customers: EndCustomerDTO[];
  onRefresh: () => Promise<void>;
}

interface FormState {
  name: string;
  company: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  notes: string;
}

const EMPTY: FormState = { name: '', company: '', phone: '', email: '', address: '', city: '', notes: '' };

function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export default function PortalCustomers({ customers, onRefresh }: Props) {
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteFor, setDeleteFor] = useState<EndCustomerDTO | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filtered = useMemo(() => {
    const q = norm(search.trim());
    if (!q) return customers;
    return customers.filter((c) => norm([c.name, c.company, c.phone, c.email, c.city].filter(Boolean).join(' ')).includes(q));
  }, [customers, search]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  function openNew() {
    setEditingId(null);
    setForm(EMPTY);
  }

  function openEdit(c: EndCustomerDTO) {
    setEditingId(c.id);
    setForm({
      name: c.name,
      company: c.company ?? '',
      phone: c.phone ?? '',
      email: c.email ?? '',
      address: c.address ?? '',
      city: c.city ?? '',
      notes: c.notes ?? '',
    });
  }

  async function save() {
    if (!form?.name.trim()) return;
    setSaving(true);
    try {
      const res = await fetch(
        editingId ? `/api/portal/distributor/customers/${editingId}` : '/api/portal/distributor/customers',
        { method: editingId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) }
      );
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo guardar el cliente');
        return;
      }
      toast.success(editingId ? 'Cliente actualizado' : 'Cliente agregado');
      setForm(null);
      setEditingId(null);
      await onRefresh();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(c: EndCustomerDTO) {
    try {
      const res = await fetch(`/api/portal/distributor/customers/${c.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !c.active }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? 'No se pudo archivar');
        return;
      }
      toast.success(c.active ? `${c.name} archivado` : `${c.name} reactivado`);
      await onRefresh();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    }
  }

  async function confirmDelete() {
    if (!deleteFor) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/portal/distributor/customers/${deleteFor.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo eliminar');
        return;
      }
      toast.success('Cliente eliminado');
      setDeleteFor(null);
      await onRefresh();
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-1.5 text-base">
          <Users className="w-4 h-4 text-amber-600" aria-hidden />
          Mis clientes finales
        </CardTitle>
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400 pointer-events-none" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar cliente…" className="pl-8 h-9 bg-white border-stone-200" aria-label="Buscar clientes" />
          </div>
          <Button onClick={openNew} className="bg-brand-600 hover:bg-brand-700 text-white h-9">
            <UserPlus className="w-4 h-4" aria-hidden />
            Nuevo cliente
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {filtered.length === 0 ? (
          <p className="text-sm text-stone-500 py-10 text-center">
            {customers.length === 0 ? 'Aún no tienes clientes. Agrega el primero para cotizarle.' : 'Sin resultados.'}
          </p>
        ) : (
          filtered.map((c) => (
            <div key={c.id} className="flex items-center gap-3 rounded-lg border border-stone-200 bg-white p-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-stone-800 truncate">
                  {c.name}
                  {!c.active && (
                    <Badge variant="secondary" className="ml-2 bg-stone-100 text-stone-500 border border-stone-200 text-[10px]">
                      Archivado
                    </Badge>
                  )}
                </p>
                <p className="text-xs text-stone-500 truncate">
                  {[c.phone, c.email, c.city].filter(Boolean).join(' · ') || 'Sin contacto'} · {c.projectsCount} proyecto{c.projectsCount === 1 ? '' : 's'}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button size="sm" variant="outline" onClick={() => openEdit(c)} className="h-7 text-xs">
                  <Pencil className="w-3 h-3" /> Editar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => toggleActive(c)} className="h-7 w-7 p-0 text-stone-400 hover:text-amber-600" title={c.active ? 'Archivar' : 'Reactivar'} aria-label={c.active ? 'Archivar cliente' : 'Reactivar cliente'}>
                  <Archive className="w-3.5 h-3.5" aria-hidden />
                </Button>
                {c.projectsCount === 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setDeleteFor(c)} className="h-7 w-7 p-0 text-red-400 hover:text-red-600 hover:bg-red-50" title="Eliminar" aria-label="Eliminar cliente">
                    <Trash2 className="w-3.5 h-3.5" aria-hidden />
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
        <p className="text-[11px] text-stone-400">
          Tus clientes son privados: la fábrica ve el nombre y el proyecto únicamente cuando registras una venta.
        </p>
      </CardContent>

      {/* Alta / edición */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Editar cliente' : 'Nuevo cliente final'}</DialogTitle>
            <DialogDescription>Solo tú y la fábrica (cuando vendas) verán estos datos.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="c-name">Nombre *</Label>
                <Input id="c-name" value={form.name} onChange={(e) => set('name', e.target.value)} required autoFocus />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-phone">Teléfono</Label>
                <Input id="c-phone" type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-email">Correo</Label>
                <Input id="c-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-city">Ciudad</Label>
                <Input id="c-city" value={form.city} onChange={(e) => set('city', e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-company">Empresa</Label>
                <Input id="c-company" value={form.company} onChange={(e) => set('company', e.target.value)} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="c-address">Dirección</Label>
                <Input id="c-address" value={form.address} onChange={(e) => set('address', e.target.value)} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="c-notes">Notas</Label>
                <Textarea id="c-notes" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} className="resize-none" />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)} disabled={saving}>Cancelar</Button>
            <Button onClick={save} disabled={saving || !form?.name.trim()} className="bg-brand-600 hover:bg-brand-700 text-white">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
              Guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Eliminar */}
      <AlertDialog open={!!deleteFor} onOpenChange={(o) => !o && setDeleteFor(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar a {deleteFor?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Se borra solo si no tiene proyectos; si los tiene, archívalo.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void confirmDelete(); }} className="bg-red-600 hover:bg-red-700 text-white">
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
