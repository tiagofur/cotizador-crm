'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/lib/use-session';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AlertCircle, History, RefreshCw } from 'lucide-react';

interface AuditEntry {
  id: string;
  userRole: string;
  userName: string;
  action: string;
  entity: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

const ACTION_LABELS: Record<string, string> = {
  PAYMENT_CREATED: 'Cobro registrado',
  PAYMENT_REVERSED: 'Cobro revertido',
  DELIVERY_CREATED: 'Entrega registrada',
  DELIVERY_ADJUSTED: 'Ajuste de entrega',
  WARRANTY_CASE_OPENED: 'Garantía abierta',
  WARRANTY_CASE_UPDATED: 'Garantía actualizada',
  WARRANTY_CASE_RESOLVED: 'Garantía resuelta',
  QUOTATION_STATUS_CHANGED: 'Cambio de estado',
  QUOTATION_RENEWED: 'Vigencia renovada',
  DISCOUNT_APPROVED: 'Descuento aprobado',
  DISCOUNT_REJECTED: 'Descuento rechazado',
  QUOTATION_DELETED: 'Documento eliminado',
  ORDER_CREATED: 'Pedido generado',
  QUOTATION_REJECTED: 'Solicitud rechazada',
  USER_CREATED: 'Usuario creado',
  USER_UPDATED: 'Usuario actualizado',
  USER_DEACTIVATED: 'Usuario desactivado',
  PASSWORD_CHANGED: 'Contraseña cambiada',
  SETTINGS_UPDATED: 'Configuración guardada',
  BACKUP_CREATED: 'Respaldo creado',
  BACKUP_RESTORED: 'Base restaurada',
};

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Admin',
  TIENDA: 'Tienda',
  CLIENTE: 'Cliente',
  DISTRIBUIDOR: 'Distribuidor',
  SISTEMA: 'Sistema',
};

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AuditCard() {
  const { user } = useSession();
  const isAdmin = user?.role === 'ADMIN';

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/audit?limit=50', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'No se pudo cargar la bitácora de auditoría.');
      }
      setEntries(Array.isArray(data?.entries) ? data.entries : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar la bitácora de auditoría.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    void loadEntries();
  }, [isAdmin, loadEntries]);

  if (!isAdmin) return null;

  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4 text-amber-600" aria-hidden="true" />
            Bitácora de auditoría
          </CardTitle>
          <CardDescription>
            Registro de solo lectura de las últimas 50 acciones sensibles del sistema.
          </CardDescription>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadEntries()}
          disabled={loading}
          aria-label="Actualizar bitácora de auditoría"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Actualizar
        </Button>
      </CardHeader>
      <CardContent>
        {loading && entries.length === 0 ? (
          <div className="space-y-2" aria-busy="true" aria-label="Cargando bitácora de auditoría">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {error}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 border-red-200 text-xs text-red-700 hover:bg-red-100"
              onClick={() => void loadEntries()}
            >
              Reintentar
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <p className="py-6 text-center text-sm text-stone-500">
            Sin registros de auditoría todavía.
          </p>
        ) : (
          <div className="max-h-96 overflow-auto rounded-lg border border-stone-200">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-stone-50">
                <TableRow className="hover:bg-stone-50">
                  <TableHead className="whitespace-nowrap text-xs">Fecha</TableHead>
                  <TableHead className="whitespace-nowrap text-xs">Usuario</TableHead>
                  <TableHead className="whitespace-nowrap text-xs">Acción</TableHead>
                  <TableHead className="text-xs">Detalle</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="whitespace-nowrap text-xs text-stone-500">
                      {formatDateTime(entry.createdAt)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      <span className="font-medium text-stone-800">{entry.userName}</span>{' '}
                      <Badge variant="outline" className="text-[10px]">
                        {ROLE_LABELS[entry.userRole] ?? entry.userRole}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs font-medium text-stone-700">
                      {ACTION_LABELS[entry.action] ?? entry.action}
                    </TableCell>
                    <TableCell className="text-xs text-stone-600">{entry.summary}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
