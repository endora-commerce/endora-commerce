import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS,
  FILTER_LANDING_PAGES_CHANGED_EVENT,
  filterLandingPagesChangedEventSchema,
  type CatalogBulkImportPort,
  type CatalogCategoryCommandPort,
  type CatalogCategoryReadPort,
  type FilterLandingPagesChangedEvent,
} from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { FilterLandingPagesCradle } from '@endora-commerce/mod-filter-landing-pages/backend';
import {
  FILTER_LANDING_PAGES_CHANGED_CHANNEL,
  LandingPageIndex,
} from '../../../../packages/modules/filter_landing_pages/src/backend/services/landing-page-index.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * `specs/218-filter-landing-pages/` T024 against the composed server — the real catalogue, the
 * in-process bus, Postgres and Redis (FR-022, research R-7, R-9, review S2):
 *
 * - a category write re-announces `filter_landing_pages.changed.v1` (`cause: 'category'`) for the
 *   landing pages it affects: deactivating a parent, re-activating it, and moving a child under an
 *   inactive parent each name the grandchild's pages; a key change names the category's own pages;
 *   a delete names the deleted category's pages; a write that affects none announces nothing;
 * - an import that changes many categories announces once, for one read of the category tree;
 * - every landing Command announces it after commit (`cause: 'write'`);
 * - either drops this process's index — the storefront answer follows at once — publishes the drop
 *   on `b2b:filter_landing_pages:changed`, where another process's index hears it, and revalidates
 *   the storefront's `all` + `category(id)` tags;
 * - a drop another process publishes drops this process's index;
 * - a process whose module comes on listens for those drops from then on.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CATEGORIES = '/api/v1/admin/catalog/categories';
const LANDING = '/api/v1/admin/filter-landing-pages';
const STOREFRONT = '/api/v1/storefront/filter-landing-pages';

