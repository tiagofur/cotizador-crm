'use client';

/* Hook de sesión: una consulta a /api/auth/session por carga de página.
 * Nunca se queda cargando para siempre: la consulta tiene tiempo límite y,
 * si falla, `error` lo dice para ofrecer reintentar. */

import { useCallback, useEffect, useState } from 'react';
import type { SessionUserDTO } from '@/lib/types';

const SESSION_TIMEOUT_MS = 10_000;

export interface SessionState {
  user: SessionUserDTO | null;
  /** true mientras aún no existe ningún usuario en la BD (primer arranque) */
  needsBootstrap: boolean;
  companyName: string | null;
  loading: boolean;
  /** No se pudo consultar la sesión (sin conexión, servidor caído o sin respuesta a tiempo) */
  error: boolean;
  /** Vuelve a consultar la sesión (p. ej. tras cambiar la contraseña temporal) */
  refresh: () => Promise<void>;
}

export function useSession(): SessionState {
  const [state, setState] = useState({
    user: null as SessionUserDTO | null,
    needsBootstrap: false,
    companyName: null as string | null,
    loading: true,
    error: false,
  });

  const apply = useCallback((data: Omit<SessionState, 'loading' | 'error' | 'refresh'>) => {
    setState({
      user: data.user ?? null,
      needsBootstrap: !!data.needsBootstrap,
      companyName: data.companyName ?? null,
      loading: false,
      error: false,
    });
  }, []);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SESSION_TIMEOUT_MS);
    fetch('/api/auth/session', { cache: 'no-store', signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((data: Omit<SessionState, 'loading' | 'error' | 'refresh'>) => {
        if (alive) apply(data);
      })
      .catch(() => {
        if (alive) setState((s) => ({ ...s, user: null, loading: false, error: true }));
      })
      .finally(() => clearTimeout(timer));
    return () => {
      alive = false;
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [apply]);

  const refresh = useCallback(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SESSION_TIMEOUT_MS);
    try {
      const r = await fetch('/api/auth/session', { cache: 'no-store', signal: ctrl.signal });
      if (!r.ok) throw new Error(String(r.status));
      apply(await r.json());
    } catch {
      setState((s) => ({ ...s, user: null, loading: false, error: true }));
    } finally {
      clearTimeout(timer);
    }
  }, [apply]);

  return { ...state, refresh };
}

/** A dónde mandar al usuario según su rol tras iniciar sesión. */
export function homeForRole(role: string): string {
  return role === 'CLIENTE' || role === 'DISTRIBUIDOR' ? '/portal' : '/';
}

/** Ir al login con navegación completa: no depende del router del cliente (que puede fallar
 * en una pestaña abierta desde antes de un despliegue). */
export function hardRedirectToLogin(): void {
  window.location.replace(`${window.location.origin}/login`);
}
