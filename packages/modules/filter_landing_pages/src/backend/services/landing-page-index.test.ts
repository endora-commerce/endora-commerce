import { describe, expect, it, vi } from 'vitest';
import type { CatalogAttributeView, CatalogProductRecord, CatalogSellableProductQuery } from '@endora-commerce/contracts';
import type { LandingChannel } from './landing-page-admin.service.js';
import {
  FILTER_LANDING_PAGES_CHANGED_CHANNEL,
  LANDING_EMPTINESS_CONCURRENCY,
  LANDING_EMPTINESS_TTL_MS,
  LANDING_INDEX_TTL_MS,
  LANDING_LINKS_CHECKED,
  LandingPageIndex,
  createLandingEmptinessRead,
  type LandingEmptinessQuery,
  type LandingIndexSource,
  type StoredLandingPage,
} from './landing-page-index.js';
import { landingProductFilter } from './landing-product-filter.js';

/**
 * `specs/218-filter-landing-pages/` T020 — the per-channel landing index behind both storefront
 * reads (`contracts/storefront-api.md` §2 – §3; research R-2, R-7, R-20): which pages are servable
 * in a language (data-model §3), their paths on the category's effective key per language, the
 * resolution steps, the drop on `b2b:filter_landing_pages:changed`, the 60 s fallback, and the
 * emptiness record (one `listSellable` with `limit: 1` per (page, L), 15 minutes, at most 8 in
 * flight, a failure leaving the previous answer and a first failure counting as non-empty).
 * The source is an in-memory double; the database, the catalogue and Redis are exercised by
 * `backend/test/{contract,integration}/filter_landing_pages/`.
 */

const CHANNEL = '21800000-0000-4000-8000-0000000000c1';
const OTHER_CHANNEL = '21800000-0000-4000-8000-0000000000c2';
const DRILLS = '21800000-0000-4000-8000-0000000000a1';
const SAWS = '21800000-0000-4000-8000-0000000000a2';
const HIDDEN = '21800000-0000-4000-8000-0000000000a3';
const P1 = '21800000-0000-4000-8000-000000000001';
const P2 = '21800000-0000-4000-8000-000000000002';
const P3 = '21800000-0000-4000-8000-000000000003';
const P4 = '21800000-0000-4000-8000-000000000004';
const P5 = '21800000-0000-4000-8000-000000000005';

const channel: LandingChannel = {
  id: CHANNEL,
  code: 'web',
  active: true,
  languages: ['pl-PL', 'en-US', 'de-DE'],
  defaultLanguage: 'pl-PL',
  prefixDefaultLanguage: false,
};

