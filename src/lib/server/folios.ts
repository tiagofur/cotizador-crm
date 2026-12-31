/* ============================================================
 * Folios consecutivos sin colisiones.
 *
 * Antes se usaba `count + 1`: dos altas al mismo tiempo podían tomar
 * el mismo folio (y una fallaba por el índice único), y el consecutivo
 * no reiniciaba con el año. Ahora cada PREFIJO-AÑO tiene un contador en
 * FolioCounter que se incrementa de forma atómica en SQLite.
 *
 * La primera vez de cada año el contador arranca en el mayor folio ya
 * usado en ese año (así las bases existentes siguen su numeración).
 * Si una alta falla después de tomar su número, queda un hueco: es
 * preferible a repetir un folio.
 * ============================================================ */
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { formatFolio, maxFolioNumber } from '@/lib/folio';
import { businessParts } from '@/lib/business-time';

export interface FolioSource {
  /** Folios del año ya usados (para arrancar el contador). */
  usedInYear: (startsWith: string) => Promise<(string | null)[]>;
  /** ¿Ya existe este folio? Red de seguridad (p. ej. datos importados a mano). */
  taken: (folio: string) => Promise<boolean>;
}

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** `client`: transacción en curso, para que el número solo se gaste si la operación se guarda. */
export async function nextSequentialFolio(
  prefix: string,
  source: FolioSource,
  now = new Date(),
  client: Prisma.TransactionClient = db
): Promise<string> {
  // El año cambia a medianoche de México, no a las 6 p. m. (medianoche UTC del servidor)
  const { year } = businessParts(now);
  const key = `${prefix}-${year}`;

  if (!(await client.folioCounter.findUnique({ where: { key } }))) {
    const start = maxFolioNumber(await source.usedInYear(`${key}-`), prefix, year);
    try {
      await client.folioCounter.create({ data: { key, value: start } });
    } catch (e) {
      // Otra alta simultánea lo creó primero: se usa ese
      if (!isUniqueViolation(e)) throw e;
    }
  }

  for (let attempt = 0; attempt < 50; attempt++) {
    const { value } = await client.folioCounter.update({ where: { key }, data: { value: { increment: 1 } } });
    const folio = formatFolio(prefix, year, value);
    if (!(await source.taken(folio))) return folio;
  }
  throw new Error(`No se pudo asignar un folio ${prefix} libre`);
}
