import { db } from '@/lib/db';
import type { SessionUserDTO } from '@/lib/types';

/** Registro de un cambio de estado para la bitácora del documento. Va dentro de la misma
 *  transacción que el cambio, para que nunca quede un cambio sin registro (ni al revés). */
export function statusLogCreate(
  quotationId: string,
  fromStatus: string | null,
  toStatus: string,
  user: Pick<SessionUserDTO, 'id' | 'name'> | null,
  reason: string | null = null
) {
  return db.quotationStatusLog.create({
    data: {
      quotationId,
      fromStatus,
      toStatus,
      reason,
      byName: user?.name ?? null,
      userId: user?.id ?? null,
    },
  });
}