function attribute(key: string, valueType: CatalogAttributeView['valueType'], options: string[] = [], isFilterable = true): CatalogAttributeView {
  return {
    id: `attr-${key}`,
    customFieldDefinitionId: `def-${key}`,
    key,
    label: { 'en-US': key },
    labelDefault: key,
    valueType,
    isRequired: false,
    options: options.map((value, index) => ({
      id: `${key}-${value}`,
      value,
      label: { 'en-US': value },
      labelDefault: value,
      isDefault: false,
      sortOrder: index,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })),
    isSearchable: false,
    isFilterable,
    isVariantAxis: false,
    displayAsSlider: false,
    isComparable: false,
    quickSearchable: false,
    isPromoRule: false,
    isPriceRule: false,
    filterPosition: 0,
    isVisibleOnProductPage: false,
    scopable: false,
    scopeLevels: [],
    massEditable: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

const ATTRIBUTES = [attribute('brand', 'select', ['bosch', 'makita']), attribute('uses', 'multiselect', ['wood', 'metal'])];

function version(languageCode: string, slug: string, heading = slug) {
  return { id: `${slug}-${languageCode}`, languageCode, slug, title: `T ${heading}`, metaDescription: null, heading, contentChangedAt: '2026-12-01T10:00:00.000Z' };
}

function page(id: string, overrides: Partial<StoredLandingPage> = {}): StoredLandingPage {
  return {
    id,
    categoryId: DRILLS,
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
    isActive: true,
    position: 0,
    versions: [version('pl-PL', `wiertarki-${id.slice(-1)}`), version('en-US', `drills-${id.slice(-1)}`)],
    ...overrides,
  };
}

/** Category paths: drills has an English key of its own; saws only a Global key; hidden is unreachable. */
const PATHS = new Map([
  [DRILLS, new Map([['pl-PL', '/c/wiertarki'], ['en-US', '/c/drills'], ['de-DE', '/c/wiertarki']])],
  [SAWS, new Map([['pl-PL', '/c/pily'], ['en-US', '/c/pily'], ['de-DE', '/c/pily']])],
]);

interface Harness {
  index: LandingPageIndex;
  source: LandingIndexSource;
  pages: StoredLandingPage[];
  loads: () => number;
  clock: { now: number };
  hasProducts: ReturnType<typeof vi.fn<(query: LandingEmptinessQuery) => Promise<boolean>>>;
  published: Array<{ channel: string; message: string }>;
}

function harness(options: { pages?: StoredLandingPage[]; channel?: LandingChannel | null; attributes?: CatalogAttributeView[]; empty?: (query: LandingEmptinessQuery) => boolean } = {}): Harness {
  const pages = options.pages ?? [page(P1)];
  let loads = 0;
  const clock = { now: 1_000_000 };
  const hasProducts = vi.fn(async (query: LandingEmptinessQuery) => !(options.empty?.(query) ?? false));
  const source: LandingIndexSource = {
    channel: async (id) => (id === CHANNEL ? (options.channel === undefined ? channel : options.channel) : null),
    pages: async (channelId) => {
      loads += 1;
      return channelId === CHANNEL ? pages.map((entry) => ({ ...entry, versions: [...entry.versions] })) : [];
    },
    attributes: async () => options.attributes ?? ATTRIBUTES,
    reachablePaths: async (ids) => new Map(ids.filter((id) => PATHS.has(id)).map((id) => [id, PATHS.get(id)!])),
    hasProducts,
    content: async (versionId) => ({ introContent: { intro: versionId }, footerContent: null }),
  };
  const published: Array<{ channel: string; message: string }> = [];
  const index = new LandingPageIndex({
    source,
    publisher: { publish: async (target, message) => void published.push({ channel: target, message }) },
    now: () => clock.now,
  });
  return { index, source, pages, loads: () => loads, clock, hasProducts, published };
}

describe('the category landing index (contracts/storefront-api.md §2)', () => {
  it('lists the servable pages of the category in L, by position then heading, on the effective key', async () => {
    const h = harness({
      pages: [
        page(P1, { position: 2, signature: 'brand=bosch', versions: [version('pl-PL', 'wiertarki-bosch', 'Bosch'), version('en-US', 'bosch-drills', 'Bosch drills')] }),
        page(P2, { position: 1, filters: [{ attributeKey: 'brand', values: ['makita'] }], signature: 'brand=makita', versions: [version('pl-PL', 'wiertarki-makita', 'Makita')] }),
        page(P3, { position: 1, filters: [{ attributeKey: 'uses', values: ['wood'] }], signature: 'uses=wood', versions: [version('pl-PL', 'do-drewna', 'Do drewna')] }),
      ],
    });
    expect(await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).toEqual({
      categoryId: DRILLS,
      languageCode: 'pl-PL',
      landingPages: [
        { id: P3, signature: 'uses=wood', path: '/c/wiertarki/do-drewna', heading: 'Do drewna', position: 1, hasProducts: true },
        { id: P2, signature: 'brand=makita', path: '/c/wiertarki/wiertarki-makita', heading: 'Makita', position: 1, hasProducts: true },
        { id: P1, signature: 'brand=bosch', path: '/c/wiertarki/wiertarki-bosch', heading: 'Bosch', position: 2, hasProducts: true },
      ],
    });
    // English: only P1 has a version; the path is on the English key and under the language prefix.
    expect(await h.index.categoryLandingPages(CHANNEL, DRILLS, 'en-US')).toEqual({
      categoryId: DRILLS,
      languageCode: 'en-US',
      landingPages: [{ id: P1, signature: 'brand=bosch', path: '/en/c/drills/bosch-drills', heading: 'Bosch drills', position: 2, hasProducts: true }],
    });
    // German is offered but no page has a version in it.
    expect((await h.index.categoryLandingPages(CHANNEL, DRILLS, 'de-DE')).landingPages).toEqual([]);
  });

  it('leaves out what is not servable: inactive, invalid filters, unreachable category, a language not offered', async () => {
    const h = harness({
      pages: [
        page(P1, { isActive: false }),
        page(P2, { filters: [{ attributeKey: 'brand', values: ['festool'] }], signature: 'brand=festool' }),
        page(P3, { filters: [{ attributeKey: 'colour', values: ['red'] }], signature: 'colour=red' }),
        page(P4, { categoryId: HIDDEN }),
        page(P5, { versions: [version('fr-FR', 'perceuses')] }),
      ],
    });
    expect((await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages).toEqual([]);
    expect((await h.index.categoryLandingPages(CHANNEL, DRILLS, 'en-US')).landingPages).toEqual([]);
    expect((await h.index.categoryLandingPages(CHANNEL, HIDDEN, 'pl-PL')).landingPages).toEqual([]);
  });

  it('a non-filterable attribute makes the page unservable until it is filterable again', async () => {
    const h = harness({ attributes: [attribute('brand', 'select', ['bosch'], false)] });
    expect((await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages).toEqual([]);
  });

  it('answers nothing for an inactive or unknown channel, and an unknown category', async () => {
    expect((await harness({ channel: { ...channel, active: false } }).index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages).toEqual([]);
    expect((await harness({ channel: null }).index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages).toEqual([]);
    expect((await harness().index.categoryLandingPages(CHANNEL, SAWS, 'pl-PL')).landingPages).toEqual([]);
  });

  it('keeps channels apart: a page of one channel is never in another channel\'s index', async () => {
    const h = harness();
    expect((await h.index.categoryLandingPages(OTHER_CHANNEL, DRILLS, 'pl-PL')).landingPages).toEqual([]);
    expect(await h.index.resolve(OTHER_CHANNEL, DRILLS, 'wiertarki-1', 'pl-PL')).toBeNull();
  });

  it('matches a version language in another spelling of the channel language', async () => {
    const h = harness({ pages: [page(P1, { versions: [version('PL-pl', 'wiertarki-1')] })] });
    expect((await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages.map((entry) => entry.path)).toEqual(['/c/wiertarki/wiertarki-1']);
  });
});

describe('caching: one load per channel, dropped on the changed channel, 60 s fallback', () => {
  it('loads a channel once and serves both reads from it', async () => {
    const h = harness();
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'en-US');
    await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-1', 'pl-PL');
    expect(h.loads()).toBe(1);
  });

  it('reloads after the 60 s fallback without any message', async () => {
    const h = harness();
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    h.clock.now += LANDING_INDEX_TTL_MS - 1;
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(1);
    h.clock.now += 1;
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(2);
  });

  it('a message on b2b:filter_landing_pages:changed drops the channels it names, or every channel for null', async () => {
    const h = harness();
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    h.index.handleMessage(JSON.stringify({ salesChannelIds: [OTHER_CHANNEL] }));
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(1);
    h.index.handleMessage(JSON.stringify({ salesChannelIds: [CHANNEL] }));
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(2);
    h.index.handleMessage(JSON.stringify({ salesChannelIds: null }));
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(3);
    // A message it cannot read drops everything rather than nothing.
    h.index.handleMessage('not json');
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(4);
  });

  it('publishDrop drops locally and announces on the channel for the other processes', async () => {
    const h = harness();
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    h.pages.push(page(P2, { signature: 'brand=makita', filters: [{ attributeKey: 'brand', values: ['makita'] }], versions: [version('pl-PL', 'makita')] }));
    await h.index.publishDrop([CHANNEL]);
    expect(h.published).toEqual([{ channel: FILTER_LANDING_PAGES_CHANGED_CHANNEL, message: JSON.stringify({ salesChannelIds: [CHANNEL] }) }]);
    expect((await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages.map((entry) => entry.id)).toEqual([P2, P1]);
  });

  it('a load that began before a drop answers its caller but is not kept', async () => {
    const h = harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = h.source.pages;
    h.source.pages = async (channelId) => {
      await gate;
      return original(channelId);
    };
    const pending = h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    h.index.dropLocal([CHANNEL]);
    release();
    await pending;
    h.source.pages = original;
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(2);
  });

  /** Starts a load of CHANNEL, runs `drop` while it is in flight, and answers the loads a second read makes in total. */
  async function loadsAcross(drop: (index: LandingPageIndex) => void): Promise<number> {
    const h = harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = h.source.pages;
    h.source.pages = async (channelId) => {
      await gate;
      return original(channelId);
    };
    const pending = h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    drop(h.index);
    release();
    await pending;
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    return h.loads();
  }

  it('a load in flight is kept across a drop of another channel, and not across a drop of its own or of all', async () => {
    expect(await loadsAcross((index) => index.dropLocal([OTHER_CHANNEL]))).toBe(1);
    expect(await loadsAcross((index) => index.dropLocal([CHANNEL]))).toBe(2);
    expect(await loadsAcross((index) => index.dropLocal(null))).toBe(2);
  });

  it('a subscription that fails is tried again by the next start', async () => {
    const h = harness();
    const listeners: Array<(channel: string, message: string) => void> = [];
    const subscribe = vi.fn(async () => 1).mockRejectedValueOnce(new Error('redis down'));
    const subscriber = {
      status: 'ready',
      subscribe,
      once: vi.fn(),
      removeListener: vi.fn(),
      on: (_event: 'message', listener: (channel: string, message: string) => void) => void listeners.push(listener),
    };
    await expect(h.index.start(subscriber)).rejects.toThrow('redis down');
    await h.index.start(subscriber);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(listeners).toHaveLength(1);
  });

  it('arms the subscriber on the changed channel and drops on its messages only', async () => {
    const h = harness();
    const listeners: Array<(channel: string, message: string) => void> = [];
    const subscriber = {
      status: 'ready',
      subscribe: vi.fn(async () => 1),
      once: vi.fn(),
      removeListener: vi.fn(),
      on: (_event: 'message', listener: (channel: string, message: string) => void) => void listeners.push(listener),
    };
    await h.index.start(subscriber);
    await h.index.start(subscriber);
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    expect(subscriber.subscribe).toHaveBeenCalledWith(FILTER_LANDING_PAGES_CHANGED_CHANNEL);
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    for (const listener of listeners) listener('b2b:another:channel', JSON.stringify({ salesChannelIds: null }));
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(1);
    for (const listener of listeners) listener(FILTER_LANDING_PAGES_CHANGED_CHANNEL, JSON.stringify({ salesChannelIds: [CHANNEL] }));
    await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL');
    expect(h.loads()).toBe(2);
  });
});

describe('resolve (contracts/storefront-api.md §3, research R-2 step 3)', () => {
  const twoLanguages = () =>
    harness({
      pages: [page(P1, { versions: [version('pl-PL', 'wiertarki-bosch', 'Wiertarki Bosch'), version('en-US', 'bosch-drills', 'Bosch drills')] })],
    });

  it('step 1: the slug at L, already normal, is the landing page with its paths', async () => {
    const h = twoLanguages();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-bosch', 'pl-PL')).toEqual({
      kind: 'landing',
      id: P1,
      categoryId: DRILLS,
      languageCode: 'pl-PL',
      filters: [{ attributeKey: 'brand', values: ['bosch'] }],
      title: 'T Wiertarki Bosch',
      metaDescription: null,
      heading: 'Wiertarki Bosch',
      introContent: { intro: 'wiertarki-bosch-pl-PL' },
      footerContent: null,
      paths: {
        canonical: '/c/wiertarki/wiertarki-bosch',
        alternates: [
          { languageCode: 'pl-PL', path: '/c/wiertarki/wiertarki-bosch' },
          { languageCode: 'en-US', path: '/en/c/drills/bosch-drills' },
        ],
        xDefault: '/c/wiertarki/wiertarki-bosch',
      },
    });
  });

  it('step 2: another spelling of the slug at L (case, composition) is a permanent redirect to the canonical', async () => {
    const h = twoLanguages();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'Wiertarki-BOSCH', 'pl-PL')).toEqual({ kind: 'redirect', path: '/c/wiertarki/wiertarki-bosch', permanent: true });
    const accented = harness({ pages: [page(P1, { versions: [version('pl-PL', 'wiertarki-żółte')] })] });
    // `z` + combining dot above, the decomposed spelling of `ż`, percent-encoded as the segment arrives.
    const decomposed = encodeURIComponent('wiertarki-z\u0307ółte');
    expect(await accented.index.resolve(CHANNEL, DRILLS, decomposed, 'pl-PL')).toEqual({
      kind: 'redirect',
      path: `/c/wiertarki/${encodeURIComponent('wiertarki-żółte')}`,
      permanent: true,
    });
    // The composed spelling, encoded once, is the page itself.
    expect((await accented.index.resolve(CHANNEL, DRILLS, encodeURIComponent('wiertarki-żółte'), 'pl-PL'))?.kind).toBe('landing');
  });

  it('step 3: the slug of another servable language is a temporary redirect to the page at L', async () => {
    const h = twoLanguages();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'pl-PL')).toEqual({ kind: 'redirect', path: '/c/wiertarki/wiertarki-bosch', permanent: false });
    expect(await h.index.resolve(CHANNEL, DRILLS, 'Wiertarki-Bosch', 'en-US')).toEqual({ kind: 'redirect', path: '/en/c/drills/bosch-drills', permanent: false });
  });

  it('step 3 with no version at L, and step 4, answer nothing', async () => {
    const h = twoLanguages();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-bosch', 'de-DE')).toBeNull();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'nothing-here', 'pl-PL')).toBeNull();
    expect(await h.index.resolve(CHANNEL, SAWS, 'wiertarki-bosch', 'pl-PL')).toBeNull();
  });

  it('step 3 goes on past a page with no version at L to one that has it', async () => {
    const h = harness({
      pages: [
        page(P1, { versions: [version('de-DE', 'shared')] }),
        page(P2, { signature: 'brand=makita', filters: [{ attributeKey: 'brand', values: ['makita'] }], versions: [version('pl-PL', 'makita-pl'), version('en-US', 'shared')] }),
      ],
    });
    await expect(h.index.resolve(CHANNEL, DRILLS, 'shared', 'pl-PL')).resolves.toEqual({ kind: 'redirect', path: '/c/wiertarki/makita-pl', permanent: false });
  });

  it('a malformed escape or a segment over 160 code points is not found, without a read', async () => {
    const h = twoLanguages();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-%E0%A4%A', 'pl-PL')).toBeNull();
    expect(await h.index.resolve(CHANNEL, DRILLS, 'ż'.repeat(161), 'pl-PL')).toBeNull();
    expect(h.loads()).toBe(0);
    // 160 code points is still a slug length.
    expect(await h.index.resolve(CHANNEL, DRILLS, 'ż'.repeat(160), 'pl-PL')).toBeNull();
    expect(h.loads()).toBe(1);
  });

  it('a page that is not servable resolves nothing, in any step', async () => {
    const h = harness({ pages: [page(P1, { isActive: false, versions: [version('pl-PL', 'wiertarki-bosch'), version('en-US', 'bosch-drills')] })] });
    for (const slug of ['wiertarki-bosch', 'WIERTARKI-BOSCH', 'bosch-drills']) expect(await h.index.resolve(CHANNEL, DRILLS, slug, 'pl-PL')).toBeNull();
  });

  it('a prefixed default language prefixes the canonical; x-default stays the logical path', async () => {
    const h = harness({ channel: { ...channel, prefixDefaultLanguage: true }, pages: [page(P1, { versions: [version('pl-PL', 'wiertarki-bosch')] })] });
    const answer = await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-bosch', 'pl-PL');
    expect(answer).toMatchObject({ kind: 'landing', paths: { canonical: '/pl/c/wiertarki/wiertarki-bosch', xDefault: '/c/wiertarki/wiertarki-bosch' } });
  });

  it('x-default is null when the default language has no servable version', async () => {
    const h = harness({ pages: [page(P1, { versions: [version('en-US', 'bosch-drills')] })] });
    expect(await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US')).toMatchObject({
      paths: { canonical: '/en/c/drills/bosch-drills', alternates: [{ languageCode: 'en-US', path: '/en/c/drills/bosch-drills' }], xDefault: null },
    });
  });
});

