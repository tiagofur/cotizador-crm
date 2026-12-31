'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Calendar, CheckCircle2, RefreshCw, Wrench } from 'lucide-react';
import {
  INSTALLATION_BUCKET_LABELS,
  type InstallationBoardItemDTO,
  type InstallationBucket,
} from '@/lib/installation-board';
import { OrderInstallationDialog } from '@/components/crm/order-installation-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const BOARD_BUCKETS: InstallationBucket[] = ['SIN_AGENDAR', 'VENCIDA', 'HOY', 'PROXIMA'];

const BUCKET_HEADER_CLS: Record<InstallationBucket, string> = {
  SIN_AGENDAR: 'border-stone-200 bg-stone-50 text-stone-700',
  VENCIDA: 'border-rose-200 bg-rose-50 text-rose-800',
  HOY: 'border-amber-200 bg-amber-50 text-amber-800',
  PROXIMA: 'border-violet-200 bg-violet-50 text-violet-800',
  COMPLETADA: 'border-emerald-200 bg-emerald-50 text-emerald-800',
};

export function InstallationsBoard() {
  const [buckets, setBuckets] = useState<Record<InstallationBucket, InstallationBoardItemDTO[]> | null>(null);
  const [loading, setLoading] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  const [editing, setEditing] = useState<InstallationBoardItemDTO | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/installations', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.buckets) throw new Error();
      setBuckets(data.buckets);
    } catch {
      toast.error('No se pudo cargar el tablero de instalaciones');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleBuckets = showCompleted ? [...BOARD_BUCKETS, 'COMPLETADA' as const] : BOARD_BUCKETS;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-stone-800">
          <Wrench className="h-4 w-4 text-violet-700" aria-hidden />
          Tablero de instalaciones (cocinas)
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs bg-white"
            onClick={() => setShowCompleted((v) => !v)}
          >
            {showCompleted ? 'Ocultar completadas' : `Ver completadas (${buckets?.COMPLETADA.length ?? 0})`}
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-7 bg-white" onClick={() => void load()} aria-label="Actualizar instalaciones">
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {loading && !buckets ? (
        <Skeleton className="h-56 w-full rounded-xl" />
      ) : (
        <div className={cn('grid gap-3', showCompleted ? 'md:grid-cols-5' : 'md:grid-cols-4')}>
          {visibleBuckets.map((bucket) => {
            const list = buckets?.[bucket] ?? [];
            return (
              <div key={bucket} className="rounded-xl border border-stone-200 bg-white overflow-hidden flex flex-col">
                <div className={cn('flex items-center justify-between border-b px-3 py-2 text-xs font-semibold', BUCKET_HEADER_CLS[bucket])}>
                  <span>{INSTALLATION_BUCKET_LABELS[bucket]}</span>
                  <span className="rounded-full bg-white/80 px-1.5 py-px text-[10px] tabular-nums">{list.length}</span>
                </div>
                <div className="p-2 space-y-2 flex-1 min-h-[120px]">
                  {list.length === 0 ? (
                    <p className="py-6 text-center text-[11px] text-stone-400">Sin pedidos</p>
                  ) : (
                    list.map((item) => (
                      <button
                        key={item.quotationId}
                        type="button"
                        onClick={() => setEditing(item)}
                        className="w-full rounded-lg border border-stone-200 bg-stone-50/70 p-2.5 text-left transition-colors hover:bg-stone-100"
                      >
                        <p className="text-xs font-bold text-stone-900">{item.orderCode}</p>
                        <p className="text-[11px] text-stone-600 truncate">{item.clientName}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-stone-500">
                          {item.installation?.scheduledDate && (
                            <span className="inline-flex items-center gap-0.5">
                              <Calendar className="h-2.5 w-2.5" />
                              {item.installation.scheduledDate}
                            </span>
                          )}
                          {item.installation?.crew && <span>{item.installation.crew}</span>}
                          {item.installation?.signatureUrl && (
                            <span className="inline-flex items-center gap-0.5 text-emerald-700">
                              <CheckCircle2 className="h-2.5 w-2.5" /> Firmada
                            </span>
                          )}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <OrderInstallationDialog
          open={Boolean(editing)}
          onOpenChange={(o) => !o && setEditing(null)}
          quotationId={editing.quotationId}
          orderCode={editing.orderCode}
          clientName={editing.clientName}
          initial={editing.installation}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </div>
  );
}
