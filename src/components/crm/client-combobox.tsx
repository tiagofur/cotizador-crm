'use client';

/* Selector de cliente buscable (Popover + Command) con opción opcional
   de alta rápida inline sin salir del cotizador. */

import { useMemo, useState } from 'react';
import { Check, ChevronsUpDown, UserPlus } from 'lucide-react';
import type { ClientDTO } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import ClientDialog from '@/components/crm/client-dialog';
import { useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export interface ClientComboboxProps {
  id?: string;
  clients: ClientDTO[];
  value: string;
  onChange: (id: string) => void;
  /** Valor cuando no hay cliente seleccionado (p. ej. 'none' o '__all__') */
  emptyValue?: string;
  emptyLabel: string;
  allowCreate?: boolean;
  onClientCreated?: (c: ClientDTO) => void;
  ariaLabel?: string;
  className?: string;
}

export default function ClientCombobox({
  id,
  clients,
  value,
  onChange,
  emptyValue = 'none',
  emptyLabel,
  allowCreate = false,
  onClientCreated,
  ariaLabel = 'Seleccionar cliente',
  className,
}: ClientComboboxProps) {
  const fetchClients = useAppStore((s) => s.fetchClients);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const selected = useMemo(
    () => (value !== emptyValue ? (clients.find((c) => c.id === value) ?? null) : null),
    [clients, value, emptyValue]
  );

  const filtered = useMemo(() => {
    const q = norm(query.trim());
    if (!q) return clients;
    return clients.filter((c) =>
      norm([c.name, c.company, c.phone, c.email].filter(Boolean).join(' ')).includes(q)
    );
  }, [clients, query]);

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            className={cn(
              'h-9 w-full justify-between bg-white border-stone-200 px-3 text-xs font-normal',
              !selected && 'text-stone-500',
              className
            )}
          >
            <span className="truncate">
              {selected ? (
                <>
                  <span className="text-stone-900 font-medium">{selected.name}</span>
                  {selected.kind === 'DISTRIBUIDOR' && (
                    <span className="ml-1 text-violet-600">· distribuidor</span>
                  )}
                </>
              ) : (
                emptyLabel
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput
              placeholder="Buscar por nombre, empresa o tel…"
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              <CommandEmpty>No se encontraron clientes.</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value={emptyValue}
                  onSelect={() => {
                    onChange(emptyValue);
                    setOpen(false);
                    setQuery('');
                  }}
                >
                  <Check
                    className={cn('h-3.5 w-3.5', value === emptyValue ? 'opacity-100' : 'opacity-0')}
                    aria-hidden
                  />
                  <span className="text-stone-600">{emptyLabel}</span>
                </CommandItem>
                {filtered.map((c) => (
                  <CommandItem
                    key={c.id}
                    value={c.id}
                    onSelect={() => {
                      onChange(c.id);
                      setOpen(false);
                      setQuery('');
                    }}
                  >
                    <Check
                      className={cn('h-3.5 w-3.5 shrink-0', value === c.id ? 'opacity-100' : 'opacity-0')}
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-stone-900">
                        {c.name}
                        {c.kind === 'DISTRIBUIDOR' && (
                          <span className="ml-1 text-violet-600 font-normal">· distribuidor</span>
                        )}
                      </div>
                      {(c.company || c.phone) && (
                        <div className="truncate text-[11px] text-stone-400">
                          {[c.company, c.phone].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
              {allowCreate && (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    <CommandItem
                      onSelect={() => {
                        setOpen(false);
                        setCreateOpen(true);
                      }}
                      className="text-amber-700 font-medium"
                    >
                      <UserPlus className="h-3.5 w-3.5 text-amber-600" aria-hidden />
                      Crear cliente nuevo…
                    </CommandItem>
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {allowCreate && (
        <ClientDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          client={null}
          onSaved={async (created) => {
            await fetchClients();
            onChange(created.id);
            onClientCreated?.(created);
          }}
        />
      )}
    </>
  );
}
