import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';

/**
 * Issue #85 — the reference theme's own pages speak the shop's language: the
 * built-in home page, the 404 page and the offline fallback. The home page and
 * the 404 page were Polish-only, the offline page English-only.
 *
 * Each page is an async server component: it is awaited and its tree rendered
 * on the server, with the request context and the backend reads mocked (as in
 * `test/account/quick-order-locale.test.tsx`).
 */
const POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;

let locale = 'en-US';
let shop = { name: 'Acme', supportEmail: '', contactEmail: '', phone: '' };
let absentModules: string[] = [];
const CATEGORIES = [
  { urlKey: 'fasteners', name: 'Fasteners', productCount: 4218, children: [] },
  { urlKey: 'electronics', name: 'Electronics', productCount: 6104, children: [] },
];
let tree: typeof CATEGORIES = [];

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    modules: { isPresent: (id: string) => !absentModules.includes(id), presentIds: [], absentIds: absentModules },
  }),
}));
vi.mock('../../lib/api/catalog', () => ({
  getCategoryTree: async () => tree,
  listProducts: async () => ({ data: [], pagination: { limit: 4, cursor: null, hasMore: false } }),
}));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: null }) }));
vi.mock('../../lib/api/cms', () => ({ getCmsPageBySlug: async () => null }));
vi.mock('../../lib/api/shop', () => ({ getShopInfo: async () => shop }));
// Spec 213 — the not-found page reads the request headers for the not-found log; none is stamped here.
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({ OrganizationJsonLd: () => null }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));

const { default: HomePage } = await import('../../app/page');
const { default: NotFound, generateMetadata: notFoundMetadata } = await import('../../app/not-found');
const { default: OfflinePage, generateMetadata: offlineMetadata } = await import('../../app/offline/page');

async function render(page: () => Promise<ReactNode>): Promise<string> {
  // Intl separates digit groups and currency codes with no-break spaces.
  return renderToString(<>{await page()}</>)
    .replaceAll('<!-- -->', '')
    .replace(/[\u00a0\u202f]/g, ' ');
}

beforeEach(() => {
  locale = 'en-US';
  shop = { name: 'Acme', supportEmail: '', contactEmail: '', phone: '' };
  absentModules = [];
  tree = CATEGORIES;
});

describe('the built-in home page', () => {
  // Issue #666 — the hero's quick-order call to action leads to a page that
  // answers not-found while `quick_order` is off, so it goes with the module.
  it('offers the quick-order call to action only while quick_order is present', async () => {
    expect(await render(() => HomePage({}))).toContain('href="/quick-order"');
    absentModules = ['quick_order'];
    const html = await render(() => HomePage({}));
    expect(html).not.toContain('href="/quick-order"');
    expect(html).toContain('href="/catalog"');
  });

  it('is in English for an English shop', async () => {
    const html = await render(() => HomePage({}));
    expect(html).toContain('Industrial components');
    expect(html).toContain('available <em>off the shelf</em>.');
    expect(html).toContain('120,000+ SKUs · 84 manufacturers · ships today');
    expect(html).toContain('Browse the catalog');
    expect(html).toContain('<h2>Six key departments</h2>');
    expect(html).toContain('>Fasteners</h3>');
    expect(html).toContain('4,218 products');
    expect(html).toContain('<h4>Same-day shipping</h4>');
    expect(html).toContain('Cut-off at 2:00 PM. 98.4% of items in stock');
    expect(html).toContain('From PLN 5,000 to PLN 500,000.');
    expect(html).toContain('Dynamic load rating');
    expect(html).toContain('14.0 kN');
    expect(html).toContain('14,000 rpm');
    expect(html).toContain('in stock · 1,280 pcs · WAW-01');
    // The one Polish word left is a place name.
    expect(html.replaceAll('Okęcie', '')).not.toMatch(POLISH);
  });

  it('is in Polish for a Polish shop', async () => {
    locale = 'pl-PL';
    const html = await render(() => HomePage({}));
    expect(html).toContain('Komponenty przemysłowe');
    expect(html).toContain('dostępne <em>od ręki</em>.');
    expect(html).toContain('Przeglądaj katalog');
    expect(html).toContain('<h2>Sześć kluczowych działów</h2>');
    expect(html).toContain('4218 produktów');
    expect(html).toContain('Nośność dynamiczna');
    expect(html).toContain('14,0 kN');
    expect(html).toContain('obr/min');
    expect(html).toContain('Zamówienia do 14:00 wysyłamy tego samego dnia.');
    expect(html).toContain('<h4>Wysyłka tego samego dnia</h4>');
    expect(html).not.toContain('Same-day shipping');
  });
});

