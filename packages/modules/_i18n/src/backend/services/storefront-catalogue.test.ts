import { describe, expect, it } from 'vitest';
import {
  StorefrontCatalogue,
  StorefrontCatalogueUnavailable,
  catalogueLanguagesOf,
  type CatalogueSnapshotStorage,
  type StoredCatalogue,
} from './storefront-catalogue.js';

/**
 * Spec 206 WP-7, T070 (FR-003, research R7.2) — the storefront key catalogue,
 * pulled from the running storefront's `GET /api/i18n/catalogue` and kept as a
 * stored copy for when the storefront is unreachable.
 */

const BASE = 'http://storefront.test';

function memoryStorage(initial: StoredCatalogue | null = null): CatalogueSnapshotStorage & {
  stored: StoredCatalogue | null;
  writes: number;
} {
  const storage = {
    stored: initial,
    writes: 0,
    async read() {
      return storage.stored;
    },
    async replace(catalogue: StoredCatalogue) {
      storage.writes += 1;
      storage.stored = catalogue;
    },
    async touch(fetchedAt: Date) {
      storage.writes += 1;
      if (storage.stored) storage.stored = { ...storage.stored, fetchedAt };
    },
  };
  return storage;
}

interface Call {
  url: string;
  ifNoneMatch: string | null;
  hasSignal: boolean;
}

function storefront(answer: () => Response | Promise<Response>): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), ifNoneMatch: headers.get('if-none-match'), hasSignal: init?.signal != null });
    return answer();
  }) as typeof fetch;
  return { fetchFn, calls };
}

const PAYLOAD = {
  hash: 'a'.repeat(64),
  locales: {
    'en-US': { 'cart.add': 'Add to cart', 'cart.items.one': '{count} item', 'cart.items.other': '{count} items' },
    'pl-PL': { 'cart.add': 'Dodaj do koszyka' },
  },
};

function ok(payload: unknown = PAYLOAD): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('catalogueLanguagesOf — storefront locales mapped to translation languages', () => {
  it('maps a locale tag to its primary subtag', () => {
    const languages = catalogueLanguagesOf(PAYLOAD.locales);
    expect([...languages.keys()]).toEqual(['en', 'pl']);
    expect(languages.get('pl')).toEqual({ 'cart.add': 'Dodaj do koszyka' });
  });

  it('keeps the first locale of a language and drops a tag that names no language', () => {
    const languages = catalogueLanguagesOf({
      'en-US': { a: 'US' },
      'en-GB': { a: 'GB' },
      '!!': { a: 'x' },
    });
    expect([...languages.keys()]).toEqual(['en']);
    expect(languages.get('en')).toEqual({ a: 'US' });
  });
});

