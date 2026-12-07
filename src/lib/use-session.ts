'use client';

/* Hook de sesión: una consulta a /api/auth/session por carga de página. */

import { useCallback, useEffect, useState } from 'react';
import type { SessionUserDTO } from '@/lib/types';

export interface SessionState {
  user: SessionUserDTO | null;
  /** true mientras aún no existe ningún usuario en la BD (primer arranque) */
  needsBootstrap: boolean;
  companyName: string | null;
  loading: boolean;
  /** Vuelve a consultar la sesión (p. ej. tras cambiar la contraseña temporal) */
  refresh: () => Promise<void>;
}

export function useSession(): SessionState {
  const [state, setState] = useState({
    user: null as SessionUserDTO | null,
    needsBootstrap: false,
    companyName: null as string | null,
    loading: true,
  });

  const apply = useCallback((data: Omit<SessionState, 'loading' | 'refresh'>) => {
    setState({ ...data, loading: false });
  }, []);

  useEffect(() => {
    let alive = true;
    fetch('/api/auth/session', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data: Omit<SessionState, 'loading' | 'refresh'>) => {
        if (alive) apply(data);
      })
      .catch(() => {
        if (alive) setState((s) => ({ ...s, loading: false }));
      });
    return () => {
      alive = false;
    };
  }, [apply]);

  const refresh = useCallback(async () => {
    try {
      apply(await (await fetch('/api/auth/session', { cache: 'no-store' })).json());
    } catch {
      setState((s) => ({ ...s, loading: false }));
    }
  }, [apply]);

  return { ...state, refresh };
}

/** A dónde mandar al usuario según su rol tras iniciar sesión. */
export function homeForRole(role: string): string {
  return role === 'CLIENTE' || role === 'DISTRIBUIDOR' ? '/portal' : '/';
}
