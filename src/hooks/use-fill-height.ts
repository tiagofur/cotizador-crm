'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Espacio a reservar bajo el elemento: padding inferior del <main> + footer. */
const BOTTOM_RESERVE = 84;
const DESKTOP_QUERY = '(min-width: 1024px)';

type Options = {
  /** `max`: limita la altura (tablas). `height`: fija la altura (kanban). */
  mode?: 'max' | 'height';
  /** Altura mínima en px para que no colapse en ventanas bajas. */
  min?: number;
};

/**
 * Hace que un contenedor con scroll interno ocupe justo el alto restante de la
 * ventana en escritorio, evitando el scroll general de la página.
 * En pantallas < lg no aplica estilos (se conservan las clases responsive).
 */
export function useFillHeight<T extends HTMLElement>({ mode = 'max', min = 280 }: Options = {}) {
  const [node, setNode] = useState<T | null>(null);
  const [size, setSize] = useState<number | null>(null);
  const frame = useRef<number | null>(null);

  const ref = useCallback((el: T | null) => setNode(el), []);

  useEffect(() => {
    if (!node) return;
    const mq = window.matchMedia(DESKTOP_QUERY);

    const measure = () => {
      frame.current = null;
      if (!mq.matches) {
        setSize(null);
        return;
      }
      const top = node.getBoundingClientRect().top + window.scrollY;
      const next = Math.max(min, Math.floor(window.innerHeight - top - BOTTOM_RESERVE));
      setSize((prev) => (prev === next ? prev : next));
    };
    const schedule = () => {
      if (frame.current === null) frame.current = requestAnimationFrame(measure);
    };

    schedule();
    window.addEventListener('resize', schedule);
    mq.addEventListener('change', schedule);
    // El contenido de arriba (filtros, avisos) puede cambiar de alto.
    const ro = new ResizeObserver(schedule);
    ro.observe(document.body);
    return () => {
      window.removeEventListener('resize', schedule);
      mq.removeEventListener('change', schedule);
      ro.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [node, min]);

  const style =
    size === null ? undefined : mode === 'height' ? { height: size } : { maxHeight: size };
  return { ref, style };
}
