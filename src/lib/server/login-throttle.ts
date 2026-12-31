/* ============================================================
 * Límite de intentos de inicio de sesión.
 *
 * En memoria: la app corre en un solo proceso (standalone). Si se
 * reinicia el servidor, los contadores vuelven a cero, lo cual es
 * aceptable para frenar adivinanzas de contraseña.
 *
 * - Por usuario: 5 fallos en 15 min bloquean ese usuario 15 min.
 * - Por IP: 20 fallos en 15 min bloquean esa IP 15 min (frena probar
 *   muchos usuarios desde un mismo lugar).
 * Un acceso correcto borra los fallos del usuario (no los de la IP).
 * ============================================================ */

export const WINDOW_MS = 15 * 60 * 1000;
export const MAX_PER_IDENTIFIER = 5;
export const MAX_PER_IP = 20;

interface Bucket {
  failures: number[];
  lockedUntil: number;
}

export class LoginThrottle {
  private buckets = new Map<string, Bucket>();

  constructor(private now: () => number = Date.now) {}

  private bucket(key: string): Bucket {
    let b = this.buckets.get(key);
    if (!b) {
      b = { failures: [], lockedUntil: 0 };
      this.buckets.set(key, b);
    }
    return b;
  }

  private keys(identifier: string, ip: string | null) {
    const keys: { key: string; max: number }[] = [{ key: `id:${identifier.trim().toLowerCase()}`, max: MAX_PER_IDENTIFIER }];
    if (ip) keys.push({ key: `ip:${ip}`, max: MAX_PER_IP });
    return keys;
  }

  /** Segundos que faltan para poder reintentar, o 0 si se permite. */
  retryAfter(identifier: string, ip: string | null): number {
    const t = this.now();
    let wait = 0;
    for (const { key } of this.keys(identifier, ip)) {
      const b = this.buckets.get(key);
      if (b && b.lockedUntil > t) wait = Math.max(wait, Math.ceil((b.lockedUntil - t) / 1000));
    }
    return wait;
  }

  recordFailure(identifier: string, ip: string | null): void {
    const t = this.now();
    for (const { key, max } of this.keys(identifier, ip)) {
      const b = this.bucket(key);
      b.failures = b.failures.filter((at) => t - at < WINDOW_MS);
      b.failures.push(t);
      if (b.failures.length >= max) {
        b.lockedUntil = t + WINDOW_MS;
        b.failures = [];
      }
    }
    this.prune(t);
  }

  recordSuccess(identifier: string): void {
    this.buckets.delete(`id:${identifier.trim().toLowerCase()}`);
  }

  /** Evita que el mapa crezca sin límite con usuarios inventados. */
  private prune(t: number) {
    if (this.buckets.size < 5000) return;
    for (const [key, b] of this.buckets) {
      if (b.lockedUntil <= t && b.failures.every((at) => t - at >= WINDOW_MS)) this.buckets.delete(key);
    }
  }
}

// Una instancia por proceso, compartida entre rutas (y entre recargas en desarrollo)
const g = globalThis as unknown as { __loginThrottle?: LoginThrottle };
export const loginThrottle = (g.__loginThrottle ??= new LoginThrottle());

/** IP del cliente: la que agrega el proxy más cercano (Caddy), o null si no hay proxy. */
export function clientIp(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.headers.get('x-real-ip')?.trim() || null;
}

export function lockedMessage(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Demasiados intentos fallidos. Espera ${minutes} minuto${minutes === 1 ? '' : 's'} e inténtalo de nuevo.`;
}
