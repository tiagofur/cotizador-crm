/* Unit tests for URL navigation helpers (src/lib/url-state.ts).
   Run: bun scripts/e2e-url-state.ts */
import assert from 'node:assert/strict';
import {
  buildSearch,
  parseUrlState,
  readUrlState,
  updateUrlState,
  URL_STATE_EVENT,
} from '@/lib/url-state';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok — ${name}`);
}

check('parseUrlState reads query params cleanly', () => {
  assert.deepEqual(
    parseUrlState('?tab=cotizaciones&cot=COT-2026-0001&cli=abc&sub=seguimientos'),
    {
      tab: 'cotizaciones',
      sub: 'seguimientos',
      cot: 'COT-2026-0001',
      cli: 'abc',
    }
  );
});

check('parseUrlState handles missing leading question mark and whitespace', () => {
  assert.deepEqual(parseUrlState('tab=clientes&cli=%20cli-1%20&cot=%20'), {
    tab: 'clientes',
    sub: null,
    cot: null,
    cli: 'cli-1',
  });
});

check('parseUrlState falls back to legacy #hash when ?tab= is absent', () => {
  assert.deepEqual(parseUrlState('', '#cotizaciones'), {
    tab: 'cotizaciones',
    sub: null,
    cot: null,
    cli: null,
  });
  assert.deepEqual(parseUrlState('?cot=PED-2026-0003', '#cobros'), {
    tab: 'cobros',
    sub: null,
    cot: 'PED-2026-0003',
    cli: null,
  });
});

check('parseUrlState prefers ?tab= over legacy #hash', () => {
  assert.equal(parseUrlState('?tab=agenda', '#clientes').tab, 'agenda');
});

check('buildSearch omits default inicio when no other state is present', () => {
  assert.equal(buildSearch({ tab: 'inicio', sub: null, cot: null, cli: null }), '');
});

check('buildSearch preserves unrelated query params and clears null keys', () => {
  assert.equal(
    buildSearch({ tab: 'cotizaciones', cot: null }, '?foo=bar&tab=clientes&cot=COT-1'),
    '?foo=bar&tab=cotizaciones'
  );
});

check('buildSearch sets deep-link params', () => {
  assert.equal(
    buildSearch({ tab: 'cotizaciones', cot: 'COT-2026-0042', cli: null }, '?tab=inicio'),
    '?tab=cotizaciones&cot=COT-2026-0042'
  );
  assert.equal(
    buildSearch({ tab: 'clientes', sub: 'seguimientos', cli: 'cl-9' }, ''),
    '?tab=clientes&sub=seguimientos&cli=cl-9'
  );
});

check('updateUrlState uses pushState/replaceState, strips hash, avoids no-ops, and emits event', () => {
  const calls: Array<{ mode: 'push' | 'replace'; url: string }> = [];
  const events: Array<{ type: string; detail: unknown }> = [];
  const fakeWindow = {
    location: { pathname: '/', search: '', hash: '#clientes' },
    history: {
      pushState: (_data: unknown, _title: string, url: string) => {
        calls.push({ mode: 'push', url });
        const parsed = new URL(url, 'http://localhost');
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
        fakeWindow.location.hash = parsed.hash;
      },
      replaceState: (_data: unknown, _title: string, url: string) => {
        calls.push({ mode: 'replace', url });
        const parsed = new URL(url, 'http://localhost');
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
        fakeWindow.location.hash = parsed.hash;
      },
    },
    dispatchEvent: (ev: Event) => {
      events.push({ type: ev.type, detail: (ev as CustomEvent).detail });
      return true;
    },
  };

  const prev = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = fakeWindow;
  try {
    updateUrlState({ tab: 'cotizaciones', cot: 'COT-1' });
    assert.deepEqual(calls, [{ mode: 'push', url: '/?tab=cotizaciones&cot=COT-1' }]);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, URL_STATE_EVENT);
    assert.deepEqual(readUrlState(), {
      tab: 'cotizaciones',
      sub: null,
      cot: 'COT-1',
      cli: null,
    });

    // No-op update does not push a duplicate history entry.
    updateUrlState({ tab: 'cotizaciones', cot: 'COT-1' });
    assert.equal(calls.length, 1);
    assert.equal(events.length, 1);

    // Closing dialog clears ?cot= with replaceState.
    updateUrlState({ cot: null }, { replace: true });
    assert.deepEqual(calls[1], { mode: 'replace', url: '/?tab=cotizaciones' });
    assert.equal(events.length, 2);
  } finally {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prev;
    }
  }
});

console.log(`\nE2E URL-STATE COMPLETO — ${passed} verificaciones OK`);