// Issue #3042 — the demo shop's departments led a shop without categories to "not found".
describe('a shop without categories', () => {
  beforeEach(() => {
    tree = [];
  });

  it('has no department section on its home page', async () => {
    const html = await render(() => HomePage({}));
    expect(html).not.toContain('Six key departments');
    expect(html).not.toContain('href="/c/');
    expect(html).toContain('href="/catalog"');
  });

  it('has no popular categories on the 404 page, which keeps the help lines', async () => {
    expect(await render(() => NotFound())).not.toContain('<aside');
    shop = { name: 'Acme', supportEmail: 'help@example.test', contactEmail: '', phone: '' };
    const html = await render(() => NotFound());
    expect(html).not.toContain('Most popular');
    expect(html).not.toContain('href="/c/');
    expect(html).toContain('<aside class="rounded-lg border border-line bg-surface p-[20px] shadow-sm" aria-label="Need help?"');
    expect(html).toContain('help@example.test');
  });
});

describe('the 404 page', () => {
  it('is in English for an English shop', async () => {
    shop = { name: 'Acme', supportEmail: 'help@example.test', contactEmail: '', phone: '' };
    const html = await render(() => NotFound());
    expect(html).toContain('Error 404 · page does not exist');
    expect(html).toContain('We could not find this page.');
    expect(html).toContain('placeholder="Find the product you are looking for…"');
    expect(html).toContain('>Search</button>');
    expect(html).toContain('Back to the home page');
    expect(html).toContain('aria-label="Most popular"');
    expect(html).toContain('6,104 products');
    expect(html).toContain('Need help?');
    expect(html).not.toMatch(POLISH);
    expect((await notFoundMetadata()).title).toBe('404 — page not found · Acme');
  });

  it('is in Polish for a Polish shop', async () => {
    locale = 'pl-PL';
    const html = await render(() => NotFound());
    expect(html).toContain('Błąd 404 · strona nie istnieje');
    expect(html).toContain('Nie znaleźliśmy tej strony.');
    expect(html).toContain('>Szukaj</button>');
    expect(html).toContain('Wróć na stronę główną');
    // 6104 ends in 4 (and not in 14): the 2–4 form, which the page's old
    // hand-written "produktów" got wrong.
    expect(html).toContain('6104 produkty');
    expect(html).toContain('4218 produktów');
    expect((await notFoundMetadata()).title).toBe('404 — strona nie została znaleziona · Acme');
  });
});

describe('the offline fallback', () => {
  it('is in English for an English shop', async () => {
    const html = await render(() => OfflinePage());
    expect(html).toContain('You are offline</h1>');
    expect(html).toContain('This page cannot be shown without an internet connection');
    expect((await offlineMetadata()).title).toBe('Offline · Acme');
  });

  it('is in Polish for a Polish shop', async () => {
    locale = 'pl-PL';
    const html = await render(() => OfflinePage());
    expect(html).toContain('Jesteś offline</h1>');
    expect(html).toContain('Tej strony nie można wyświetlić bez połączenia z internetem');
    expect((await offlineMetadata()).title).toBe('Brak połączenia · Acme');
  });

  it('keeps out of the index in both', async () => {
    expect((await offlineMetadata()).robots).toEqual({ index: false, follow: false });
  });
});
