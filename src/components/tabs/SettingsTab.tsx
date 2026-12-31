'use client';

import { useEffect, useMemo, useState } from 'react';
import type { TabProps } from '@/app/page';
import { useAppStore } from '@/lib/store';
import type { SettingsDTO } from '@/lib/types';
import type { TaskPersonDTO } from '@/lib/tasks';
import { toast } from 'sonner';
import { money } from '@/lib/format';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { FinishProfilesCard } from '@/components/settings/finish-profiles-card';
import { BackupManagementCard } from '@/components/settings/backup-management-card';
import { UsersCard } from '@/components/settings/users-card';
import { AuditCard } from '@/components/settings/audit-card';
import {
  Building2,
  CalendarClock,
  SlidersHorizontal,
  TreePine,
  Calculator,
  Scissors,
  Info,
  Save,
  Loader2,
  Users,
  RefreshCw,
  Sparkles,
} from 'lucide-react';

interface FormState {
  companyName: string;
  companyPhone: string;
  companyEmail: string;
  companyAddress: string;
  saleFactor: string;
  ivaPercent: string;
  distributorPercent: string;
  maxTiendaDiscountPct: string;
  laborPerUnit: string;
  countertopFactor: string;
  countertopMultipleM: string;
  stalledThresholdDays: string;
  wastePercentStandard: string;
  wastePercentMaderado: string;
  maderadoMaterialId: string;
  cutCostPerPass: string;
  edgeBandServiceCostMl: string;
  avgCutsPerSheet: string;
  sawKerfMm: string;
  trimMarginMm: string;
  edgeBandThicknessMm: string;
  minRemnantWidthMm: string;
  minRemnantLengthMm: string;
  deliveryDaysCocina: string;
  deliveryDaysMaquila: string;
  quoteValidDays: string;
  taskRuleFollowup: boolean;
  taskRuleDraft: boolean;
  taskRuleExpiring: boolean;
  taskRulePortalRequest: boolean;
  taskRuleDistributorApproval: boolean;
  taskRulePaymentDue: boolean;
  taskRuleWarrantyOpen: boolean;
  taskRuleMeasure: boolean;
  taskDraftDays: string;
  taskExpiringDays: string;
  taskDefaultUserId: string;
  taskSinceDay: string;
}

function toForm(s: SettingsDTO): FormState {
  return {
    companyName: s.companyName ?? '',
    companyPhone: s.companyPhone ?? '',
    companyEmail: s.companyEmail ?? '',
    companyAddress: s.companyAddress ?? '',
    saleFactor: String(s.saleFactor ?? 7.5),
    ivaPercent: String(Math.round((s.ivaRate ?? 0.16) * 10000) / 100),
    distributorPercent: String(Math.round((s.distributorDiscount ?? 0.35) * 10000) / 100),
    maxTiendaDiscountPct: String(Math.round((s.maxTiendaDiscountPercent ?? 0.1) * 10000) / 100),
    laborPerUnit: String(s.laborPerUnit ?? 0),
    countertopFactor: String(s.countertopFactor ?? 4),
    countertopMultipleM: String(s.countertopMultipleM ?? 1.2),
    stalledThresholdDays: String(s.stalledThresholdDays ?? 21),
    wastePercentStandard: String(Math.round(((s.wasteFactorStandard ?? 1) - 1) * 1000) / 10),
    wastePercentMaderado: String(Math.round(((s.wasteFactorMaderado ?? 1) - 1) * 1000) / 10),
    maderadoMaterialId: s.maderadoMaterialId ?? '',
    cutCostPerPass: String(s.cutCostPerPass ?? 0),
    edgeBandServiceCostMl: String(s.edgeBandServiceCostMl ?? 0),
    avgCutsPerSheet: String(s.avgCutsPerSheet ?? 25),
    sawKerfMm: String(s.sawKerfMm ?? 4),
    trimMarginMm: String(s.trimMarginMm ?? 10),
    edgeBandThicknessMm: String(s.edgeBandThicknessMm ?? 1),
    minRemnantWidthMm: String(s.minRemnantWidthMm ?? 400),
    minRemnantLengthMm: String(s.minRemnantLengthMm ?? 600),
    deliveryDaysCocina: String(s.deliveryDaysCocina ?? 30),
    deliveryDaysMaquila: String(s.deliveryDaysMaquila ?? 7),
    quoteValidDays: String(s.quoteValidDays ?? 15),
    taskRuleFollowup: s.taskRuleFollowup ?? true,
    taskRuleDraft: s.taskRuleDraft ?? true,
    taskRuleExpiring: s.taskRuleExpiring ?? true,
    taskRulePortalRequest: s.taskRulePortalRequest ?? true,
    taskRuleDistributorApproval: s.taskRuleDistributorApproval ?? true,
    taskRulePaymentDue: s.taskRulePaymentDue ?? true,
    taskRuleWarrantyOpen: s.taskRuleWarrantyOpen ?? true,
    taskRuleMeasure: s.taskRuleMeasure ?? true,
    taskDraftDays: String(s.taskDraftDays ?? 3),
    taskExpiringDays: String(s.taskExpiringDays ?? 3),
    taskDefaultUserId: s.taskDefaultUserId ?? '__auto__',
    taskSinceDay: s.taskSinceDay ?? '',
  };
}

