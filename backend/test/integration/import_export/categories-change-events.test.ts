import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CategoryUrlKeyService } from '../../../../packages/modules/catalog/dist/backend/services/category-url-key.service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3312 — a categories import that changes an existing category announces it as an edit in the
 * admin panel does: `category.updated.v1`, once per category that really changed, after the commit.
 * Without it the storefront, the menus and the search index kept the old state until their own
 * windows ran out. The consumers answer an import with one pass, however many categories it names.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const HEADER = 'slug,parent_slug,sort_order,name_en,is_active';

describe('a categories import announces what it changes', () => {
  let h: BackendServerHandle;
  const prefix = `imp-ev-${randomUUID().slice(0, 8)}`;
  const s = (base: string): string => `${prefix}-${base}`;
  const seen: Array<{ name: string; categoryId: string; committed: Promise<string> }> = [];
  const offs: Array<() => void> = [];
  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;

  const importCsv = (...rows: string[]) => importFile([HEADER, ...rows]);

  async function importFile(lines: string[]): Promise<{ imported: number; errors: unknown[] }> {
    seen.length = 0;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/import/categories',
      headers: { 'content-type': 'text/csv' },
      cookies: ADMIN,
      payload: lines.join('\n'),
    });
    return (res.json() as { data: { imported: number; errors: unknown[] } }).data;
  }

  const idOf = async (base: string): Promise<string> => (await sql<Array<{ id: string }>>(`select "id"::text as "id" from "categories" where "slug" = ?`, [s(base)]))[0]!.id;
  const announced = (): Array<[string, string]> => seen.map(({ name, categoryId }) => [name, categoryId]);

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const name of ['category.created.v1', 'category.updated.v1', 'category.url_keys.updated.v1']) {
      offs.push(
        h.eventBus.on(name as never, (payload: unknown) => {
          const { categoryId } = payload as { categoryId: string };
          // Read on another connection: what a consumer sees when the event arrives.
          const committed = sql<Array<{ name: string }>>(`select "name"->>'en-US' as "name" from "categories" where "id" = ?`, [categoryId]).then((rows) => rows[0]!.name);
          seen.push({ name, categoryId, committed });
        }),
      );
    }
    expect(await importCsv(`${s('root')},,0,Root,true`, `${s('a')},${s('root')},0,A,true`, `${s('b')},${s('root')},1,B,true`)).toMatchObject({ imported: 3, errors: [] });
  });

  afterAll(async () => {
    if (!h) return;
    for (const off of offs) off();
    await sql(`delete from "category_url_keys" where "category_id" in (select "id" from "categories" where "slug" like ?)`, [`${prefix}%`]);
    await sql(`delete from "sales_channel_categories" where "category_id" in (select "id" from "categories" where "slug" like ?)`, [`${prefix}%`]);
    await sql(`update "categories" set "parent_category_id" = null where "slug" like ?`, [`${prefix}%`]);
    await sql(`delete from "categories" where "slug" like ?`, [`${prefix}%`]);
    await teardownBackendServer(h);
  });

  it('is silent when the file repeats what the categories hold', async () => {
    expect(await importCsv(`${s('root')},,0,Root,true`, `${s('a')},${s('root')},0,A,true`, `${s('b')},${s('root')},1,B,true`)).toMatchObject({ imported: 3 });
    expect(announced()).toEqual([]);
  });

  it('announces a changed name after the commit, and only the row that changed', async () => {
    await importCsv(`${s('a')},${s('root')},0,A renamed,true`, `${s('b')},${s('root')},1,B,true`);
    expect(announced()).toEqual([['category.updated.v1', await idOf('a')]]);
    expect(await seen[0]!.committed).toBe('A renamed');
  });

  it.each([
    ['visibility', (row: string) => `${row},${s('root')},0,A renamed,false`],
    ['order', (row: string) => `${row},${s('root')},5,A renamed,false`],
    ['parent', (row: string) => `${row},,5,A renamed,false`],
  ])('announces a changed %s once', async (_field, rowOf) => {
    await importCsv(rowOf(s('a')));
    expect(announced()).toEqual([['category.updated.v1', await idOf('a')]]);
  });

  it('is silent when a later row of the file takes the change back', async () => {
    await importCsv(`${s('b')},${s('root')},1,B once,true`, `${s('b')},${s('root')},1,B,true`);
    expect(announced()).toEqual([]);
  });

  it('announces a category it sets back after somebody else saved it during the import (#3326)', async () => {
    const id = await idOf('b');
    const lockAndCheck = CategoryUrlKeyService.prototype.lockAndCheck;
    let saved: { statusCode: number } | undefined;
    // The file is read, and the row's key write has not locked the category yet: the save lands here.
    vi.spyOn(CategoryUrlKeyService.prototype, 'lockAndCheck').mockImplementation(async function (this: CategoryUrlKeyService, ...args) {
      saved = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/catalog/categories/${id}`,
        cookies: ADMIN,
        payload: { sortOrder: 9 },
      });
      seen.length = 0;
      return lockAndCheck.apply(this, args);
    });
    try {
      const [channel] = await sql<Array<{ code: string }>>(`select "code" from "sales_channels" order by "code" limit 1`);
      expect(await importFile([`${HEADER},urlKey@${channel!.code}`, `${s('b')},${s('root')},1,B,true,${s('b-web')}`])).toMatchObject({ imported: 1, errors: [] });
    } finally {
      vi.restoreAllMocks();
    }
    expect(saved?.statusCode).toBe(200);
    expect(await sql(`select "sort_order" from "categories" where "id" = ?`, [id])).toEqual([{ sort_order: 1 }]);
    expect(announced()).toEqual([
      ['category.url_keys.updated.v1', id],
      ['category.updated.v1', id],
    ]);
  });

  it('announces nothing for a file it refuses', async () => {
    expect((await importCsv(`${s('b')},${s('root')},1,B refused,true`, `${s('x')},${s('missing')},0,X,true`)).errors).toHaveLength(1);
    expect(announced()).toEqual([]);
  });

  it('announces each category it creates once, after the commit, whatever its later rows change', async () => {
    await importCsv(`${s('new')},,3,New,true`, `${s('new-child')},${s('new')},0,New child,true`, `${s('new')},,4,New again,true`);
    expect(announced()).toEqual([
      ['category.created.v1', await idOf('new')],
      ['category.created.v1', await idOf('new-child')],
    ]);
    expect(await seen[0]!.committed).toBe('New again');
  });

  it('is answered with one pass of each consumer, whatever the number of categories', async () => {
    const cradle = h.container.cradle as unknown as {
      priceLists: { handle: { pricingGeneration: { bump(change: unknown): Promise<void> } } };
      search: { handle: { subscriber: { onCategoriesUpdated(ids: readonly string[]): Promise<void> } } };
      megamenuServices: { invalidator: { invalidateAll(): Promise<void> } };
      urlRedirectReconcileScheduler: { changed(type: string, ids: readonly string[]): Promise<void> };
      urlRedirectCompileScheduler: { schedule(ids: readonly string[] | null): Promise<void> };
      catalogCategoryRevalidator: { revalidate(tags: string[]): Promise<void> };
    };
    const rows = (name: string): string[] => Array.from({ length: 30 }, (_, i) => `${s(`many-${i}`)},${s('root')},${i},${name} ${i},true`);
    // The created categories: each announces its creation and its sales channel (issue #3319).
    const createdPasses = {
      menus: vi.spyOn(cradle.megamenuServices.invalidator, 'invalidateAll'),
      compiles: vi.spyOn(cradle.urlRedirectCompileScheduler, 'schedule'),
      reconciles: vi.spyOn(cradle.urlRedirectReconcileScheduler, 'changed'),
      storefront: vi.spyOn(cradle.catalogCategoryRevalidator, 'revalidate'),
    };
    try {
      await importCsv(...rows('Many'));
      expect(seen.map(({ name }) => name)).toEqual(Array.from({ length: 30 }, () => 'category.created.v1'));
      expect(createdPasses.menus).toHaveBeenCalledTimes(1);
      expect(createdPasses.compiles.mock.calls).toEqual([[null]]);
      // One call, with the categories and the channel each was assigned to (issue #2966).
      const [reconciled, ...further] = createdPasses.reconciles.mock.calls.filter(([type]) => type === 'category');
      expect(further).toEqual([]);
      const channels = await sql<Array<{ id: string }>>(
        `select distinct 'channel:' || scc."sales_channel_id" as "id" from "sales_channel_categories" scc join "categories" c on c."id" = scc."category_id" where c."slug" like ?`,
        [`${s('many-')}%`],
      );
      expect(channels).toHaveLength(1);
      expect([...reconciled![1]].sort()).toEqual([...seen.map(({ categoryId }) => categoryId), channels[0]!.id].sort());
      expect(createdPasses.storefront.mock.calls).toEqual([[['catalog:categories']]]);
    } finally {
      vi.restoreAllMocks();
    }
    const ids = (await sql<Array<{ id: string }>>(`select "id"::text as "id" from "categories" where "slug" like ?`, [`${s('many-')}%`])).map((row) => row.id).sort();
    // Spies that call through: the work is done, and counted.
    const prices = vi.spyOn(cradle.priceLists.handle.pricingGeneration, 'bump');
    const search = vi.spyOn(cradle.search.handle.subscriber, 'onCategoriesUpdated');
    const menus = vi.spyOn(cradle.megamenuServices.invalidator, 'invalidateAll');
    const redirects = vi.spyOn(cradle.urlRedirectCompileScheduler, 'schedule');
    const storefront = vi.spyOn(cradle.catalogCategoryRevalidator, 'revalidate');
    try {
      expect(await importCsv(...rows('Renamed'))).toMatchObject({ imported: 30, errors: [] });
      expect(seen).toHaveLength(30);
      expect(prices).toHaveBeenCalledTimes(1);
      const change = prices.mock.calls[0]![0] as { kind: string; categoryIds: string[] };
      expect({ ...change, categoryIds: [...change.categoryIds].sort() }).toEqual({ kind: 'category_tree', categoryIds: ids });
      expect(search.mock.calls.map(([list]) => [...list].sort())).toEqual([ids]);
      expect(menus).toHaveBeenCalledTimes(1);
      expect(redirects.mock.calls).toEqual([[null]]);
      expect(storefront.mock.calls).toEqual([[['catalog:categories']]]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
