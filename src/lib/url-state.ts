export const URL_STATE_EVENT = 'nahu:url-state';

export interface UrlState {
  tab: string | null;
  sub: string | null;
  cot: string | null;
  cli: string | null;
}

const KNOWN_KEYS = ['tab', 'sub', 'cot', 'cli'] as const;

function cleanParam(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parses URL query state (`?tab=&sub=&cot=&cli=`), falling back to legacy
 * `#hash` navigation for `tab` when `?tab=` is absent.
 */
export function parseUrlState(search: string, hash = ''): UrlState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const queryTab = cleanParam(params.get('tab'));
  const legacyHashTab = cleanParam(hash.replace(/^#/, ''));
  return {
    tab: queryTab ?? legacyHashTab,
    sub: cleanParam(params.get('sub')),
    cot: cleanParam(params.get('cot')),
    cli: cleanParam(params.get('cli')),
  };
}

/**
 * Builds a normalized search string (`?tab=...` or `""`) preserving any
 * unrelated query params present in `currentSearch`.
 */
export function buildSearch(patch: Partial<UrlState>, currentSearch = ''): string {
  const params = new URLSearchParams(currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch);

  for (const key of KNOWN_KEYS) {
    if (!(key in patch)) continue;
    const value = cleanParam(patch[key]);
    if (value === null) {
      params.delete(key);
    } else {
      params.set(key, value);
    }
  }

  // Keep the root URL clean when only the default tab is active.
  if (params.get('tab') === 'inicio' && !params.has('sub') && !params.has('cot') && !params.has('cli')) {
    params.delete('tab');
  }

  const out = params.toString();
  return out ? `?${out}` : '';
}

export function readUrlState(): UrlState {
  if (typeof window === 'undefined') {
    return { tab: null, sub: null, cot: null, cli: null };
  }
  return parseUrlState(window.location.search, window.location.hash);
}

/**
 * Updates browser URL query parameters using `pushState` (default) or
 * `replaceState`, clears any legacy `#hash`, and emits `URL_STATE_EVENT`
 * when the URL actually changes.
 */
export function updateUrlState(
  patch: Partial<UrlState>,
  options: { replace?: boolean } = {}
): void {
  if (typeof window === 'undefined') return;
  const nextSearch = buildSearch(patch, window.location.search);
  const nextUrl = `${window.location.pathname}${nextSearch}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  if (nextUrl === currentUrl) return;

  if (options.replace) {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }

  window.dispatchEvent(new CustomEvent(URL_STATE_EVENT, { detail: readUrlState() }));
}