describe('filter_landing_pages subscribers (218 T024)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `t218e-${tag}`, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };
  const brand = `flpe_brand_${tag}`;
  const events: FilterLandingPagesChangedEvent[] = [];
  const offs: Array<() => void> = [];
  const categories: Record<string, string> = {};
  const pages: Record<string, string> = {};
  let listener: Redis;
  const heard: string[] = [];
  let revalidate: ReturnType<typeof vi.spyOn>;

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().fork().getConnection().execute(query, params)) as T;

  async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, what: string): Promise<T> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  async function category(name: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: CATEGORIES, cookies: ADMIN, payload: { name: { 'pl-PL': name, 'en-US': name }, slug: `flpe-${name}-${tag}`, ...extra } });
    expect(res.statusCode, res.body).toBe(201);
    categories[name] = (res.json() as { data: { id: string } }).data.id;
    return categories[name]!;
  }

  async function patchCategory(id: string, payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'PATCH', url: `${CATEGORIES}/${id}`, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function landing(name: string, categoryId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: LANDING,
      cookies: ADMIN,
      payload: {
        salesChannelId: channel.id,
        categoryId,
        code: `${name}-${tag}`,
        filters: [{ attributeKey: brand, values: ['bosch'] }],
        languages: [{ languageCode: 'pl-PL', slug: `${name}-${tag}`, title: name, heading: name }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    pages[name] = (res.json() as { data: { id: string } }).data.id;
    return pages[name]!;
  }

  function resolveStatus(name: string, categoryId: string, slug = `${name}-${tag}`): Promise<number> {
    return h.app
      .inject({ method: 'GET', url: `${STOREFRONT}/resolve?categoryId=${categoryId}&slug=${slug}`, headers: { 'x-sales-channel': channel.code } })
      .then((res) => res.statusCode);
  }

  const categoryEventsNaming = (pageId: string) => events.filter((event) => event.cause === 'category' && event.landingPageIds.includes(pageId));

  beforeAll(async () => {
    // Armed: the composition's shared subscriber is a real connection, so the module's index listens.
    h = await setupBackendServer({ exercisePubSub: true });
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218E"}'::jsonb, ?, ?::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code, channel.defaultLanguage, JSON.stringify(channel.languages)],
    );
    const attribute = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: { key: brand, label: { 'en-US': brand }, labelDefault: brand, type: 'select', isSearchable: false, isFilterable: true, isVariantAxis: false, options: [{ value: 'bosch', labelDefault: 'Bosch', isDefault: false }] },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);

    // parent ─ child ─ grandchild; lonely (no landing page); shelf (inactive); leaf (deleted later).
    await category('parent');
    await category('child', { parentCategoryId: categories['parent'] });
    await category('grandchild', { parentCategoryId: categories['child'] });
    await category('lonely');
    await category('shelf', { isActive: false });
    await category('leaf');
    await landing('deep', categories['grandchild']!);
    await landing('top', categories['parent']!);
    await landing('fallen', categories['leaf']!);

    offs.push(h.eventBus.on(FILTER_LANDING_PAGES_CHANGED_EVENT as never, (payload: unknown) => void events.push(filterLandingPagesChangedEventSchema.parse(payload))));
    listener = h.redis.duplicate();
    await listener.subscribe(FILTER_LANDING_PAGES_CHANGED_CHANNEL);
    listener.on('message', (target: string, message: string) => {
      if (target === FILTER_LANDING_PAGES_CHANGED_CHANNEL) heard.push(message);
    });
    const cradle = h.container.cradle as unknown as FilterLandingPagesCradle;
    revalidate = vi.spyOn(cradle.filterLandingPagesRevalidator, 'revalidate').mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (!h) return;
    for (const off of offs) off();
    revalidate?.mockRestore();
    listener?.removeAllListeners('message');
    try {
      await listener?.unsubscribe();
    } catch {
      // already closed
    }
    listener?.disconnect();
    await sql(`delete from "filter_landing_pages" where "sales_channel_id" = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it('deactivating a parent names the grandchild\'s page; the storefront stops serving it at once', async () => {
    expect(await resolveStatus('deep', categories['grandchild']!)).toBe(200);
    events.length = 0;
    await patchCategory(categories['parent']!, { isActive: false });
    const [event] = await until(() => categoryEventsNaming(pages['deep']!), (found) => found.length > 0, 'the grandchild page re-announced');
    expect(event!.landingPageIds.sort()).toEqual([pages['deep']!, pages['top']!].sort());
    expect(event!.salesChannelIds).toEqual([channel.id]);
    expect(event!.categoryIds.sort()).toEqual([categories['parent']!, categories['grandchild']!].sort());
    await until(() => resolveStatus('deep', categories['grandchild']!), (status) => status === 404, 'the grandchild page withdrawn');
  });

  it('re-activating the parent names it again, and the page is served again', async () => {
    events.length = 0;
    await patchCategory(categories['parent']!, { isActive: true });
    await until(() => categoryEventsNaming(pages['deep']!), (found) => found.length > 0, 'the grandchild page re-announced');
    await until(() => resolveStatus('deep', categories['grandchild']!), (status) => status === 200, 'the grandchild page served');
  });

  it('moving the child under an inactive parent names the grandchild\'s page, and back again', async () => {
    events.length = 0;
    await patchCategory(categories['child']!, { parentCategoryId: categories['shelf'] });
    await until(() => categoryEventsNaming(pages['deep']!), (found) => found.length > 0, 'the grandchild page re-announced');
    expect(categoryEventsNaming(pages['top']!)).toEqual([]);
    await until(() => resolveStatus('deep', categories['grandchild']!), (status) => status === 404, 'the grandchild page withdrawn');
    events.length = 0;
    await patchCategory(categories['child']!, { parentCategoryId: categories['parent'] });
    await until(() => categoryEventsNaming(pages['deep']!), (found) => found.length > 0, 'the grandchild page re-announced');
    await until(() => resolveStatus('deep', categories['grandchild']!), (status) => status === 200, 'the grandchild page served');
  });

  it('a URL key change names the category\'s own pages only, and moves the landing path', async () => {
    events.length = 0;
    const commands = h.container.resolve<CatalogCategoryCommandPort>('catalogCategoryCommandPort');
    const key = `flpe-parent-pl-${tag}`;
    await withSystemScopeActingFor(TEST_ADMIN_ID, 'test: 218 url key change', () =>
      commands.setUrlKeys(categories['parent']!, [{ channelId: channel.id, languageCode: 'pl-PL', key }]),
    );
    const [event] = await until(() => categoryEventsNaming(pages['top']!), (found) => found.length > 0, 'the parent page re-announced');
    expect(event!.landingPageIds).toEqual([pages['top']]);
    expect(categoryEventsNaming(pages['deep']!)).toEqual([]);
    const index = await h.app.inject({ method: 'GET', url: `${STOREFRONT}/categories/${categories['parent']}?language=pl-PL`, headers: { 'x-sales-channel': channel.code } });
    expect((index.json() as { data: { landingPages: Array<{ path: string }> } }).data.landingPages.map((entry) => entry.path)).toEqual([`/c/${key}/top-${tag}`]);
  });

  it('deleting a category names its pages', async () => {
    events.length = 0;
    const res = await h.app.inject({ method: 'DELETE', url: `${CATEGORIES}/${categories['leaf']}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBeLessThan(300);
    await until(() => categoryEventsNaming(pages['fallen']!), (found) => found.length > 0, 'the deleted category page re-announced');
    await until(() => resolveStatus('fallen', categories['leaf']!), (status) => status === 404, 'the page of the deleted category withdrawn');
  });

  it('a category write that affects no landing page announces nothing', async () => {
    events.length = 0;
    await patchCategory(categories['lonely']!, { isActive: false });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events).toEqual([]);
  });

  it('an import of many categories announces their pages once, for one read of the tree', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `bulk${i}`);
    for (const name of names) await category(name);
    await landing('bulk-first', categories['bulk0']!);
    await landing('bulk-last', categories['bulk29']!);
    events.length = 0;
    const listAll = vi.spyOn(h.container.resolve<CatalogCategoryReadPort>('catalogCategoryReadPort'), 'listAll');
    try {
      // A renamed Global key and a language key per row: two events a category, sixty in one commit.
      const report = await withSystemScopeActingFor(TEST_ADMIN_ID, 'test: 218 category import', () =>
        h.container.resolve<CatalogBulkImportPort>('catalogBulkImportPort').importCategories(
          names.map((name) => ({
            id: categories[name]!,
            slug: `flpe-${name}-new-${tag}`,
            urlKeys: [{ channelId: channel.id, languageCode: 'pl-PL', key: `flpe-${name}-pl-${tag}` }],
          })),
        ),
      );
      expect(report).toMatchObject({ imported: 30, errors: [] });
      expect(report.fieldErrors ?? []).toEqual([]);
      await until(() => categoryEventsNaming(pages['bulk-last']!), (found) => found.length > 0, 'the imported categories re-announced');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(events.map((event) => event.landingPageIds.sort())).toEqual([[pages['bulk-first']!, pages['bulk-last']!].sort()]);
      expect(listAll).toHaveBeenCalledTimes(1);
    } finally {
      listAll.mockRestore();
    }
    expect(await resolveStatus('bulk-last', categories['bulk29']!)).toBe(200);
  }, 60_000);

  it('a landing write announces cause write, publishes the drop on Redis, and revalidates all + category(id)', async () => {
    events.length = 0;
    heard.length = 0;
    revalidate.mockClear();
    const current = await h.app.inject({ method: 'GET', url: `${LANDING}/${pages['top']}`, cookies: ADMIN });
    const page = (current.json() as { data: { version: number; code: string; filters: unknown; position: number } }).data;
    const res = await h.app.inject({
      method: 'PUT',
      url: `${LANDING}/${pages['top']}`,
      cookies: ADMIN,
      payload: { expectedVersion: page.version, code: page.code, filters: page.filters, position: page.position, isActive: true, languages: [{ languageCode: 'pl-PL', slug: `top-new-${tag}`, title: 'top', heading: 'top' }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(events.filter((event) => event.cause === 'write').map((event) => event.landingPageIds)).toEqual([[pages['top']]]);
    // The writing process answers from the new state at once.
    expect(await resolveStatus('top', categories['parent']!, `top-new-${tag}`)).toBe(200);
    expect(await resolveStatus('top', categories['parent']!)).toBe(404);
    // The Redis server is shared with the other test files of the run: only this channel's drop is ours.
    const ours = () => heard.map((message) => JSON.parse(message) as { salesChannelIds: string[] | null }).filter((message) => message.salesChannelIds?.includes(channel.id));
    await until(ours, (messages) => messages.length > 0, 'the drop on the Redis channel');
    expect(ours()).toEqual([{ salesChannelIds: [channel.id], categoryIds: [categories['parent']] }]);
    expect(revalidate).toHaveBeenCalledWith([FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all, FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(categories['parent']!)]);
  });

  it('a category re-announcement revalidates the storefront too', async () => {
    revalidate.mockClear();
    await patchCategory(categories['grandchild']!, { name: { 'pl-PL': 'wnuk', 'en-US': 'grandchild' } });
    await until(() => revalidate.mock.calls, (calls) => calls.length > 0, 'a revalidation');
    expect(revalidate).toHaveBeenCalledWith([FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all, FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(categories['grandchild']!)]);
  });

  it('another process\'s publish drops this process\'s index', async () => {
    // The drops of the tests above also come back over Redis. Messages arrive in order, so once the
    // index has handled a marker published now, none of them can drop it below.
    const { filterLandingPageIndex } = h.container.cradle as unknown as FilterLandingPagesCradle;
    const handled = vi.spyOn(filterLandingPageIndex, 'handleMessage');
    const marker = JSON.stringify({ salesChannelIds: [randomUUID()] });
    await h.redis.publish(FILTER_LANDING_PAGES_CHANGED_CHANNEL, marker);
    await until(() => handled.mock.calls.flat(), (messages) => messages.includes(marker), 'the marker');
    handled.mockRestore();
    // A change behind the module's back (no Command, no event): the index keeps the old answer…
    expect(await resolveStatus('deep', categories['grandchild']!)).toBe(200);
    await sql(`update "filter_landing_page_languages" set "slug" = ? where "filter_landing_page_id" = ?`, [`deep-moved-${tag}`, pages['deep']]);
    expect(await resolveStatus('deep', categories['grandchild']!)).toBe(200);
    // …until another process announces a drop of this channel.
    await h.redis.publish(FILTER_LANDING_PAGES_CHANGED_CHANNEL, JSON.stringify({ salesChannelIds: [channel.id] }));
    await until(() => resolveStatus('deep', categories['grandchild']!), (status) => status === 404, 'the index dropped by the publish');
    expect(await resolveStatus('deep', categories['grandchild']!, `deep-moved-${tag}`)).toBe(200);
  });

  it('the subscriber is armed by the presence install that switches the module on', async () => {
    const { filterLandingPageIndex } = h.container.cradle as unknown as FilterLandingPagesCradle;
    const start = vi.spyOn(filterLandingPageIndex, 'start');
    try {
      await withModuleOff('filter_landing_pages', 'deactivated', async () => {
        expect(start).not.toHaveBeenCalled();
      });
      expect(start).toHaveBeenCalled();
    } finally {
      start.mockRestore();
    }
  });

  it('another process\'s index drops on this process\'s publish', async () => {
    let loads = 0;
    const other = new LandingPageIndex({
      source: {
        channel: async () => ({ id: channel.id, code: channel.code, active: true, languages: channel.languages, defaultLanguage: channel.defaultLanguage, prefixDefaultLanguage: false }),
        pages: async () => {
          loads += 1;
          return [];
        },
        attributes: async () => [],
        reachablePaths: async () => new Map(),
        hasProducts: async () => true,
        content: async () => null,
      },
    });
    const subscriber = h.redis.duplicate();
    try {
      await other.start(subscriber);
      await other.categoryLandingPages(channel.id, categories['parent']!, 'pl-PL');
      await other.categoryLandingPages(channel.id, categories['parent']!, 'pl-PL');
      expect(loads).toBe(1);
      const cradle = h.container.cradle as unknown as FilterLandingPagesCradle;
      await cradle.filterLandingPageIndex.publishDrop([channel.id]);
      await until(
        async () => {
          await other.categoryLandingPages(channel.id, categories['parent']!, 'pl-PL');
          return loads;
        },
        (count) => count === 2,
        'the other index reloaded',
      );
    } finally {
      subscriber.removeAllListeners('message');
      subscriber.disconnect();
    }
  });
});