describe('StorefrontCatalogue — the pull', () => {
  it('stores the catalogue per translation language with its hash', async () => {
    const storage = memoryStorage();
    const { fetchFn, calls } = storefront(() => ok());
    const catalogue = new StorefrontCatalogue({ storage, baseUrl: () => BASE, fetchFn, now: () => 1_000 });
    const stored = await catalogue.refresh();
    expect(calls[0]!.url).toBe(`${BASE}/api/i18n/catalogue`);
    expect(calls[0]!.ifNoneMatch).toBeNull();
    expect(calls[0]!.hasSignal).toBe(true);
    expect(stored.hash).toBe(PAYLOAD.hash);
    expect(stored.languages.get('en')?.['cart.add']).toBe('Add to cart');
    expect(storage.stored?.hash).toBe(PAYLOAD.hash);
  });

  it('revalidates with If-None-Match and keeps the copy on a 304', async () => {
    const storage = memoryStorage({
      hash: PAYLOAD.hash,
      fetchedAt: new Date(0),
      languages: catalogueLanguagesOf(PAYLOAD.locales),
    });
    const { fetchFn, calls } = storefront(() => new Response(null, { status: 304 }));
    const changed: number[] = [];
    const catalogue = new StorefrontCatalogue({
      storage,
      baseUrl: () => BASE,
      fetchFn,
      now: () => 5_000,
      onChanged: async () => {
        changed.push(1);
      },
    });
    const stored = await catalogue.refresh();
    expect(calls[0]!.ifNoneMatch).toBe(`"${PAYLOAD.hash}"`);
    expect(stored.languages.get('pl')?.['cart.add']).toBe('Dodaj do koszyka');
    expect(stored.fetchedAt.getTime()).toBe(5_000);
    expect(changed).toEqual([]);
  });

  it('announces a changed catalogue, and not an unchanged one', async () => {
    const storage = memoryStorage();
    let changed = 0;
    const { fetchFn } = storefront(() => ok());
    const catalogue = new StorefrontCatalogue({
      storage,
      baseUrl: () => BASE,
      fetchFn,
      onChanged: async () => {
        changed += 1;
      },
    });
    await catalogue.refresh();
    await catalogue.refresh();
    expect(changed).toBe(1);
  });

  it.each([
    ['a refused answer', () => new Response('no', { status: 500 })],
    ['a malformed answer', () => ok({ hash: '', locales: 'x' })],
    [
      'a timeout',
      () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    ],
  ])('keeps the stored copy on %s and reports the storefront unavailable', async (_label, answer) => {
    const before: StoredCatalogue = {
      hash: PAYLOAD.hash,
      fetchedAt: new Date(0),
      languages: catalogueLanguagesOf(PAYLOAD.locales),
    };
    const storage = memoryStorage(before);
    const { fetchFn } = storefront(answer);
    const catalogue = new StorefrontCatalogue({ storage, baseUrl: () => BASE, fetchFn });
    await expect(catalogue.refresh()).rejects.toBeInstanceOf(StorefrontCatalogueUnavailable);
    expect(storage.stored).toBe(before);
    expect(storage.writes).toBe(0);
    expect((await catalogue.current())?.hash).toBe(PAYLOAD.hash);
  });

  it('is unavailable without a storefront URL, and calls nothing', async () => {
    const { fetchFn, calls } = storefront(() => ok());
    const catalogue = new StorefrontCatalogue({ storage: memoryStorage(), baseUrl: () => undefined, fetchFn });
    await expect(catalogue.refresh()).rejects.toBeInstanceOf(StorefrontCatalogueUnavailable);
    expect(calls).toEqual([]);
  });
});

describe('StorefrontCatalogue — ensureFresh, what the editor calls', () => {
  it('pulls when nothing is stored', async () => {
    const { fetchFn, calls } = storefront(() => ok());
    const catalogue = new StorefrontCatalogue({ storage: memoryStorage(), baseUrl: () => BASE, fetchFn });
    const state = await catalogue.ensureFresh();
    expect(calls).toHaveLength(1);
    expect(state.reachable).toBe(true);
    expect(state.catalogue?.hash).toBe(PAYLOAD.hash);
  });

  it('does not pull while the stored copy is younger than the maximum age', async () => {
    let now = 10_000;
    const storage = memoryStorage({ hash: PAYLOAD.hash, fetchedAt: new Date(now), languages: new Map() });
    const { fetchFn, calls } = storefront(() => ok());
    const catalogue = new StorefrontCatalogue({ storage, baseUrl: () => BASE, fetchFn, maxAgeMs: 60_000, now: () => now });
    await catalogue.ensureFresh();
    expect(calls).toHaveLength(0);
    now += 60_001;
    await catalogue.ensureFresh();
    expect(calls).toHaveLength(1);
  });

  it('answers the stored copy, marked unreachable, when the pull fails', async () => {
    const storage = memoryStorage({
      hash: PAYLOAD.hash,
      fetchedAt: new Date(0),
      languages: catalogueLanguagesOf(PAYLOAD.locales),
    });
    const { fetchFn } = storefront(() => new Response('down', { status: 503 }));
    const catalogue = new StorefrontCatalogue({ storage, baseUrl: () => BASE, fetchFn, now: () => 10 * 60_000 });
    const state = await catalogue.ensureFresh();
    expect(state.reachable).toBe(false);
    expect(state.catalogue?.languages.get('en')?.['cart.add']).toBe('Add to cart');
  });

  it('shares one pull between concurrent callers', async () => {
    const { fetchFn, calls } = storefront(() => ok());
    const catalogue = new StorefrontCatalogue({ storage: memoryStorage(), baseUrl: () => BASE, fetchFn });
    await Promise.all([catalogue.ensureFresh(), catalogue.ensureFresh(), catalogue.ensureFresh()]);
    expect(calls).toHaveLength(1);
  });
});
