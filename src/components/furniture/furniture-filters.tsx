/* Filtro de dos niveles para muebles: línea (Cocinas, Closets…) → categoría (Alacena, Gabinete…).
   Compartido por Muebles, Cotizador y portal de distribuidores. */
'use client';

import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Check, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import type { FurnitureLineDTO } from '@/lib/types';

export const ALL = 'all';

interface LineLike {
  id: string;
  name: string;
}
interface FurnitureLike {
  lineId: string | null;
  category: string;
}

/** Estado y derivados del filtro. Al cambiar de línea la categoría vuelve a "todas". */
export function useLineCategoryFilter<F extends FurnitureLike>(furniture: F[]) {
  const [lineId, setLineIdRaw] = useState<string>(ALL);
  const [category, setCategory] = useState<string>(ALL);

  const setLineId = useCallback((id: string) => {
    setLineIdRaw(id);
    setCategory(ALL);
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const f of furniture) if (lineId === ALL || f.lineId === lineId) set.add(f.category);
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [furniture, lineId]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of furniture) if (f.lineId) m.set(f.lineId, (m.get(f.lineId) ?? 0) + 1);
    return m;
  }, [furniture]);

  const matches = useCallback(
    (f: F) => (lineId === ALL || f.lineId === lineId) && (category === ALL || f.category === category),
    [lineId, category]
  );

  const reset = useCallback(() => {
    setLineIdRaw(ALL);
    setCategory(ALL);
  }, []);

  return { lineId, setLineId, category, setCategory, categories, counts, matches, reset };
}

/** Crea una línea en el servidor (solo ADMIN). Devuelve la línea o null si falló (ya avisó con toast). */
export async function createFurnitureLine(name: string): Promise<FurnitureLineDTO | null> {
  try {
    const res = await fetch('/api/furniture-lines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(data.error || 'No se pudo crear la línea');
      return null;
    }
    toast.success(`Línea "${data.name}" creada`);
    return data as FurnitureLineDTO;
  } catch {
    toast.error('No se pudo crear la línea');
    return null;
  }
}

/** Botón "+" que se convierte en un input inline: Enter crea, Esc cancela. */
export function NewLineInline({
  onCreate,
  className,
}: {
  onCreate: (name: string) => Promise<void>;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    const v = name.trim();
    if (!v || busy) return;
    setBusy(true);
    try {
      await onCreate(v);
      setName('');
      setEditing(false);
    } catch {
      /* el que crea ya avisó con toast; se deja el input abierto para corregir el nombre */
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label="Agregar línea"
        title="Agregar línea"
        className={cn(
          'inline-flex h-8 w-8 items-center justify-center rounded-full border border-dashed border-stone-300 text-stone-500 hover:border-amber-500 hover:text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
          className
        )}
      >
        <Plus className="h-4 w-4" aria-hidden />
      </button>
    );
  }
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      <Input
        autoFocus
        value={name}
        maxLength={40}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void submit();
          } else if (e.key === 'Escape') {
            setEditing(false);
            setName('');
          }
        }}
        placeholder="Nueva línea…"
        aria-label="Nombre de la nueva línea"
        className="h-8 w-40 bg-white"
      />
      <button
        type="button"
        onClick={() => void submit()}
        disabled={busy || !name.trim()}
        aria-label="Crear línea"
        className="inline-flex h-8 w-8 items-center justify-center rounded-md text-emerald-700 hover:bg-emerald-50 disabled:opacity-40"
      >
        <Check className="h-4 w-4" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => {
          setEditing(false);
          setName('');
        }}
        aria-label="Cancelar"
        className="inline-flex h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </span>
  );
}

/** Fila de chips de línea (nivel 1) con conteo y, si se pasa `onCreate`, botón "+". */
export function LineChips({
  lines,
  lineId,
  onChange,
  counts,
  total,
  onCreate,
}: {
  lines: LineLike[];
  lineId: string;
  onChange: (id: string) => void;
  counts: Map<string, number>;
  total: number;
  onCreate?: (name: string) => Promise<void>;
}) {
  const chip = (id: string, label: string, n: number) => {
    const active = lineId === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => onChange(id)}
        aria-pressed={active}
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
          active
            ? 'border-amber-600 bg-amber-50 font-medium text-amber-800'
            : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
        )}
      >
        {label}
        <span className={cn('text-xs', active ? 'text-amber-700' : 'text-stone-400')}>{n}</span>
      </button>
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtrar por línea">
      {chip(ALL, 'Todas', total)}
      {lines.map((l) => chip(l.id, l.name, counts.get(l.id) ?? 0))}
      {onCreate && <NewLineInline onCreate={onCreate} />}
    </div>
  );
}
