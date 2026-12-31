'use client';

/* Bloque de seguimiento de Producción e Instalación de un pedido.
   - Producción: fechas reales de entrada y término (sin sub-etapas).
   - Instalación: solo ventas directas de MUEBLE. Distribuidor y Maquila no llevan instalación de fábrica. */

import { useState } from 'react';
import { CalendarCheck, CheckCircle2, Hammer, Loader2, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/lib/store';
import type { QuotationDTO } from '@/lib/types';
import { toDateInput } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';

const todayInput = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function workshopDays(startIso?: string | null, endIso?: string | null): number | null {
  if (!startIso) return null;
  const start = new Date(`${startIso.slice(0, 10)}T12:00:00Z`).getTime();
  const end = endIso
    ? new Date(`${endIso.slice(0, 10)}T12:00:00Z`).getTime()
    : new Date(`${todayInput()}T12:00:00Z`).getTime();
  return Math.max(0, Math.round((end - start) / 86400000));
}

export default function ProductionInstallCard({ qt }: { qt: QuotationDTO }) {
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const [saving, setSaving] = useState(false);

  const isDistributor = qt.source === 'DISTRIBUIDOR';
  const isMaquila = qt.kind === 'MAQUILA';
  const canInstall = !isDistributor && !isMaquila;

  const savedStart = toDateInput(qt.productionStartedAt ?? null);
  const savedEnd = toDateInput(qt.productionFinishedAt ?? null);
  const savedInstSched = toDateInput(qt.installationScheduledAt ?? null);
  const savedInstDone = toDateInput(qt.installationCompletedAt ?? null);

  const [installerDraft, setInstallerDraft] = useState<{ id: string; name: string; notes: string } | null>(null);
  const installerName = installerDraft && installerDraft.id === qt.id ? installerDraft.name : (qt.installerName ?? '');
  const installationNotes = installerDraft && installerDraft.id === qt.id ? installerDraft.notes : (qt.installationNotes ?? '');

  const days = workshopDays(qt.productionStartedAt, qt.productionFinishedAt);

  async function patchOrder(payload: Record<string, unknown>, okMessage: string) {
    setSaving(true);
    try {
      const res = await fetch(`/api/quotations/${qt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error ?? 'No se pudo guardar el cambio');
        return;
      }
      await fetchQuotations();
      toast.success(okMessage);
    } catch {
      toast.error('No se pudo conectar con el servidor');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border border-stone-200 bg-white p-3 space-y-3" aria-label="Seguimiento de producción e instalación">
      {/* Producción */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-stone-600">
            <Hammer className="h-3.5 w-3.5 text-orange-600" aria-hidden />
            Producción en taller
          </h4>
          {days !== null && (
            <Badge
              variant="outline"
              className={
                qt.productionFinishedAt
                  ? 'border-emerald-200 bg-emerald-50 text-[10px] text-emerald-700'
                  : 'border-orange-200 bg-orange-50 text-[10px] text-orange-800'
              }
            >
              {qt.productionFinishedAt
                ? `Completado en ${days} ${days === 1 ? 'día' : 'días'}`
                : `${days} ${days === 1 ? 'día' : 'días'} en taller`}
            </Badge>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="prod-started" className="text-[11px] text-stone-500">
              Entrada a producción
            </Label>
            <Input
              id="prod-started"
              type="date"
              disabled={saving}
              value={savedStart}
              onChange={(e) =>
                void patchOrder(
                  { productionStartedAt: e.target.value || null },
                  e.target.value ? 'Entrada a producción actualizada' : 'Fecha de entrada limpiada'
                )
              }
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="prod-finished" className="text-[11px] text-stone-500">
              Término en taller
            </Label>
            <Input
              id="prod-finished"
              type="date"
              disabled={saving}
              value={savedEnd}
              onChange={(e) =>
                void patchOrder(
                  { productionFinishedAt: e.target.value || null },
                  e.target.value ? 'Fecha de término actualizada' : 'Fecha de término limpiada'
                )
              }
              className="h-8 text-xs"
            />
          </div>
        </div>
      </div>

      {/* Instalación */}
      {isDistributor && (
        <div className="border-t border-stone-100 pt-2.5 flex items-center gap-2 text-xs text-stone-500">
          <Wrench className="h-3.5 w-3.5 text-stone-400 shrink-0" aria-hidden />
          <span>Instalación a cargo del distribuidor (la fábrica no agenda instalación para este pedido).</span>
        </div>
      )}

      {canInstall && (
        <div className="border-t border-stone-100 pt-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wrench className="h-3.5 w-3.5 text-violet-600" aria-hidden />
              <Label htmlFor="order-inst-switch" className="text-xs font-semibold uppercase tracking-wide text-stone-600 cursor-pointer">
                Instalación
              </Label>
              {qt.includesInstallation && (
                <Badge
                  variant="outline"
                  className={
                    qt.installationCompletedAt
                      ? 'border-emerald-200 bg-emerald-50 text-[10px] text-emerald-700'
                      : qt.installationScheduledAt
                        ? 'border-violet-200 bg-violet-100 text-[10px] text-violet-800'
                        : 'border-amber-200 bg-amber-50 text-[10px] text-amber-800'
                  }
                >
                  {qt.installationCompletedAt
                    ? 'Instalada'
                    : qt.installationScheduledAt
                      ? 'Agendada'
                      : 'Pendiente de agendar'}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-stone-500">Incluye instalación</span>
              <Switch
                id="order-inst-switch"
                disabled={saving}
                checked={!!qt.includesInstallation}
                onCheckedChange={(checked) =>
                  void patchOrder(
                    { includesInstallation: checked },
                    checked ? 'Instalación activada para este pedido' : 'Instalación desactivada'
                  )
                }
                className="data-[state=checked]:bg-violet-600"
              />
            </div>
          </div>

          {qt.includesInstallation && (
            <div className="space-y-2.5 rounded-md bg-violet-50/40 border border-violet-100 p-2.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="inst-sched" className="text-[11px] text-stone-600 flex items-center gap-1">
                    <CalendarCheck className="h-3 w-3 text-violet-600" aria-hidden />
                    Fecha agendada
                  </Label>
                  <Input
                    id="inst-sched"
                    type="date"
                    disabled={saving}
                    value={savedInstSched}
                    onChange={(e) =>
                      void patchOrder(
                        { installationScheduledAt: e.target.value || null },
                        e.target.value ? 'Instalación agendada' : 'Fecha de instalación removida'
                      )
                    }
                    className="h-8 bg-white text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="inst-done" className="text-[11px] text-stone-600 flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3 text-emerald-600" aria-hidden />
                    Fecha real instalada
                  </Label>
                  <div className="flex gap-1.5">
                    <Input
                      id="inst-done"
                      type="date"
                      disabled={saving}
                      value={savedInstDone}
                      onChange={(e) =>
                        void patchOrder(
                          { installationCompletedAt: e.target.value || null },
                          e.target.value ? 'Instalación registrada' : 'Fecha real de instalación limpiada'
                        )
                      }
                      className="h-8 bg-white text-xs flex-1"
                    />
                    {!qt.installationCompletedAt && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() =>
                          void patchOrder(
                            { installationCompletedAt: todayInput() },
                            'Pedido marcado como instalado'
                          )
                        }
                        className="h-8 px-2 text-[11px] border-emerald-200 text-emerald-700 hover:bg-emerald-50 shrink-0"
                      >
                        Hoy
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="inst-name" className="text-[11px] text-stone-600">
                    Instalador / cuadrilla (opcional)
                  </Label>
                  <Input
                    id="inst-name"
                    maxLength={120}
                    value={installerName}
                    onChange={(e) =>
                      setInstallerDraft({ id: qt.id, name: e.target.value, notes: installationNotes })
                    }
                    placeholder="Ej. Equipo Luis / Juan"
                    className="h-8 bg-white text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="inst-notes" className="text-[11px] text-stone-600">
                    Notas de obra (opcional)
                  </Label>
                  <Input
                    id="inst-notes"
                    maxLength={500}
                    value={installationNotes}
                    onChange={(e) =>
                      setInstallerDraft({ id: qt.id, name: installerName, notes: e.target.value })
                    }
                    placeholder="Acceso, horario, toma eléctrica…"
                    className="h-8 bg-white text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    saving ||
                    (installerName === (qt.installerName ?? '') &&
                      installationNotes === (qt.installationNotes ?? ''))
                  }
                  onClick={async () => {
                    await patchOrder(
                      { installerName, installationNotes },
                      'Datos de instalación guardados'
                    );
                    setInstallerDraft(null);
                  }}
                  className="h-7 text-xs bg-white"
                >
                  {saving && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                  Guardar datos de instalación
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
