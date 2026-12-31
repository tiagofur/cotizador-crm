/* Tab "Muebles": catálogo con búsqueda/filtros, precios en vivo y editor de despiece */
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Loader2, Plus, Search, SearchX } from 'lucide-react';
import type { TabProps } from '@/app/page';
import { useAppStore, priceOf } from '@/lib/store';
import { money, dims } from '@/lib/format';
import type { FurnitureDTO } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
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
import { FurnitureDetail } from '@/components/furniture/FurnitureDetail';
import { FurnitureEditor } from '@/components/furniture/FurnitureEditor';
import { FurnitureImage } from '@/components/furniture/FurnitureImage';
import { normalizeText } from '@/components/furniture/furniture-utils';
import { ALL, LineChips, createFurnitureLine, useLineCategoryFilter } from '@/components/furniture/furniture-filters';
import { useSession } from '@/lib/use-session';

type SortId = 'original' | 'name' | 'price';

const SORTS: { id: SortId; label: string }[] = [
  { id: 'original', label: 'Orden original' },
  { id: 'name', label: 'Nombre (A–Z)' },
  { id: 'price', label: 'Precio (menor a mayor)' },
];

export default function FurnitureTab({ onNavigate }: TabProps) {
  void onNavigate;

  const catalog = useAppStore((s) => s.catalog);
  const loadingCatalog = useAppStore((s) => s.loadingCatalog);
  const fetchCatalog = useAppStore((s) => s.fetchCatalog);

  const [search, setSearch] = useState('');
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';
  const allFurniture = useMemo<FurnitureDTO[]>(() => catalog?.furniture ?? [], [catalog]);
  const { lineId, setLineId, category, setCategory, categories: filterCategories, counts, matches, reset } =
    useLineCategoryFilter(allFurniture);
  const visibleLines = useMemo(() => (catalog?.lines ?? []).filter((l) => l.active), [catalog]);
  const [sort, setSort] = useState<SortId>('original');

  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'read' | 'edit'>('read');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /* Los muebles retirados del catálogo se ocultan por defecto (siguen en cotizaciones viejas) */
  const [showRetired, setShowRetired] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [duplicateBusy, setDuplicateBusy] = useState(false);
  const returnScroll = useRef(0);
  const firstRender = useRef(true);

  /* Al abrir el detalle/editor la vista empieza arriba; al cerrar se regresa
     al punto de la grilla donde estaba el usuario. */
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    window.scrollTo({ top: open ? 0 : returnScroll.current });
  }, [open]);

  const retiredCount = (catalog?.furniture ?? []).filter((f) => !f.active).length;

  const filtered = useMemo(() => {
    const all: FurnitureDTO[] = catalog?.furniture ?? [];
    const q = normalizeText(search.trim());
    let list = showRetired ? all : all.filter((f) => f.active);
    if (q) {
      list = list.filter((f) => normalizeText(f.code).includes(q) || normalizeText(f.name).includes(q));
    }
    list = list.filter(matches);
    if (sort === 'name') {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    } else if (sort === 'price' && catalog) {
      list = [...list].sort((a, b) => priceOf(catalog, a, 'BLANCO') - priceOf(catalog, b, 'BLANCO'));
    }
    return list;
  }, [catalog, search, matches, sort, showRetired]);

  const selected: FurnitureDTO | null = catalog?.furniture.find((f) => f.id === selectedId) ?? null;
  const showEditor = open && mode === 'edit';

  function openDetail(f: FurnitureDTO) {
    returnScroll.current = window.scrollY;
    setSelectedId(f.id);
    setMode('read');
    setOpen(true);
  }

  function openNew() {
    returnScroll.current = window.scrollY;
    setSelectedId(null);
    setMode('edit');
    setOpen(true);
  }

  function closeDialog() {
    setOpen(false);
    setConfirmDelete(false);
  }

  /* Retirar del catálogo (deja de ofrecerse al cotizar) o volver a ponerlo */
  async function toggleActive() {
    if (!selected) return;
    setToggleBusy(true);
    try {
      const res = await fetch(`/api/furniture/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !selected.active }),
      });
      if (!res.ok) throw new Error('No se pudo actualizar el mueble');
      toast.success(
        selected.active
          ? `Mueble ${selected.code} retirado del catálogo. Las cotizaciones existentes no cambian.`
          : `Mueble ${selected.code} de nuevo en el catálogo`
      );
      await fetchCatalog();
    } catch {
      toast.error('No se pudo actualizar el mueble');
    } finally {
      setToggleBusy(false);
    }
  }

  async function handleDuplicate() {
    if (!selected) return;
    setDuplicateBusy(true);
    try {
      const existingCodes = new Set((catalog?.furniture ?? []).map((f) => f.code.toUpperCase()));
      let code = `${selected.code}-COPIA`;
      let idx = 2;
      while (existingCodes.has(code.toUpperCase())) {
        code = `${selected.code}-COPIA-${idx++}`;
      }
      const payload = {
        code,
        name: `${selected.name} (copia)`,
        category: selected.category,
        lineId: selected.lineId,
        width: selected.width,
        height: selected.height,
        depth: selected.depth,
        depthDeduction: selected.depthDeduction,
        imageUrl: selected.imageUrl,
        notes: selected.notes,
        appliesCountertop: selected.appliesCountertop,
        countertopWidthM: selected.countertopWidthM,
        pieces: selected.pieces.map((p) => ({
          name: p.name,
          code: p.code,
          qty: p.qty,
          length: p.length,
          width: p.width,
          lengthFormula: p.lengthFormula,
          widthFormula: p.widthFormula,
          materialId: p.materialId,
          isFront: p.isFront,
          grain: p.grain,
          bandLong1: p.bandLong1,
          bandLong2: p.bandLong2,
          bandShort1: p.bandShort1,
          bandShort2: p.bandShort2,
        })),
        hardware: selected.hardwareItems.map((hi) => ({
          hardwareId: hi.hardwareId,
          qty: hi.qty,
        })),
      };
      const res = await fetch('/api/furniture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo duplicar el mueble');
        return;
      }
      await fetchCatalog();
      setSelectedId(data.id);
      setMode('edit');
      toast.success(`Mueble duplicado como ${data.code}`);
    } catch {
      toast.error('No se pudo duplicar el mueble');
    } finally {
      setDuplicateBusy(false);
    }
  }

  async function handleDelete() {
    if (!selected) return;
    setDeleteBusy(true);
    try {
      const res = await fetch(`/api/furniture/${selected.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(data?.error || 'No se pudo eliminar el mueble');
        return;
      }
      const data = (await res.json().catch(() => null)) as { deactivated?: boolean } | null;
      if (data?.deactivated) {
        toast.info(`El mueble ${selected.code} ya está en cotizaciones: se retiró del catálogo en lugar de borrarse`);
      } else {
        toast.success(`Mueble ${selected.code} eliminado`);
      }
      closeDialog();
      setSelectedId(null);
      await fetchCatalog();
    } catch {
      toast.error('No se pudo eliminar el mueble');
    } finally {
      setDeleteBusy(false);
    }
  }

  if (!catalog) {
    return (
      <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-stone-500" role="status">
        <Loader2 className="h-8 w-8 animate-spin text-amber-600" aria-hidden />
        <p className="text-sm">{loadingCatalog ? 'Cargando catálogo…' : 'Sin datos del catálogo'}</p>
      </div>
    );
  }

  /* Vista de pantalla completa: detalle o editor del mueble */
  if (open) {
    return (
      <div className="-mx-4 -my-6 px-4 py-6">
        {showEditor ? (
          <FurnitureEditor
            furniture={selected}
            catalog={catalog}
            onSaved={(isNew) => {
              if (isNew) {
                closeDialog();
              } else {
                setMode('read');
              }
            }}
            onCancel={() => {
              if (selected) {
                setMode('read');
              } else {
                closeDialog();
              }
            }}
          />
        ) : selected ? (
          <FurnitureDetail
            furniture={selected}
            onEdit={() => setMode('edit')}
            onDuplicate={() => void handleDuplicate()}
            duplicateBusy={duplicateBusy}
            onDelete={() => setConfirmDelete(true)}
            onToggleActive={() => void toggleActive()}
            toggleBusy={toggleBusy}
            onClose={closeDialog}
          />
        ) : null}

        {/* Confirmación de eliminación */}
        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent className="sm:max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle>¿Eliminar el mueble {selected?.code}?</AlertDialogTitle>
              <AlertDialogDescription>
                Se eliminarán también sus piezas y herrajes. Esta acción no se puede deshacer. Si el mueble está usado
                en cotizaciones, el sistema no permitirá eliminarlo.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleteBusy}>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  void handleDelete();
                }}
                disabled={deleteBusy}
                className="bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-500"
              >
                {deleteBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Eliminando…
                  </>
                ) : (
                  'Sí, eliminar'
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }

  return (
    <div>
      {/* Toolbar: sticky solo en desktop (en móvil ocuparía un tercio de pantalla) */}
      <div className="lg:sticky lg:top-14 z-30 -mx-4 mb-4 border-b border-stone-200 bg-stone-50/95 px-4 py-3 lg:backdrop-blur">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" aria-hidden />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por código o nombre…"
              aria-label="Buscar muebles por código o nombre"
              className="pl-9"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="w-full sm:w-44" aria-label="Filtrar por categoría">
                <SelectValue placeholder="Categoría" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Todas las categorías</SelectItem>
                {filterCategories.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={sort} onValueChange={(v) => setSort(v as SortId)}>
              <SelectTrigger className="w-full sm:w-48" aria-label="Ordenar resultados">
                <SelectValue placeholder="Ordenar" />
              </SelectTrigger>
              <SelectContent>
                {SORTS.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {retiredCount > 0 && (
              <Button
                type="button"
                variant={showRetired ? 'secondary' : 'outline'}
                onClick={() => setShowRetired((v) => !v)}
                aria-pressed={showRetired}
                className={showRetired ? 'border-stone-300 bg-stone-100 text-stone-700 hover:bg-stone-200' : undefined}
              >
                <Archive className="h-4 w-4" aria-hidden />
                {showRetired ? 'Ocultar retirados' : `Retirados (${retiredCount})`}
              </Button>
            )}
            <Button
              type="button"
              onClick={openNew}
              className="bg-brand-600 text-white hover:bg-brand-700 focus-visible:ring-amber-500"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Nuevo mueble
            </Button>
          </div>
        </div>
        <div className="mt-3">
          <LineChips
            lines={visibleLines}
            lineId={lineId}
            onChange={setLineId}
            counts={counts}
            total={allFurniture.length}
            onCreate={
              isAdmin
                ? async (name) => {
                    const line = await createFurnitureLine(name);
                    if (!line) throw new Error('line-create-failed');
                    await fetchCatalog();
                    setLineId(line.id);
                  }
                : undefined
            }
          />
        </div>
        <p className="mt-2 text-xs text-stone-500" role="status" aria-live="polite">
          Mostrando <strong className="text-stone-700">{filtered.length}</strong> de{' '}
          <strong className="text-stone-700">
            {showRetired ? catalog.furniture.length : catalog.furniture.length - retiredCount}
          </strong>{' '}
          muebles
        </p>
      </div>

      {/* Grid de tarjetas */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-stone-200 bg-white p-10 text-center shadow-sm">
          <SearchX className="mx-auto h-10 w-10 text-stone-300" aria-hidden />
          <p className="mt-3 font-semibold text-stone-700">Sin resultados</p>
          <p className="mt-1 text-sm text-stone-500">
            No hay muebles que coincidan con la búsqueda o los filtros aplicados.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            onClick={() => {
              setSearch('');
              reset();
              setSort('original');
            }}
          >
            Limpiar filtros
          </Button>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                onClick={() => openDetail(f)}
                aria-label={`Ver detalle de ${f.name} (${f.code})`}
                className="group block w-full overflow-hidden rounded-xl border border-stone-200 bg-white text-left shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <div className="relative">
                  <FurnitureImage
                    url={f.imageUrl}
                    alt={`Imagen de ${f.name}`}
                    className={'h-40 w-full' + (f.active ? '' : ' opacity-50')}
                  />
                  {!f.active && (
                    <Badge className="absolute left-2 top-2 border-transparent bg-stone-700 text-white">Retirado</Badge>
                  )}
                  {f.appliesCountertop && (
                    <Badge className="absolute right-2 top-2 border-transparent bg-amber-600 text-white">
                      Cubierta
                    </Badge>
                  )}
                </div>
                <div className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" className="font-mono text-[11px]">
                      {f.code}
                    </Badge>
                    <Badge variant="outline" className="text-[11px] text-stone-500">
                      {f.category}
                    </Badge>
                  </div>
                  <h3 className="line-clamp-2 min-h-10 font-semibold leading-snug text-stone-900">{f.name}</h3>
                  <p className="text-xs text-stone-500">{dims(f.width, f.height, f.depth)}</p>
                  <div className="grid grid-cols-2 gap-2 border-t border-stone-100 pt-2">
                    <div>
                      <p className="text-[11px] text-stone-500">Blanco</p>
                      <p className="text-sm font-bold tabular-nums text-stone-900">
                        {money(priceOf(catalog, f, 'BLANCO'))}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-stone-500">Maderado</p>
                      <p className="text-sm font-bold tabular-nums text-amber-700">
                        {money(priceOf(catalog, f, 'MADERADO'))}
                      </p>
                    </div>
                  </div>
                  <p className="text-[11px] text-stone-400">
                    {f.pieces.length} piezas · {f.hardwareItems.length} herrajes
                  </p>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Confirmación de eliminación */}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar el mueble {selected?.code}?</AlertDialogTitle>
            <AlertDialogDescription>
              Si aún no se ha cotizado, se elimina junto con sus piezas y herrajes y no se puede deshacer. Si ya
              aparece en cotizaciones, en lugar de borrarse se retirará del catálogo y podrás reactivarlo después.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleDelete();
              }}
              disabled={deleteBusy}
              className="bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-500"
            >
              {deleteBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Eliminando…
                </>
              ) : (
                'Sí, eliminar'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
