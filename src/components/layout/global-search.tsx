'use client';

/* Buscador global (Cmd+K / Ctrl+K): encuentra cotizaciones, pedidos, clientes,
   muebles del catálogo y acciones rápidas desde cualquier pantalla. */

import { useEffect, useMemo } from 'react';
import type { TabId } from '@/app/page';
import { useAppStore } from '@/lib/store';
import { useSession } from '@/lib/use-session';
import { STATUS_LABELS } from '@/lib/types';
import { money } from '@/lib/format';
import { billableTotal } from '@/lib/payments';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import {
  Armchair,
  Banknote,
  Calculator,
  CalendarDays,
  FileText,
  LifeBuoy,
  Scissors,
  Users,
} from 'lucide-react';

interface GlobalSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (tab: TabId, subTab?: string) => void;
}

export default function GlobalSearch({ open, onOpenChange, onNavigate }: GlobalSearchProps) {
  const catalog = useAppStore((s) => s.catalog);
  const quotations = useAppStore((s) => s.quotations);
  const clients = useAppStore((s) => s.clients);
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);
  const setOpenClientId = useAppStore((s) => s.setOpenClientId);
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  const activeFurniture = useMemo(
    () => (catalog?.furniture ?? []).filter((f) => f.active).slice(0, 60),
    [catalog]
  );

  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Buscador global"
      description="Busca pedidos, cotizaciones, clientes, muebles o acciones rápidas."
    >
      <CommandInput placeholder="Buscar folio, pedido, cliente, mueble o acción…" />
      <CommandList>
        <CommandEmpty>Sin resultados para tu búsqueda.</CommandEmpty>

        <CommandGroup heading="Acciones rápidas">
          <CommandItem onSelect={() => run(() => onNavigate('cotizador'))}>
            <Calculator className="text-amber-600" />
            <span>Nueva cotización</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => onNavigate('maquila'))}>
            <Scissors className="text-sky-600" />
            <span>Nueva maquila</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => onNavigate('agenda'))}>
            <CalendarDays className="text-amber-600" />
            <span>Ir a Agenda</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => onNavigate('cobros'))}>
            <Banknote className="text-emerald-600" />
            <span>Ir a Cobros</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => onNavigate('posventa'))}>
            <LifeBuoy className="text-rose-600" />
            <span>Ir a Posventa</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => onNavigate('clientes', 'tareas'))}>
            <Users className="text-amber-600" />
            <span>Seguimientos CRM</span>
          </CommandItem>
        </CommandGroup>

        {quotations.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Cotizaciones y pedidos">
              {quotations.slice(0, 50).map((q) => {
                const party =
                  q.source === 'DISTRIBUIDOR' && q.client
                    ? `${q.client.company || q.client.name} (${q.clientName})`
                    : q.clientName;
                const value = `${q.folio} ${q.orderCode ?? ''} ${q.title ?? ''} ${party} ${q.clientPhone ?? ''}`;
                return (
                  <CommandItem
                    key={q.id}
                    value={value}
                    onSelect={() =>
                      run(() => {
                        setOpenQuotationId(q.id);
                        onNavigate('cotizaciones');
                      })
                    }
                  >
                    <FileText className={q.orderCode ? 'text-emerald-600' : 'text-stone-400'} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-medium whitespace-nowrap shrink-0">{q.orderCode ?? q.folio}</span>
                        {q.orderCode && (
                          <span className="text-[11px] text-stone-400 whitespace-nowrap shrink-0">({q.folio})</span>
                        )}
                        <span className="truncate text-xs text-stone-500">· {party}</span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-stone-400">
                        <span>{STATUS_LABELS[q.status]}</span>
                        {q.title && <span className="truncate">· {q.title}</span>}
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-stone-700">
                      {money(billableTotal(q))}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </>
        )}

        {clients.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Clientes">
              {clients.slice(0, 50).map((c) => (
                <CommandItem
                  key={c.id}
                  value={`${c.name} ${c.company ?? ''} ${c.phone ?? ''} ${c.email ?? ''}`}
                  onSelect={() =>
                    run(() => {
                      if (c.kind === 'DISTRIBUIDOR') {
                        onNavigate('distribuidores');
                      } else {
                        setOpenClientId(c.id);
                        onNavigate('clientes', 'clientes');
                      }
                    })
                  }
                >
                  <Users className="text-stone-400" />
                  <div className="min-w-0 flex-1">
                    <span className="font-medium">{c.name}</span>
                    {c.company && <span className="ml-1.5 text-xs text-stone-500">{c.company}</span>}
                  </div>
                  {c.phone && <span className="shrink-0 text-[11px] text-stone-400">{c.phone}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {activeFurniture.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Catálogo de muebles">
              {activeFurniture.map((f) => (
                <CommandItem
                  key={f.id}
                  value={`${f.code} ${f.name} ${f.category}`}
                  onSelect={() => run(() => onNavigate(isAdmin ? 'muebles' : 'cotizador'))}
                >
                  <Armchair className="text-stone-400" />
                  <span className="font-mono text-xs text-stone-500">{f.code}</span>
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="shrink-0 text-[11px] text-stone-400">{f.category}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
