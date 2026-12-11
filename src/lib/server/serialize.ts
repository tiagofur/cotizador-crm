/* Serializa las escrituras que revisan antes de escribir (p. ej. «no entregar más de lo pendiente»).
   SQLite admite un solo escritor: dos transacciones que leen y luego escriben a la vez pueden
   chocar y fallar en vez de esperar su turno. Aquí se ponen en fila por clave (un pedido) dentro del
   proceso y, si aun así hay un choque pasajero, se reintenta unas veces. */

const tails = new Map<string, Promise<unknown>>();

/** Ejecuta `fn` cuando terminen las anteriores con la misma clave */
export async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const tail = prev.then(() => gate);
  tails.set(key, tail);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/** Choque pasajero de escritura: base ocupada, conflicto de transacción o transacción que no arrancó a tiempo */
export function isTransientDbError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const { code, message } = e as { code?: string; message?: string };
  if (code === 'P2034' || code === 'P2028') return true;
  return /database is locked|SQLITE_BUSY|SQLITE_LOCKED|write conflict|deadlock/i.test(message ?? '');
}

/** Reintenta `fn` unas veces si falla por un choque pasajero de escritura */
export async function retryTransient<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !isTransientDbError(e)) throw e;
      await new Promise((r) => setTimeout(r, 25 * i));
    }
  }
}
