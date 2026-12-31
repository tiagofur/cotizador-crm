import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { recordAuditFromReq } from '@/lib/server/audit';
import { isValidDueDate } from '@/lib/tasks';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  let settings = await db.settings.findUnique({ where: { id: 'default' } });
  if (!settings) {
    settings = await db.settings.create({ data: { id: 'default' } });
  }
  return NextResponse.json(settings);
}

class SettingsValidationError extends Error {}

/** Número dentro de un rango; vacío = no tocar. Con estos parámetros se calcula cada precio:
 *  un cero o un texto colado dejarían cotizaciones en $0. */
function numberIn(
  body: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  label: string
): number | undefined {
  if (body[key] === undefined || body[key] === null || body[key] === '') return undefined;
  const n = Number(body[key]);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new SettingsValidationError(`${label} debe ser un número entre ${min} y ${max}`);
  }
  return n;
}

function booleanFlag(body: Record<string, unknown>, key: string): boolean | undefined {
  if (body[key] === undefined) return undefined;
  return Boolean(body[key]);
}

export async function PUT(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    let taskDefaultUserId: string | null | undefined = undefined;
    if (body.taskDefaultUserId !== undefined) {
      const raw = typeof body.taskDefaultUserId === 'string' ? body.taskDefaultUserId.trim() : '';
      if (!raw) {
        taskDefaultUserId = null;
      } else {
        const validUser = await db.user.findFirst({
          where: { id: raw, active: true, role: { in: ['ADMIN', 'TIENDA'] } },
          select: { id: true },
        });
        if (!validUser) {
          throw new SettingsValidationError('El usuario responsable por omisión no es válido o está inactivo');
        }
        taskDefaultUserId = validUser.id;
      }
    }
    let taskSinceDay: string | null | undefined = undefined;
    if (body.taskSinceDay !== undefined) {
      const raw = typeof body.taskSinceDay === 'string' ? body.taskSinceDay.trim() : '';
      if (!raw) {
        taskSinceDay = null;
      } else {
        if (!isValidDueDate(raw)) {
          throw new SettingsValidationError('La fecha inicial de tareas automáticas debe usar el formato AAAA-MM-DD');
        }
        taskSinceDay = raw;
      }
    }
    const taskDraftDaysRaw = numberIn(body, 'taskDraftDays', 0, 365, 'Los días de borrador');
    const taskExpiringDaysRaw = numberIn(body, 'taskExpiringDays', 0, 365, 'Los días de vencimiento próximo');
    const settings = await db.settings.update({
      where: { id: 'default' },
      data: {
        companyName: body.companyName !== undefined ? String(body.companyName).trim() : undefined,
        companyPhone: body.companyPhone !== undefined ? body.companyPhone : undefined,
        companyEmail: body.companyEmail !== undefined ? body.companyEmail : undefined,
        companyAddress: body.companyAddress !== undefined ? body.companyAddress : undefined,
        saleFactor: numberIn(body, 'saleFactor', 0.01, 100, 'El factor de venta'),
        ivaRate: numberIn(body, 'ivaRate', 0, 1, 'El IVA (en decimal; 16% = 0.16)'),
        distributorDiscount: numberIn(
          body,
          'distributorDiscount',
          0,
          1,
          'El descuento de distribuidor (en decimal; 35% = 0.35)'
        ),
        maxTiendaDiscountPercent: numberIn(
          body,
          'maxTiendaDiscountPercent',
          0,
          0.9,
          'El tope de descuento de tienda (en decimal; 10% = 0.10)'
        ),
        laborPerUnit: numberIn(body, 'laborPerUnit', 0, 1000000, 'La mano de obra por unidad'),
        countertopMultipleM: numberIn(body, 'countertopMultipleM', 0.01, 100, 'El múltiplo de cubierta'),
        countertopFactor: numberIn(body, 'countertopFactor', 0.01, 100, 'El multiplicador de cubierta'),
        currency: body.currency !== undefined ? String(body.currency) : undefined,
        stalledThresholdDays:
          body.stalledThresholdDays !== undefined
            ? Math.max(1, Math.min(365, Math.round(Number(body.stalledThresholdDays) || 0)))
            : undefined,
        wasteFactorStandard:
          body.wasteFactorStandard !== undefined
            ? Math.max(1, Math.min(3, Number(body.wasteFactorStandard) || 1))
            : undefined,
        wasteFactorMaderado:
          body.wasteFactorMaderado !== undefined
            ? Math.max(1, Math.min(3, Number(body.wasteFactorMaderado) || 1))
            : undefined,
        maderadoMaterialId: body.maderadoMaterialId !== undefined ? body.maderadoMaterialId : undefined,
        cutCostPerPass: body.cutCostPerPass !== undefined ? Math.max(0, Number(body.cutCostPerPass) || 0) : undefined,
        edgeBandServiceCostMl:
          body.edgeBandServiceCostMl !== undefined ? Math.max(0, Number(body.edgeBandServiceCostMl) || 0) : undefined,
        avgCutsPerSheet:
          body.avgCutsPerSheet !== undefined ? Math.max(0, Number(body.avgCutsPerSheet) || 0) : undefined,
        deliveryDaysCocina:
          body.deliveryDaysCocina !== undefined
            ? Math.max(0, Math.min(365, Math.round(Number(body.deliveryDaysCocina) || 0)))
            : undefined,
        deliveryDaysMaquila:
          body.deliveryDaysMaquila !== undefined
            ? Math.max(0, Math.min(365, Math.round(Number(body.deliveryDaysMaquila) || 0)))
            : undefined,
        quoteValidDays:
          body.quoteValidDays !== undefined
            ? Math.max(1, Math.min(365, Math.round(Number(body.quoteValidDays) || 15)))
            : undefined,
        sawKerfMm: body.sawKerfMm !== undefined ? Math.max(0, Math.min(20, Number(body.sawKerfMm) || 0)) : undefined,
        trimMarginMm: body.trimMarginMm !== undefined ? Math.max(0, Math.min(100, Number(body.trimMarginMm) || 0)) : undefined,
        edgeBandThicknessMm:
          body.edgeBandThicknessMm !== undefined ? Math.max(0, Math.min(10, Number(body.edgeBandThicknessMm) || 0)) : undefined,
        minRemnantWidthMm:
          body.minRemnantWidthMm !== undefined ? Math.max(0, Math.min(2000, Number(body.minRemnantWidthMm) || 0)) : undefined,
        minRemnantLengthMm:
          body.minRemnantLengthMm !== undefined ? Math.max(0, Math.min(3000, Number(body.minRemnantLengthMm) || 0)) : undefined,
        taskRuleFollowup: booleanFlag(body, 'taskRuleFollowup'),
        taskRuleDraft: booleanFlag(body, 'taskRuleDraft'),
        taskRuleExpiring: booleanFlag(body, 'taskRuleExpiring'),
        taskRulePortalRequest: booleanFlag(body, 'taskRulePortalRequest'),
        taskRuleDistributorApproval: booleanFlag(body, 'taskRuleDistributorApproval'),
        taskRulePaymentDue: booleanFlag(body, 'taskRulePaymentDue'),
        taskRuleWarrantyOpen: booleanFlag(body, 'taskRuleWarrantyOpen'),
        taskRuleMeasure: booleanFlag(body, 'taskRuleMeasure'),
        taskDraftDays: taskDraftDaysRaw !== undefined ? Math.round(taskDraftDaysRaw) : undefined,
        taskExpiringDays: taskExpiringDaysRaw !== undefined ? Math.round(taskExpiringDaysRaw) : undefined,
        taskDefaultUserId,
        taskSinceDay,
      },
    });
    await recordAuditFromReq(req, {
      action: 'SETTINGS_UPDATED',
      entity: 'Settings',
      entityId: 'default',
      summary: 'Configuración general actualizada',
    });
    return NextResponse.json(settings);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof SettingsValidationError ? e.message : 'Error al guardar configuración' },
      { status: 400 }
    );
  }
}