describe('the emptiness record (research R-20, FR-023)', () => {
  const threeLanguages = (empty: (query: LandingEmptinessQuery) => boolean) =>
    harness({
      empty,
      pages: [page(P1, { versions: [version('pl-PL', 'wiertarki-bosch'), version('en-US', 'bosch-drills'), version('de-DE', 'bohrmaschinen')] })],
    });

  it('leaves the empty versions out of the alternates and x-default, never the version asked for', async () => {
    const h = threeLanguages((query) => query.languageCode !== 'en-US');
    const english = await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(english).toMatchObject({ paths: { alternates: [{ languageCode: 'en-US', path: '/en/c/drills/bosch-drills' }], xDefault: null } });
    // The Polish version is empty, but its own answer still names itself and its non-empty sibling.
    const polish = await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-bosch', 'pl-PL');
    expect(polish).toMatchObject({
      paths: {
        canonical: '/c/wiertarki/wiertarki-bosch',
        alternates: [
          { languageCode: 'pl-PL', path: '/c/wiertarki/wiertarki-bosch' },
          { languageCode: 'en-US', path: '/en/c/drills/bosch-drills' },
        ],
        xDefault: '/c/wiertarki/wiertarki-bosch',
      },
    });
  });

  it('reads once per (page, L) and again only after 15 minutes; a redirect reads nothing', async () => {
    const h = threeLanguages(() => false);
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(h.hasProducts.mock.calls.map(([query]) => query.languageCode).sort()).toEqual(['de-DE', 'pl-PL']);
    expect(h.hasProducts.mock.calls[0]![0]).toEqual({ channelId: CHANNEL, categoryId: DRILLS, filters: [{ attributeKey: 'brand', values: ['bosch'] }], languageCode: expect.any(String) });
    await h.index.resolve(CHANNEL, DRILLS, 'wiertarki-bosch', 'pl-PL');
    expect(h.hasProducts).toHaveBeenCalledTimes(3);
    await h.index.resolve(CHANNEL, DRILLS, 'WIERTARKI-BOSCH', 'pl-PL');
    expect(h.hasProducts).toHaveBeenCalledTimes(3);
    h.clock.now += LANDING_EMPTINESS_TTL_MS - 1;
    // The index itself reloads after 60 s; the record survives the reload.
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(h.hasProducts).toHaveBeenCalledTimes(3);
    h.clock.now += 1;
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(h.hasProducts).toHaveBeenCalledTimes(5);
  });

  it('is dropped with the index on a change message', async () => {
    const h = threeLanguages(() => false);
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(h.hasProducts).toHaveBeenCalledTimes(2);
    h.index.handleMessage(JSON.stringify({ salesChannelIds: [CHANNEL] }));
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(h.hasProducts).toHaveBeenCalledTimes(4);
  });

  it('a change that names categories drops their records only; the channel\'s index is reloaded', async () => {
    const h = harness({
      pages: [
        page(P1, { versions: [version('pl-PL', 'wiertarki-bosch'), version('en-US', 'bosch-drills')] }),
        page(P2, { categoryId: SAWS, versions: [version('pl-PL', 'pily-bosch'), version('en-US', 'bosch-saws')] }),
      ],
    });
    const readBoth = async () => {
      h.hasProducts.mockClear();
      await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
      await h.index.resolve(CHANNEL, SAWS, 'bosch-saws', 'en-US');
      return h.hasProducts.mock.calls.map(([query]) => query.categoryId);
    };
    expect(await readBoth()).toEqual([DRILLS, SAWS]);
    expect(await readBoth()).toEqual([]);
    const loads = h.loads();
    await h.index.publishDrop([CHANNEL], [DRILLS]);
    expect(await readBoth()).toEqual([DRILLS]);
    expect(h.loads()).toBe(loads + 1);
    // The message carries the categories, so another process keeps the same records.
    expect(h.published.map((entry) => JSON.parse(entry.message) as unknown)).toEqual([{ salesChannelIds: [CHANNEL], categoryIds: [DRILLS] }]);
    h.index.handleMessage(h.published[0]!.message);
    expect(await readBoth()).toEqual([DRILLS]);
    // Without categories, or with ones it cannot read, every record of the channel goes.
    h.index.handleMessage(JSON.stringify({ salesChannelIds: [CHANNEL] }));
    expect(await readBoth()).toEqual([DRILLS, SAWS]);
    h.index.handleMessage(JSON.stringify({ salesChannelIds: [CHANNEL], categoryIds: 'nope' }));
    expect(await readBoth()).toEqual([DRILLS, SAWS]);
  });

  it('a drop of every channel that names no category keeps every emptiness record, here and in another process', async () => {
    const h = threeLanguages(() => true);
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    const [reads, loads] = [h.hasProducts.mock.calls.length, h.loads()];
    await h.index.publishDrop(null, []);
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    h.index.handleMessage(h.published.at(-1)!.message);
    await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(h.loads()).toBe(loads + 2);
    expect(h.hasProducts).toHaveBeenCalledTimes(reads);
  });

  it('an emptiness read in flight is kept across a drop of another category, and not across a drop of its own or of all', async () => {
    const readsAcross = async (drop: (index: LandingPageIndex) => void) => {
      const h = threeLanguages(() => false);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      h.hasProducts.mockImplementation(async () => {
        await gate;
        return true;
      });
      const pending = h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
      await vi.waitFor(() => expect(h.hasProducts).toHaveBeenCalledTimes(2));
      drop(h.index);
      release();
      await pending;
      await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
      return h.hasProducts.mock.calls.length;
    };
    expect(await readsAcross((index) => index.dropLocal([CHANNEL], [SAWS]))).toBe(2);
    expect(await readsAcross((index) => index.dropLocal([OTHER_CHANNEL]))).toBe(2);
    expect(await readsAcross((index) => index.dropLocal([CHANNEL], [DRILLS]))).toBe(4);
    expect(await readsAcross((index) => index.dropLocal([CHANNEL]))).toBe(4);
    expect(await readsAcross((index) => index.dropLocal(null))).toBe(4);
  });

  it('a first failure counts as non-empty; a later failure leaves the previous answer', async () => {
    const h = threeLanguages(() => true);
    h.hasProducts.mockRejectedValueOnce(new Error('catalogue down')).mockRejectedValueOnce(new Error('catalogue down'));
    const first = await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(first).toMatchObject({ paths: { alternates: [{ languageCode: 'pl-PL' }, { languageCode: 'en-US' }, { languageCode: 'de-DE' }] } });
    // Now the reads succeed: both versions are empty.
    const second = await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(second).toMatchObject({ paths: { alternates: [{ languageCode: 'en-US' }], xDefault: null } });
    // Fifteen minutes on, the reads fail: the previous answer (empty) stands.
    h.clock.now += LANDING_EMPTINESS_TTL_MS;
    h.hasProducts.mockRejectedValue(new Error('catalogue down'));
    const third = await h.index.resolve(CHANNEL, DRILLS, 'bosch-drills', 'en-US');
    expect(third).toMatchObject({ paths: { alternates: [{ languageCode: 'en-US' }], xDefault: null } });
  });

  it('keeps at most 8 reads in flight', async () => {
    const pages = Array.from({ length: 20 }, (_, i) =>
      page(`21800000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, {
        signature: `brand=x${i}`,
        versions: [version('pl-PL', `p${i}`), version('en-US', `e${i}`)],
      }),
    );
    const h = harness({ pages });
    let inFlight = 0;
    let peak = 0;
    h.hasProducts.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return true;
    });
    await Promise.all(pages.map((_, i) => h.index.resolve(CHANNEL, DRILLS, `e${i}`, 'en-US')));
    expect(h.hasProducts).toHaveBeenCalledTimes(20);
    expect(peak).toBe(LANDING_EMPTINESS_CONCURRENCY);
    expect(LANDING_EMPTINESS_CONCURRENCY).toBe(8);
  });
});

describe('hasProducts of the category read (FR-016)', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => page(`21800000-0000-4000-8000-${String(i).padStart(12, '0')}`, { position: i, signature: `n=${i}`, versions: [version('pl-PL', `p-${i}`)] }));
  const flags = async (h: Harness) => (await h.index.categoryLandingPages(CHANNEL, DRILLS, 'pl-PL')).landingPages.map((entry) => entry.hasProducts);

  it('says which pages list no product, keeps them for the redirect, and reads the record, not the catalogue, again', async () => {
    const h = harness({ pages: [page(P1), page(P2, { position: 1, signature: 'uses=wood', filters: [{ attributeKey: 'uses', values: ['wood'] }] })], empty: (query) => query.filters[0]!.attributeKey === 'uses' });
    expect(await flags(h)).toEqual([true, false]);
    expect(await flags(h)).toEqual([true, false]);
    expect(h.hasProducts).toHaveBeenCalledTimes(2);
  });

  it('stops asking once enough pages list a product', async () => {
    const h = harness({ pages: many(200) });
    const answered = (await flags(h)).filter((flag) => flag !== undefined).length;
    expect(answered).toBeGreaterThanOrEqual(LANDING_LINKS_CHECKED);
    expect(answered).toBeLessThan(LANDING_LINKS_CHECKED + LANDING_EMPTINESS_CONCURRENCY);
    expect(h.hasProducts).toHaveBeenCalledTimes(answered);
  });

  it('goes on past empty pages to the ones that list a product', async () => {
    let asked = 0;
    const h = harness({ pages: many(60), empty: () => (asked += 1) <= 30 });
    expect((await flags(h)).filter((flag) => flag === true).length).toBeGreaterThanOrEqual(LANDING_LINKS_CHECKED);
  });

  it('answers without waiting for a slow catalogue; the next request has the answer', async () => {
    const h = harness({ pages: [page(P1)] });
    let answer: (nonEmpty: boolean) => void = () => undefined;
    h.hasProducts.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    expect(await flags(h)).toEqual([undefined]);
    answer(false);
    await vi.waitFor(async () => expect(await flags(h)).toEqual([false]));
    expect(h.hasProducts).toHaveBeenCalledTimes(1);
  });
});

describe('createLandingEmptinessRead — one listSellable, limit 1, per (page, L)', () => {
  it('asks for one sellable product of the subtree in the channel, with the landing filter and the scope', async () => {
    const listSellable = vi.fn(async (_query: CatalogSellableProductQuery): Promise<CatalogProductRecord[]> => [{ id: 'p1' } as CatalogProductRecord]);
    const read = createLandingEmptinessRead({
      attributes: async () => ATTRIBUTES,
      productIdsInSubtree: async () => ['p1', 'p2', 'p3'],
      productsInChannel: async (_channelId, ids) => ids.filter((id) => id !== 'p2'),
      listSellable,
    });
    const filters = [{ attributeKey: 'uses', values: ['wood'] }];
    expect(await read({ channelId: CHANNEL, categoryId: DRILLS, filters, languageCode: 'en-US' })).toBe(true);
    expect(listSellable).toHaveBeenCalledTimes(1);
    expect(listSellable).toHaveBeenCalledWith({
      productIds: ['p1', 'p3'],
      filter: landingProductFilter(filters, ATTRIBUTES),
      scope: { channelId: CHANNEL, languageTag: 'en-US' },
      limit: 1,
    });
    listSellable.mockResolvedValueOnce([]);
    expect(await read({ channelId: CHANNEL, categoryId: DRILLS, filters, languageCode: 'pl-PL' })).toBe(false);
  });

  it('a subtree with no product in the channel is empty without asking for products', async () => {
    const listSellable = vi.fn(async (): Promise<CatalogProductRecord[]> => []);
    const read = createLandingEmptinessRead({
      attributes: async () => ATTRIBUTES,
      productIdsInSubtree: async () => ['p1'],
      productsInChannel: async () => [],
      listSellable,
    });
    expect(await read({ channelId: CHANNEL, categoryId: DRILLS, filters: [{ attributeKey: 'brand', values: ['bosch'] }], languageCode: 'pl-PL' })).toBe(false);
    expect(listSellable).not.toHaveBeenCalled();
  });

  it('matches a multiselect value inside the stored array (the `contains` form), not with `in`', () => {
    expect(landingProductFilter([{ attributeKey: 'uses', values: ['wood'] }], ATTRIBUTES)).toEqual({
      kind: 'group',
      op: 'and',
      children: [{ kind: 'group', op: 'or', children: [{ kind: 'condition', field: { kind: 'attribute', key: 'uses' }, op: 'contains', values: ['"wood"'] }] }],
    });
  });
});
