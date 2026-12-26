import { describe, expect, it } from 'vitest';
import {
  addressClassKey,
  FILTER_LANDING_PAGES_CHANGED_EVENT,
  parseUrlAddressSource,
  type CatalogAttributeView,
  type TrackedAddress,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import type { LandingChannel } from './landing-page-admin.service.js';
import {
  changedLandingPageIds,
  createLandingAddressSource,
  LANDING_ADDRESS_ENTITY_TYPE,
  type LandingAddressPage,
  type LandingAddressStore,
} from './address-source.js';

/**
 * `specs/218-filter-landing-pages/` T070 — the `filter_landing_page` address source contributed to
 * `url_redirects` (research R-9, `contracts/sources-and-events.md` §4, FR-030, FR-032, review S3),
 * against the `UrlAddressSource` contract in `packages/contracts/src/url-redirects.ts`.
 *
 * A version has an address only while it is **servable** at (channel, L) — the page active, its
 * filters valid, its category reachable, a version in L, L a language of the channel, the channel
 * active: the predicate the storefront index serves by. `classifyPaths` answers `live` for exactly
 * those addresses, so URL redirects never compiles a rule away on account of an address that
 * answers "not found". The store, the channels and the catalogue are in-memory doubles; the
 * database and the reconcile are `backend/test/integration/filter_landing_pages/redirects.test.ts`'s.
 */

const WEB = '21800000-0000-4000-8000-0000000006c1';
const SHUT = '21800000-0000-4000-8000-0000000006c2';
const DRILLS = '21800000-0000-4000-8000-0000000006a1';
const HIDDEN = '21800000-0000-4000-8000-0000000006a2';
const BOSCH = '21800000-0000-4000-8000-000000000601';
const INACTIVE = '21800000-0000-4000-8000-000000000602';
const ATTENTION = '21800000-0000-4000-8000-000000000603';
const UNREACHABLE = '21800000-0000-4000-8000-000000000604';
const POLISH_ONLY = '21800000-0000-4000-8000-000000000605';
const ON_SHUT = '21800000-0000-4000-8000-000000000606';
const DELETED = '21800000-0000-4000-8000-0000000006ff';

const web: LandingChannel = { id: WEB, code: 'WEB', active: true, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
const shut: LandingChannel = { id: SHUT, code: 'shut', active: false, languages: ['pl-PL'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };

function attribute(key: string, options: string[]): CatalogAttributeView {
  return {
    id: `attr-${key}`,
    customFieldDefinitionId: `def-${key}`,
    key,
    label: { 'en-US': key },
    labelDefault: key,
    valueType: 'select',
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
    isFilterable: true,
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

const ATTRIBUTES = [attribute('brand', ['bosch', 'makita'])];

/** Drills has a key per language; hidden is unreachable (inactive, or under an inactive parent). */
const PATHS = new Map([[DRILLS, new Map([['pl-PL', '/c/wiertarki'], ['en-US', '/c/drills']])]]);

function version(languageCode: string, slug: string, heading = `Heading ${slug}`) {
  return { id: `${slug}-${languageCode}`, languageCode, slug, title: `Title ${slug}`, metaDescription: null, heading, contentChangedAt: '2026-12-01T00:00:00.000Z' };
}

function page(id: string, code: string, overrides: Partial<LandingAddressPage> = {}): LandingAddressPage {
  return {
    id,
    salesChannelId: WEB,
    code,
    categoryId: DRILLS,
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
    isActive: true,
    position: 0,
    versions: [version('pl-PL', `${code}-pl`), version('en-US', `${code}-en`)],
    ...overrides,
  };
}

const PAGES: LandingAddressPage[] = [
  page(BOSCH, 'bosch', { versions: [version('pl-PL', 'bosch', 'Wiertarki Bosch'), version('en-US', 'bosch-drills', 'Bosch drills')] }),
  page(INACTIVE, 'inactive', { isActive: false }),
  page(ATTENTION, 'attention', { filters: [{ attributeKey: 'brand', values: ['dewalt'] }], signature: 'brand=dewalt' }),
  page(UNREACHABLE, 'unreachable', { categoryId: HIDDEN }),
  page(POLISH_ONLY, 'polish', { versions: [version('pl-PL', 'polish-pl')] }),
  page(ON_SHUT, 'shut', { salesChannelId: SHUT }),
];

/** An administrator who holds `filter_landing_pages:read`, and one who does not. */
const READER = '21800000-0000-4000-8000-0000000006ad';
const OUTSIDER = '21800000-0000-4000-8000-0000000006ae';

function harness(pages: LandingAddressPage[] = PAGES): { source: UrlAddressSource; reads: string[] } {
  const reads: string[] = [];
  const sorted = [...pages].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const store: LandingAddressStore = {
    async pagesByIds(ids) {
      reads.push('pagesByIds');
      return sorted.filter((entry) => ids.includes(entry.id));
    },
    async pagesOfChannel(channelId, after, limit) {
      reads.push('pagesOfChannel');
      return sorted.filter((entry) => entry.salesChannelId === channelId && (after === null || entry.id > after)).slice(0, limit);
    },
    async pagesWithSlugs(channelId, slugs) {
      reads.push('pagesWithSlugs');
      return sorted.filter((entry) => entry.salesChannelId === channelId && entry.versions.some((v) => slugs.includes(v.slug)));
    },
    async pagesByCodes(keys) {
      return sorted.filter((entry) => keys.some((key) => key.salesChannelId === entry.salesChannelId && key.code === entry.code));
    },
    async existing(ids) {
      return new Set(sorted.filter((entry) => ids.includes(entry.id)).map((entry) => entry.id));
    },
  };
  const channels = [web, shut];
  const source = createLandingAddressSource({
    store,
    channel: async (id) => channels.find((entry) => entry.id === id) ?? null,
    channels: async () => channels,
    attributes: async () => {
      reads.push('attributes');
      return ATTRIBUTES;
    },
    reachablePaths: async (ids) => {
      reads.push(`reachablePaths:${[...ids].sort().join(',')}`);
      return new Map(ids.filter((id) => PATHS.has(id)).map((id) => [id, PATHS.get(id)!]));
    },
    mayRead: async (viewer) => viewer.adminUserId === null || viewer.adminUserId === READER,
  });
  return { source, reads };
}

const ADMIN = { adminUserId: READER };
const item = (languageCode: string, logicalPath: string) => ({ languageCode, logicalPath });

describe('the registration (research R-9, contracts/sources-and-events.md §4)', () => {
  it('is a tracking source of filter_landing_page, complete under the registry\'s own check', () => {
    const { source } = harness();
    expect(LANDING_ADDRESS_ENTITY_TYPE).toBe('filter_landing_page');
    expect(source.entityType).toBe('filter_landing_page');
    expect(source.tracksMoves).toBe(true);
    expect(source.changeEvents).toEqual([FILTER_LANDING_PAGES_CHANGED_EVENT, 'sales_channels.membership_changed']);
    expect(source.changedIds).toBe(changedLandingPageIds);
    expect(() => parseUrlAddressSource(source)).not.toThrow();
  });
});

describe('changedIds — the landing pages a change event names', () => {
  const event = (cause: 'write' | 'category', landingPageIds: string[]) => ({
    eventId: '21800000-0000-4000-8000-0000000006e1',
    occurredAt: '2026-12-23T10:00:00.000Z',
    landingPageIds,
    salesChannelIds: [WEB],
    categoryIds: [DRILLS],
    cause,
  });

  it('answers the landingPageIds of the module\'s own event, for a write and for a category change', () => {
    expect(changedLandingPageIds(FILTER_LANDING_PAGES_CHANGED_EVENT, event('write', [BOSCH]))).toEqual([BOSCH]);
    expect(changedLandingPageIds(FILTER_LANDING_PAGES_CHANGED_EVENT, event('category', [BOSCH, POLISH_ONLY]))).toEqual([BOSCH, POLISH_ONLY]);
  });

  it('answers no id for an event that names none: nothing of this type moved', () => {
    expect(changedLandingPageIds(FILTER_LANDING_PAGES_CHANGED_EVENT, event('write', []))).toEqual([]);
  });

  it('answers no id for another event name: no landing address moves on it', () => {
    expect(changedLandingPageIds('category.updated.v1', { categoryId: DRILLS })).toEqual([]);
    expect(changedLandingPageIds('cms.content_changed.v1', event('write', [BOSCH]))).toEqual([]);
  });

  it("answers the channel for its category membership change: it can change which categories the channel shows, so every page's address there", () => {
    const membership = (entityType: string) => ({
      eventId: 'sales_channels.membership_changed:x',
      occurredAt: '2026-12-23T10:00:00.000Z',
      channelId: WEB,
      entityType,
      entityId: DRILLS,
      op: 'add',
    });
    expect(changedLandingPageIds('sales_channels.membership_changed', membership('category'))).toEqual({ channelId: WEB });
    expect(changedLandingPageIds('sales_channels.membership_changed', membership('product'))).toEqual([]);
    expect(changedLandingPageIds('sales_channels.membership_changed', membership('cms_page'))).toEqual([]);
    // One that does not say what joined or left cannot be ruled out.
    expect(changedLandingPageIds('sales_channels.membership_changed', null)).toBe('*');
  });

  it("answers '*' — every landing page — for its own event with a payload it cannot read", () => {
    expect(changedLandingPageIds(FILTER_LANDING_PAGES_CHANGED_EVENT, null)).toBe('*');
    expect(changedLandingPageIds(FILTER_LANDING_PAGES_CHANGED_EVENT, { landingPageIds: [BOSCH] })).toBe('*');
    expect(changedLandingPageIds(FILTER_LANDING_PAGES_CHANGED_EVENT, event('write', ['not-a-uuid']))).toBe('*');
  });
});

describe('compileAddresses and visibleAddress — a servable version\'s logical path per language', () => {
  it('answers a servable page as public with its path in every language it has a version in', async () => {
    const { source } = harness();
    const compiled = await source.compileAddresses(WEB, [BOSCH, POLISH_ONLY]);
    expect(compiled.get(BOSCH)).toEqual({
      visibility: 'public',
      paths: new Map([
        ['pl-PL', '/c/wiertarki/bosch'],
        ['en-US', '/c/drills/bosch-drills'],
      ]),
    });
    expect(compiled.get(POLISH_ONLY)).toEqual({ visibility: 'public', paths: new Map([['pl-PL', '/c/wiertarki/polish-pl']]) });
  });

  it('leaves out an inactive page, a needs-attention page, a page whose category is unreachable, another channel\'s page and an unknown id', async () => {
    const { source } = harness();
    const compiled = await source.compileAddresses(WEB, [INACTIVE, ATTENTION, UNREACHABLE, ON_SHUT, DELETED]);
    expect([...compiled.keys()]).toEqual([]);
  });

  it('answers nothing on an inactive or unknown channel', async () => {
    const { source } = harness();
    expect((await source.compileAddresses(SHUT, [ON_SHUT])).size).toBe(0);
    expect((await source.compileAddresses('21800000-0000-4000-8000-0000000006c9', [BOSCH])).size).toBe(0);
  });

  it('answers the path at the language asked for, whatever its spelling, and null where the page is not servable there', async () => {
    const { source } = harness();
    const visitor = { salesChannelId: WEB, customerAccountId: null, organizationId: null };
    expect(await source.visibleAddress(visitor, BOSCH, 'en-us')).toBe('/c/drills/bosch-drills');
    expect(await source.visibleAddress(visitor, POLISH_ONLY, 'en-US')).toBeNull();
    expect(await source.visibleAddress(visitor, INACTIVE, 'pl-PL')).toBeNull();
  });
});

describe('classifyPaths — live only for a servable version\'s current address (FR-032, review S3)', () => {
  it('answers live for the current address of a servable version, in each language, keyed as asked', async () => {
    const { source } = harness();
    const items = [item('pl-PL', '/c/wiertarki/bosch'), item('en-US', '/c/drills/bosch-drills'), item('pl-pl', '/c/Wiertarki/Bosch')];
    const classes = await source.classifyPaths(WEB, items);
    expect(classes.get(addressClassKey('pl-PL', '/c/wiertarki/bosch'))).toBe('live');
    expect(classes.get(addressClassKey('en-US', '/c/drills/bosch-drills'))).toBe('live');
    expect(classes.get(addressClassKey('pl-pl', '/c/Wiertarki/Bosch'))).toBe('live');
  });

  it('answers nothing for an inactive page, a needs-attention page, an unreachable category and a language with no version', async () => {
    const { source } = harness();
    const items = [
      item('pl-PL', '/c/wiertarki/inactive-pl'),
      item('pl-PL', '/c/wiertarki/attention-pl'),
      item('pl-PL', '/c/hidden/unreachable-pl'),
      item('pl-PL', '/c/wiertarki/unreachable-pl'),
      item('en-US', '/c/drills/polish-pl'),
    ];
    expect((await source.classifyPaths(WEB, items)).size).toBe(0);
  });

  it('answers nothing for a slug in the wrong language, under another category key, a former slug, or no landing shape at all; never former', async () => {
    const { source } = harness();
    const items = [
      item('en-US', '/c/drills/bosch'),
      item('pl-PL', '/c/drills/bosch'),
      item('pl-PL', '/c/wiertarki/bosch-old'),
      item('pl-PL', '/c/wiertarki'),
      item('pl-PL', '/bosch'),
      item('pl-PL', '/c/wiertarki/%E0%A4%A'),
    ];
    const classes = await source.classifyPaths(WEB, items);
    expect(classes.size).toBe(0);
    expect([...classes.values()]).not.toContain('former');
  });

  it('reads only the pages holding one of the slugs asked for, and nothing for an empty list', async () => {
    const { source, reads } = harness();
    expect((await source.classifyPaths(WEB, [])).size).toBe(0);
    expect(reads).toEqual([]);
    await source.classifyPaths(WEB, [item('pl-PL', '/c/wiertarki/bosch')]);
    expect(reads.filter((read) => read.startsWith('pages'))).toEqual(['pagesWithSlugs']);
  });
});

describe('resolveKeys, visibleToAdmin, labels, missing, formerAddresses', () => {
  it('resolves <channel code>/<page code>, the channel code in any case, and a bare id', async () => {
    const { source } = harness();
    const resolved = await source.resolveKeys(['WEB/bosch', 'web/polish', BOSCH, 'web/nope', 'nochannel/bosch', DELETED, 'bosch'], ADMIN);
    expect(resolved).toEqual(
      new Map([
        ['WEB/bosch', BOSCH],
        ['web/polish', POLISH_ONLY],
        [BOSCH, BOSCH],
      ]),
    );
  });

  it('shows every existing landing page to an administrator who may read landing pages, and the system', async () => {
    const { source } = harness();
    expect(await source.visibleToAdmin([BOSCH, INACTIVE, DELETED], ADMIN)).toEqual(new Set([BOSCH, INACTIVE]));
    expect(await source.visibleToAdmin([BOSCH], { adminUserId: null })).toEqual(new Set([BOSCH]));
  });

  it('shows, resolves and names nothing to an administrator without filter_landing_pages:read', async () => {
    const { source } = harness();
    const outsider = { adminUserId: OUTSIDER };
    expect((await source.visibleToAdmin([BOSCH, INACTIVE], outsider)).size).toBe(0);
    expect((await source.resolveKeys(['web/bosch', BOSCH], outsider)).size).toBe(0);
    expect((await source.labels!([BOSCH], outsider, 'en-US')).size).toBe(0);
  });

  it('labels a page with its heading in the language asked for, else with its code', async () => {
    const { source } = harness();
    expect(await source.labels!([BOSCH, POLISH_ONLY, DELETED], ADMIN, 'en-US')).toEqual(
      new Map([
        [BOSCH, 'Bosch drills'],
        [POLISH_ONLY, 'polish'],
      ]),
    );
  });

  it('answers deleted ids as missing, and keeps no former address of its own', async () => {
    const { source } = harness();
    expect(await source.missing([BOSCH, DELETED])).toEqual(new Set([DELETED]));
    expect(await source.formerAddresses(WEB, null, 100)).toEqual({ items: [], next: null });
    expect(await source.formerAddresses(null, null, 100)).toEqual({ items: [], next: null });
  });
});

describe('addressesOf and listAddresses — the tracked current addresses', () => {
  const tracked = (entityId: string, languageCode: string, logicalPath: string, salesChannelId = WEB): TrackedAddress => ({
    entityType: 'filter_landing_page',
    entityId,
    salesChannelId,
    languageCode,
    logicalPath,
  });

  it('answers the current addresses of the named pages on their own channel; an unservable page or one on an inactive channel has none', async () => {
    const { source } = harness();
    const addresses = await source.addressesOf!([BOSCH, POLISH_ONLY, INACTIVE, ATTENTION, UNREACHABLE, ON_SHUT, DELETED], { includeDependents: true });
    expect(addresses).toEqual([
      tracked(BOSCH, 'en-US', '/c/drills/bosch-drills'),
      tracked(BOSCH, 'pl-PL', '/c/wiertarki/bosch'),
      tracked(POLISH_ONLY, 'pl-PL', '/c/wiertarki/polish-pl'),
    ]);
    expect(await source.addressesOf!([], { includeDependents: false })).toEqual([]);
  });

  it('pages a channel by page id, whole pages only, at least one page per answer, until every servable address is listed', async () => {
    const { source } = harness();
    const first = await source.listAddresses!(WEB, null, 1);
    expect(first.items).toEqual([tracked(BOSCH, 'en-US', '/c/drills/bosch-drills'), tracked(BOSCH, 'pl-PL', '/c/wiertarki/bosch')]);
    expect(first.next).toBe(BOSCH);
    const second = await source.listAddresses!(WEB, first.next, 1);
    // The unservable pages between BOSCH and POLISH_ONLY are passed over, not answered.
    expect(second.items).toEqual([tracked(POLISH_ONLY, 'pl-PL', '/c/wiertarki/polish-pl')]);
    const rest = second.next === null ? { items: [], next: null } : await source.listAddresses!(WEB, second.next, 1);
    expect(rest).toEqual({ items: [], next: null });
  });

  it('reads the attributes once per call and each category\'s paths once, however many batches it reads', async () => {
    const { source, reads } = harness();
    const first = await source.listAddresses!(WEB, null, 1);
    reads.length = 0;
    // From BOSCH on, with batches of two pages, the unservable pages take several batches.
    await source.listAddresses!(WEB, first.next, 1);
    expect(reads.filter((read) => read === 'pagesOfChannel').length).toBeGreaterThan(1);
    expect(reads.filter((read) => read === 'attributes')).toHaveLength(1);
    const asked = reads.filter((read) => read.startsWith('reachablePaths:')).flatMap((read) => read.slice('reachablePaths:'.length).split(','));
    expect(asked).toEqual([...new Set(asked)]);
  });

  it('lists everything in one answer when the limit allows, and nothing on an inactive channel', async () => {
    const { source } = harness();
    expect(await source.listAddresses!(WEB, null, 100)).toEqual({
      items: [
        tracked(BOSCH, 'en-US', '/c/drills/bosch-drills'),
        tracked(BOSCH, 'pl-PL', '/c/wiertarki/bosch'),
        tracked(POLISH_ONLY, 'pl-PL', '/c/wiertarki/polish-pl'),
      ],
      next: null,
    });
    expect(await source.listAddresses!(SHUT, null, 100)).toEqual({ items: [], next: null });
  });
});
