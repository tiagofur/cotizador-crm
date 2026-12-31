'use client';

import { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Wrench } from 'lucide-react';
import { INSTALLATION_STATUS_LABELS, type InstallationDTO } from '@/lib/installation-board';
import { OrderInstallationDialog } from '@/components/crm/order-installation-dialog';
import { Button } from '@/components/ui/button';

interface InstallationSectionProps {
  quotationId: string;
  orderCode: string;
  clientName: string;
}

export function InstallationSection({ quotationId, orderCode, clientName }: InstallationSectionProps) {
  const [installation, setInstallation] = useState<InstallationDTO | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/installations', { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!alive) return;
        if (res.ok && Array.isArray(data?.items)) {
          const match = data.items.find(
            (it: { quotationId: string; installation: InstallationDTO | null }) =>
              it.quotationId === quotationId
          );
          setInstallation(match?.installation ?? null);
        }
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      alive = false;
    };
  }, [quotationId]);

  return (
    <div className="rounded-lg border border-violet-200 bg-violet-50/40 p-3 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-violet-900">
          <Wrench className="h-3.5 w-3.5" aria-hidden />
          Instalación programada (fotos y firma)
        </div>
        <Button type="button" variant="outline" size="sm" className="h-7 bg-white text-xs border-violet-200 text-violet-800" onClick={() => setOpen(true)}>
          {installation ? 'Editar / cerrar' : 'Agendar instalación'}
        </Button>
      </div>

      {installation ? (
        <div className="flex flex-wrap items-center gap-3 text-stone-700">
          <span className="font-medium">{INSTALLATION_STATUS_LABELS[installation.status]}</span>
          {installation.scheduledDate && (
            <span className="inline-flex items-center gap-1">
              <Calendar className="h-3 w-3 text-stone-400" />
              {installation.scheduledDate}
              {installation.scheduledTime ? ` ${installation.scheduledTime}` : ''}
            </span>
          )}
          {installation.crew && <span>Cuadrilla: {installation.crew}</span>}
          {installation.photos.length > 0 && <span>{installation.photos.length} foto(s)</span>}
          {installation.signatureUrl && (
            <span className="inline-flex items-center gap-1 text-emerald-700">
              <CheckCircle2 className="h-3 w-3" /> Firmado{installation.signedBy ? ` (${installation.signedBy})` : ''}
            </span>
          )}
        </div>
      ) : (
        <p className="text-stone-500">Sin cita formal de instalación registrada todavía.</p>
      )}

      <OrderInstallationDialog
        open={open}
        onOpenChange={setOpen}
        quotationId={quotationId}
        orderCode={orderCode}
        clientName={clientName}
        initial={installation}
        onSaved={(inst) => setInstallation(inst)}
      />
    </div>
  );
}