/** Acepta coma o punto decimal (formato es-MX) */
function parseNum(value: string, fallback: number): number {
  const n = Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

const FORMULAS: { label: string; formula: string }[] = [
  {
    label: 'Costo del tablero',
    formula: 'Costo de hoja ÷ m² de hoja × merma (maderada o estándar)',
  },
  {
    label: 'Costo de una pieza',
    formula: 'm² × costo del tablero + ML de cintilla × costo de cintilla',
  },
  { label: 'Costo del mueble', formula: 'Σ costo de piezas + Σ herrajes' },
  { label: 'Precio de venta', formula: '(Costo + mano de obra por unidad) × Factor de venta' },
  {
    label: 'Cubierta',
    formula: 'ML redondeados al múltiplo × costo/ML × multiplicador de venta',
  },
  { label: 'Subtotal', formula: 'Venta de muebles + venta de cubierta' },
  { label: 'Total con IVA', formula: 'Subtotal × (1 + IVA)' },
  { label: 'Precio distribuidor', formula: 'Total × (1 − descuento distribuidor)' },
  // Maquila
  { label: 'Maquila · tableros', formula: 'Σ tableros × costo de hoja (al costo, sin factor)' },
  { label: 'Maquila · cintilla', formula: 'Σ ML de cintilla × costo de cintilla/ml del material' },
  { label: 'Maquila · corte', formula: 'Pasadas de sierra × tarifa por pasada' },
  { label: 'Maquila · encintado', formula: 'Σ ML de cintilla de todas las líneas × tarifa por ML' },
];

export default function SettingsTab({ onNavigate }: TabProps) {
  void onNavigate;
  const catalog = useAppStore((s) => s.catalog);
  const fetchCatalog = useAppStore((s) => s.fetchCatalog);
  const bumpTasksVersion = useAppStore((s) => s.bumpTasksVersion);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [people, setPeople] = useState<TaskPersonDTO[]>([]);
  const [syncingTasks, setSyncingTasks] = useState(false);

  useEffect(() => {
    if (!catalog) return;
    // Inicializa solo la primera vez; conserva los edits del usuario si el catálogo se refresca
    setForm((prev) => prev ?? toForm(catalog.settings));
  }, [catalog]);

  useEffect(() => {
    fetch('/api/tasks/people', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.people)) setPeople(d.people);
      })
      .catch(() => {});
  }, []);

  const boardMaterials = useMemo(
    () => (catalog ? catalog.materials.filter((m) => m.type === 'TABLERO' && m.active) : []),
    [catalog]
  );

  const selectedMaderado = useMemo(
    () =>
      catalog && form?.maderadoMaterialId
        ? catalog.materials.find((m) => m.id === form.maderadoMaterialId) ?? null
        : null,
    [catalog, form]
  );

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  const handleSave = async () => {
    if (!form) return;

    const saleFactor = parseNum(form.saleFactor, 0);
    const ivaPercent = parseNum(form.ivaPercent, 16);
    const distributorPercent = parseNum(form.distributorPercent, 35);
    const maxTiendaDiscountPct = parseNum(form.maxTiendaDiscountPct, 10);
    const laborPerUnit = parseNum(form.laborPerUnit, 0);
    const countertopFactor = parseNum(form.countertopFactor, 4);
    const countertopMultipleM = parseNum(form.countertopMultipleM, 1.2);
    const stalledThresholdDays = parseNum(form.stalledThresholdDays, 21);
    const wasteStandard = parseNum(form.wastePercentStandard, 0);
    const wasteMaderado = parseNum(form.wastePercentMaderado, 0);
    const cutCostPerPass = parseNum(form.cutCostPerPass, 0);
    const edgeBandServiceCostMl = parseNum(form.edgeBandServiceCostMl, 0);
    const avgCutsPerSheet = parseNum(form.avgCutsPerSheet, 25);
    const sawKerfMm = parseNum(form.sawKerfMm, 4);
    const trimMarginMm = parseNum(form.trimMarginMm, 10);
    const edgeBandThicknessMm = parseNum(form.edgeBandThicknessMm, 1);
    const minRemnantWidthMm = parseNum(form.minRemnantWidthMm, 400);
    const minRemnantLengthMm = parseNum(form.minRemnantLengthMm, 600);
    const deliveryDaysCocina = parseNum(form.deliveryDaysCocina, 30);
    const deliveryDaysMaquila = parseNum(form.deliveryDaysMaquila, 7);
    const quoteValidDays = parseNum(form.quoteValidDays, 15);
    const taskDraftDays = parseNum(form.taskDraftDays, 3);
    const taskExpiringDays = parseNum(form.taskExpiringDays, 3);

    if (!(saleFactor > 0)) {
      toast.error('El factor de venta debe ser mayor a 0.');
      return;
    }
    if (ivaPercent < 0 || ivaPercent > 100) {
      toast.error('El IVA debe estar entre 0% y 100%.');
      return;
    }
    if (distributorPercent < 0 || distributorPercent > 100) {
      toast.error('El descuento distribuidor debe estar entre 0% y 100%.');
      return;
    }
    if (maxTiendaDiscountPct < 0 || maxTiendaDiscountPct > 90) {
      toast.error('El tope de descuento de tienda debe estar entre 0% y 90%.');
      return;
    }
    if (countertopMultipleM <= 0) {
      toast.error('El múltiplo de redondeo de cubierta debe ser mayor a 0.');
      return;
    }
    if (!Number.isInteger(stalledThresholdDays) || stalledThresholdDays < 1 || stalledThresholdDays > 365) {
      toast.error('El umbral de estancamiento debe ser un número entero entre 1 y 365 días.');
      return;
    }
    for (const [label, v] of [['merma estándar', wasteStandard], ['merma maderado', wasteMaderado]] as const) {
      if (v < 0 || v > 200) {
        toast.error(`La ${label} debe estar entre 0% y 200%.`);
        return;
      }
    }
    if (cutCostPerPass < 0 || edgeBandServiceCostMl < 0) {
      toast.error('Las tarifas de maquila no pueden ser negativas.');
      return;
    }
    if (sawKerfMm < 0 || sawKerfMm > 20 || trimMarginMm < 0 || trimMarginMm > 100 || edgeBandThicknessMm < 0 || edgeBandThicknessMm > 10) {
      toast.error('Los parámetros del optimizador fuera de rango (disco 0-20 mm, refilado 0-100 mm, cintilla 0-10 mm).');
      return;
    }
    if (minRemnantWidthMm < 0 || minRemnantLengthMm < 0) {
      toast.error('El umbral de retazo útil no puede ser negativo.');
      return;
    }
    for (const [label, v] of [['plazo de maquila', deliveryDaysMaquila], ['plazo de muebles', deliveryDaysCocina]] as const) {
      if (v < 0 || v > 365) {
        toast.error(`El ${label} debe estar entre 0 y 365 días.`);
        return;
      }
    }
    if (quoteValidDays < 1 || quoteValidDays > 365) {
      toast.error('La vigencia de cotizaciones debe estar entre 1 y 365 días.');
      return;
    }
    if (!Number.isInteger(taskDraftDays) || taskDraftDays < 0 || taskDraftDays > 365) {
      toast.error('Los días para borradores sin enviar deben ser un entero entre 0 y 365.');
      return;
    }
    if (!Number.isInteger(taskExpiringDays) || taskExpiringDays < 0 || taskExpiringDays > 365) {
      toast.error('Los días de aviso por vencimiento deben ser un entero entre 0 y 365.');
      return;
    }
    if (form.taskSinceDay.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(form.taskSinceDay.trim())) {
      toast.error('La fecha inicial de tareas automáticas no es válida.');
      return;
    }
    if (form.companyEmail.trim() && !/^\S+@\S+\.\S+$/.test(form.companyEmail.trim())) {
      toast.error('El correo de la empresa no es válido.');
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: form.companyName.trim() || 'Cotizador de Muebles',
          companyPhone: form.companyPhone.trim(),
          companyEmail: form.companyEmail.trim(),
          companyAddress: form.companyAddress.trim(),
          saleFactor,
          ivaRate: ivaPercent / 100,
          distributorDiscount: distributorPercent / 100,
          maxTiendaDiscountPercent: maxTiendaDiscountPct / 100,
          laborPerUnit,
          countertopFactor,
          countertopMultipleM,
          stalledThresholdDays,
          wasteFactorStandard: 1 + wasteStandard / 100,
          wasteFactorMaderado: 1 + wasteMaderado / 100,
          maderadoMaterialId: form.maderadoMaterialId || null,
          cutCostPerPass,
          edgeBandServiceCostMl,
          avgCutsPerSheet,
          sawKerfMm,
          trimMarginMm,
          edgeBandThicknessMm,
          minRemnantWidthMm: Math.round(minRemnantWidthMm),
          minRemnantLengthMm: Math.round(minRemnantLengthMm),
          deliveryDaysCocina: Math.round(deliveryDaysCocina),
          deliveryDaysMaquila: Math.round(deliveryDaysMaquila),
          quoteValidDays: Math.round(quoteValidDays),
          taskRuleFollowup: form.taskRuleFollowup,
          taskRuleDraft: form.taskRuleDraft,
          taskRuleExpiring: form.taskRuleExpiring,
          taskRulePortalRequest: form.taskRulePortalRequest,
          taskRuleDistributorApproval: form.taskRuleDistributorApproval,
          taskRulePaymentDue: form.taskRulePaymentDue,
          taskRuleWarrantyOpen: form.taskRuleWarrantyOpen,
          taskRuleMeasure: form.taskRuleMeasure,
          taskDraftDays: Math.round(taskDraftDays),
          taskExpiringDays: Math.round(taskExpiringDays),
          taskDefaultUserId:
            form.taskDefaultUserId && form.taskDefaultUserId !== '__auto__'
              ? form.taskDefaultUserId
              : null,
          taskSinceDay: form.taskSinceDay.trim() || null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo guardar la configuración.');
      toast.success('Configuración guardada');
      await fetchCatalog();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar la configuración.');
    } finally {
      setSaving(false);
    }
  };

  const handleSyncTasks = async () => {
    setSyncingTasks(true);
    try {
      const res = await fetch('/api/tasks/sync', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'No se pudo sincronizar las tareas automáticas.');
      bumpTasksVersion();
      toast.success(
        `Sincronización lista: +${data.created ?? 0} creadas, ${data.updated ?? 0} actualizadas, ${data.reopened ?? 0} reabiertas, ${data.closed ?? 0} cerradas.`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al sincronizar tareas automáticas.');
    } finally {
      setSyncingTasks(false);
    }
  };

  if (!form) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Cargando configuración">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            <Skeleton className="h-64 w-full rounded-xl" />
            <Skeleton className="h-72 w-full rounded-xl" />
          </div>
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold">Configuración</h2>
          <p className="text-sm text-stone-500">
            Datos de la empresa y parámetros que alimentan todas las cotizaciones.
          </p>
        </div>
        <Button
          onClick={() => void handleSave()}
          disabled={saving}
          className="w-full bg-brand-600 text-white hover:bg-brand-700 sm:w-auto"
          aria-label="Guardar configuración"
        >
          {saving ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Save className="w-4 h-4" aria-hidden="true" />
          )}
          {saving ? 'Guardando…' : 'Guardar cambios'}
        </Button>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-3 lg:gap-6">
        {/* Columna de formularios */}
        <div className="min-w-0 space-y-4 lg:col-span-2 lg:space-y-6">
          {/* Seguridad y respaldo de datos */}
          <BackupManagementCard />

          {/* Acabados y colores */}
          <FinishProfilesCard />

          {/* Usuarios y accesos (solo ADMIN) */}
          <UsersCard />
          <AuditCard />

          {/* Datos de la empresa */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Datos de la empresa
              </CardTitle>
              <CardDescription>Aparecen en las cotizaciones impresas.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="companyName">Nombre de la empresa</Label>
                <Input
                  id="companyName"
                  value={form.companyName}
                  onChange={(e) => set('companyName', e.target.value)}
                  placeholder="Ej. Carpintería y Muebles a Medida"
                  className="bg-white"
                  autoComplete="organization"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="companyPhone">Teléfono</Label>
                <Input
                  id="companyPhone"
                  type="tel"
                  value={form.companyPhone}
                  onChange={(e) => set('companyPhone', e.target.value)}
                  placeholder="477 123 4567"
                  className="bg-white"
                  autoComplete="tel"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="companyEmail">Correo electrónico</Label>
                <Input
                  id="companyEmail"
                  type="email"
                  value={form.companyEmail}
                  onChange={(e) => set('companyEmail', e.target.value)}
                  placeholder="contacto@empresa.mx"
                  className="bg-white"
                  autoComplete="email"
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="companyAddress">Dirección</Label>
                <Textarea
                  id="companyAddress"
                  rows={2}
                  value={form.companyAddress}
                  onChange={(e) => set('companyAddress', e.target.value)}
                  placeholder="Calle, número, ciudad, estado"
                  className="resize-none bg-white"
                />
              </div>
            </CardContent>
          </Card>

          {/* Parámetros de precio */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <SlidersHorizontal className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Parámetros de precio
              </CardTitle>
              <CardDescription>
                Se aplican en el cotizador y en todas las cotizaciones nuevas.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="saleFactor">Factor de venta</Label>
                <Input
                  id="saleFactor"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.1"
                  value={form.saleFactor}
                  onChange={(e) => set('saleFactor', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Precio = (Costo + MO) × Factor</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ivaRate">IVA (%)</Label>
                <Input
                  id="ivaRate"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="100"
                  step="1"
                  value={form.ivaPercent}
                  onChange={(e) => set('ivaPercent', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Se aplica al subtotal de la cotización</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="distributorDiscount">Descuento distribuidor (%)</Label>
                <Input
                  id="distributorDiscount"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="100"
                  step="1"
                  value={form.distributorPercent}
                  onChange={(e) => set('distributorPercent', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Precio preferente para distribuidores</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="maxTiendaDiscountPct">Tope de descuento tienda (%)</Label>
                <Input
                  id="maxTiendaDiscountPct"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="90"
                  step="0.5"
                  value={form.maxTiendaDiscountPct}
                  onChange={(e) => set('maxTiendaDiscountPct', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Descuentos arriba de este tope requieren aprobación de un administrador
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="laborPerUnit">Mano de obra por unidad (MXN)</Label>
                <Input
                  id="laborPerUnit"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="10"
                  value={form.laborPerUnit}
                  onChange={(e) => set('laborPerUnit', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Se suma al costo de cada mueble</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="countertopFactor">Multiplicador de cubierta</Label>
                <Input
                  id="countertopFactor"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.5"
                  value={form.countertopFactor}
                  onChange={(e) => set('countertopFactor', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Venta de cubierta = costo × multiplicador (predeterminado 4)
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="countertopMultipleM">Múltiplo de cubierta (m)</Label>
                <Input
                  id="countertopMultipleM"
                  type="number"
                  inputMode="decimal"
                  min="0.1"
                  step="0.1"
                  value={form.countertopMultipleM}
                  onChange={(e) => set('countertopMultipleM', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  La cubierta se cobra por ML redondeado a este múltiplo (predeterminado 1.20 m)
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wastePercentStandard">Merma de tableros estándar (%)</Label>
                <Input
                  id="wastePercentStandard"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  value={form.wastePercentStandard}
                  onChange={(e) => set('wastePercentStandard', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Se aplica al calcular costo/m² desde la hoja en materiales no maderados (0% = sin merma)
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wastePercentMaderado">Merma de tableros maderados (%)</Label>
                <Input
                  id="wastePercentMaderado"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  value={form.wastePercentMaderado}
                  onChange={(e) => set('wastePercentMaderado', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Merma al calcular costo/m² desde la hoja en materiales maderados (veta combinada)
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Tarifario de maquila */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Scissors className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Tarifario de maquila
              </CardTitle>
              <CardDescription>
                Servicios que se cobran a carpinteros. Los tableros y la cintilla se venden al costo
                capturado en el Catálogo.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cutCostPerPass">Corte por pasada de sierra (MXN)</Label>
                <Input
                  id="cutCostPerPass"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  value={form.cutCostPerPass}
                  onChange={(e) => set('cutCostPerPass', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Se cobra por cada pasada de la escuadradora (cantidad capturada en el cotizador)
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edgeBandServiceCostMl">Encintado por metro (MXN/ml)</Label>
                <Input
                  id="edgeBandServiceCostMl"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  value={form.edgeBandServiceCostMl}
                  onChange={(e) => set('edgeBandServiceCostMl', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Servicio de canteado; se aplica a la suma de metros de cintilla de todas las líneas
                </p>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="avgCutsPerSheet">Pasadas promedio por tablero (solicitudes del portal)</Label>
                <Input
                  id="avgCutsPerSheet"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  value={form.avgCutsPerSheet}
                  onChange={(e) => set('avgCutsPerSheet', e.target.value)}
                  className="bg-white sm:max-w-40"
                />
                <p className="text-xs text-stone-500">
                  Estima los cortes de una solicitud del portal (Σ tableros × promedio) hasta que la tienda capture
                  las pasadas reales
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Optimización de corte */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <SlidersHorizontal className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Optimización de corte
              </CardTitle>
              <CardDescription>
                Parámetros con los que el optimizador arma los tableros en la pestaña Optimización;
                cada pestaña permite ajustarlos por documento.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="sawKerfMm">Disco de sierra / kerf (mm)</Label>
                <Input
                  id="sawKerfMm"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.5"
                  value={form.sawKerfMm}
                  onChange={(e) => set('sawKerfMm', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Material que desaparece en cada pasada</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="trimMarginMm">Refilado por lado (mm)</Label>
                <Input
                  id="trimMarginMm"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  value={form.trimMarginMm}
                  onChange={(e) => set('trimMarginMm', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Se recorta del perímetro de cada hoja</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edgeBandThicknessMm">Espesor de cintilla (mm)</Label>
                <Input
                  id="edgeBandThicknessMm"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.1"
                  value={form.edgeBandThicknessMm}
                  onChange={(e) => set('edgeBandThicknessMm', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Se descuenta del crudo de piezas con canto</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="minRemnantWidthMm">Retazo útil · ancho mín. (mm)</Label>
                <Input
                  id="minRemnantWidthMm"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="10"
                  value={form.minRemnantWidthMm}
                  onChange={(e) => set('minRemnantWidthMm', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Lo que se regresa al almacén no cuenta como merma</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="minRemnantLengthMm">Retazo útil · largo mín. (mm)</Label>
                <Input
                  id="minRemnantLengthMm"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="10"
                  value={form.minRemnantLengthMm}
                  onChange={(e) => set('minRemnantLengthMm', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Ej. 600 × 400 mm en cualquier orientación</p>
              </div>
            </CardContent>
          </Card>

          {/* Plazos de entrega */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarClock className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Plazos de entrega
              </CardTitle>
              <CardDescription>
                Fecha estimada que se asigna a cada documento nuevo; puedes cambiarla por documento.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="deliveryDaysMaquila">Maquila (días)</Label>
                <Input
                  id="deliveryDaysMaquila"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="365"
                  step="1"
                  value={form.deliveryDaysMaquila}
                  onChange={(e) => set('deliveryDaysMaquila', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Predeterminado 7 días naturales</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="deliveryDaysCocina">Muebles armados (días)</Label>
                <Input
                  id="deliveryDaysCocina"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="365"
                  step="1"
                  value={form.deliveryDaysCocina}
                  onChange={(e) => set('deliveryDaysCocina', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">Predeterminado 30 días naturales</p>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="quoteValidDays">Vigencia de cotizaciones (días)</Label>
                <Input
                  id="quoteValidDays"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max="365"
                  step="1"
                  value={form.quoteValidDays}
                  onChange={(e) => set('quoteValidDays', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Días de vigencia que se congelan al marcar una cotización como Enviada (predeterminado 15 días)
                </p>
              </div>
            </CardContent>
          </Card>

          {/* CRM: seguimiento */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="w-4 h-4 text-amber-600" aria-hidden="true" />
                CRM · Seguimiento de clientes
              </CardTitle>
              <CardDescription>
                Controla cuándo se considera que un cliente está estancado.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="stalledThresholdDays">Umbral de estancamiento (días)</Label>
                <Input
                  id="stalledThresholdDays"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max="365"
                  step="1"
                  value={form.stalledThresholdDays}
                  onChange={(e) => set('stalledThresholdDays', e.target.value)}
                  className="bg-white"
                />
                <p className="text-xs text-stone-500">
                  Un cliente en etapa activa sin interacciones por más de estos días aparece como
                  «estancado» en Reportes y suma al contador naranja (predeterminado 21).
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Tareas automáticas */}
          <Card>
            <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Sparkles className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  Tareas automáticas
                </CardTitle>
                <CardDescription>
                  Reglas idempotentes que generan, mueven y cierran tareas sin duplicados y
                  respetando cancelaciones manuales.
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleSyncTasks()}
                disabled={syncingTasks}
                className="shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncingTasks ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {syncingTasks ? 'Sincronizando…' : 'Sincronizar ahora'}
              </Button>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ['taskRuleFollowup', 'Seguimientos de clientes', 'Clientes activos con próximo seguimiento (excluye Perdido).'],
                    ['taskRuleDraft', 'Borradores sin enviar', 'Cotizaciones en borrador tras los días configurados.'],
                    ['taskRuleExpiring', 'Cotizaciones por vencer', 'Cotizaciones enviadas cuya vigencia está próxima o vencida.'],
                    ['taskRulePortalRequest', 'Solicitudes del portal', 'Pre-cotizaciones recibidas desde el portal de clientes.'],
                    ['taskRuleDistributorApproval', 'Ventas de distribuidor', 'Proyectos en revisión de fábrica (POR_APROBAR).'],
                    ['taskRulePaymentDue', 'Vencimientos de cobro', 'Pagos pactados próximos (3 días) o vencidos con saldo.'],
                    ['taskRuleWarrantyOpen', 'Incidencias posventa', 'Casos abiertos sin fecha programada de atención.'],
                    ['taskRuleMeasure', 'Levantamientos en obra', 'Visitas de medición programadas para proyectos de cocinas.'],
                  ] as const
                ).map(([key, label, hint]) => (
                  <div
                    key={key}
                    className="flex items-start justify-between gap-3 rounded-lg border border-stone-200 bg-stone-50/70 p-3"
                  >
                    <div className="space-y-0.5">
                      <Label htmlFor={key} className="text-sm font-medium text-stone-800">
                        {label}
                      </Label>
                      <p className="text-xs text-stone-500">{hint}</p>
                    </div>
                    <Switch
                      id={key}
                      checked={form[key]}
                      onCheckedChange={(checked) => set(key, checked)}
                      aria-label={label}
                    />
                  </div>
                ))}
              </div>

              <Separator />

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="taskDraftDays">Días para borrador sin enviar</Label>
                  <Input
                    id="taskDraftDays"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max="365"
                    step="1"
                    value={form.taskDraftDays}
                    onChange={(e) => set('taskDraftDays', e.target.value)}
                    className="bg-white"
                  />
                  <p className="text-xs text-stone-500">Predeterminado 3 días desde la última edición.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="taskExpiringDays">Días de aviso de vencimiento</Label>
                  <Input
                    id="taskExpiringDays"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max="365"
                    step="1"
                    value={form.taskExpiringDays}
                    onChange={(e) => set('taskExpiringDays', e.target.value)}
                    className="bg-white"
                  />
                  <p className="text-xs text-stone-500">Predeterminado 3 días antes de vencer.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="taskDefaultUserId">Responsable por omisión</Label>
                  <Select
                    value={form.taskDefaultUserId}
                    onValueChange={(v) => set('taskDefaultUserId', v)}
                  >
                    <SelectTrigger id="taskDefaultUserId" className="w-full bg-white">
                      <SelectValue placeholder="Primer administrador activo" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__auto__">Primer administrador activo</SelectItem>
                      {people.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name} ({p.role})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-stone-500">Se usa cuando el cliente no tiene responsable asignado.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="taskSinceDay">Ignorar registros anteriores a</Label>
                  <Input
                    id="taskSinceDay"
                    type="date"
                    value={form.taskSinceDay}
                    onChange={(e) => set('taskSinceDay', e.target.value)}
                    className="bg-white"
                  />
                  <p className="text-xs text-stone-500">
                    Si queda vacío, el motor usa los últimos 30 días automáticamente al activarse.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Acabado maderado */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <TreePine className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Acabado maderado
              </CardTitle>
              <CardDescription>
                Material con el que se calculan todas las piezas en el acabado MADERADO.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="maderadoMaterialId">Material maderado</Label>
                <Select
                  value={form.maderadoMaterialId}
                  onValueChange={(v) => set('maderadoMaterialId', v)}
                >
                  <SelectTrigger
                    id="maderadoMaterialId"
                    className="w-full bg-white"
                    aria-label="Material para el acabado maderado"
                  >
                    <SelectValue placeholder="Selecciona un tablero…" />
                  </SelectTrigger>
                  <SelectContent>
                    {boardMaterials.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                        {m.thickness ? ` · ${m.thickness}` : ''} — {money(m.costPerM2)}/m²
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-stone-500">
                  En el acabado MADERADO todas las piezas se calculan con este material, sin importar
                  el tablero original del despiece.
                </p>
              </div>
              {selectedMaderado && (
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-3">
                  <p className="text-sm font-medium text-stone-800">{selectedMaderado.name}</p>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {money(selectedMaderado.costPerM2)} / m²
                    {selectedMaderado.edgeBandCostMl != null && (
                      <> · cintilla {money(selectedMaderado.edgeBandCostMl)} / ML</>
                    )}
                    {selectedMaderado.thickness && <> · {selectedMaderado.thickness}</>}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Lateral: cómo se calcula */}
        <Card className="h-fit min-w-0 lg:sticky lg:top-18 lg:self-start">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Calculator className="w-4 h-4 text-amber-600" aria-hidden="true" />
              Cómo se calcula
            </CardTitle>
            <CardDescription>Fórmulas que aplican en cotizador y cotizaciones.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-3">
              {FORMULAS.map((f) => (
                <li key={f.label}>
                  <p className="text-sm font-medium text-stone-800">{f.label}</p>
                  <p className="mt-0.5 font-mono text-xs leading-relaxed text-stone-500">
                    {f.formula}
                  </p>
                </li>
              ))}
            </ul>
            <Separator className="my-4" />
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <p className="text-xs leading-relaxed text-amber-800">
                Los precios se calculan en vivo desde los despieces: al guardar, el cotizador y las
                cotizaciones nuevas reflejan los cambios de inmediato.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
