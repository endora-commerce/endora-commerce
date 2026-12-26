import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  CatalogCategoryCommandPort,
  CatalogBulkImportPort,
  CatalogProductCommandPort,
  DisplayMode,
  ListingPriceViewerContext,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { settlePriceSurface } from '../../helpers/price-surface.js';
import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3323 — what a changed category marks on the price surface.
 *
 * A row that names a category matches the product's own assignments, whatever the category's name,
 * parent, order or state (spec 160 FR-016). The parent and the order do rank the display modes set
 * on categories, and a product whose mode is `none` is not on the surface. So a category change marks
 * the products between a category set to `none` and one set to another mode, and no other.
 *
 * Every case compares the stored order with the live cards. The random one also compares it with what
 * marking the whole subtree gives.
 */
describe('price surface — a changed category', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let categories: CatalogCategoryCommandPort;
  let products: CatalogProductCommandPort;
  let viewers: Array<{ label: string; context: ListingPriceViewerContext }> = [];
  const stamp = randomUUID().slice(0, 8);
  const sql = <T>(statement: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(statement, params);
  const system = <T>(work: () => Promise<T>) => withSystemScope('test: category changes', work);
  const resolve = <T>(name: string): T => (h.container as unknown as { resolve<U>(n: string): U }).resolve<T>(name);
  const generation = () =>
    resolve<{ handle: { pricingGeneration: { bump(change: unknown): Promise<void> } } }>('priceLists').handle.pricingGeneration;

  let made = 0;
  const category = async (parentCategoryId: string | null = null, sortOrder = 0): Promise<string> => {
    made += 1;
    const input = { name: { en: `C${made}` }, slug: `cc-${made}-${stamp}`, parentCategoryId, sortOrder };
    return (await system(() => categories.create(input))).id;
  };
  const product = async (base: number, categoryIds: string[]): Promise<string> => {
    made += 1;
    const id = randomUUID();
    await sql(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "visibility", "attribute_values", "created_at", "updated_at")
       values (?, ?, ?, 'simple', 'active', ?, 'public', '{}'::jsonb, now(), now())`,
      [id, `CC${made}-${stamp}`, `cc-p-${made}-${stamp}`, `Product ${made}`],
    );
    for (const c of categoryIds) await sql('insert into "product_categories" ("product_id", "category_id") values (?, ?)', [id, c]);
    await f.setBase({ id }, { product: [{ minQuantity: 1, maxQuantity: null, amount: String(base) }], variants: {} });
    return id;
  };
  const setMode = (categoryId: string, mode: DisplayMode) =>
    sql(`insert into "price_display_mode_overrides" ("scope", "target_id", "mode") values ('category', ?, ?)`, [categoryId, mode]);

  const marked = async (): Promise<string[]> => [
    ...(await sql<{ id: string }>('select distinct "product_id" as "id" from "price_profile_stale_products"')).map((r) => r.id),
    ...(await sql<{ id: string }>(`select 'whole' as "id" from "price_profiles" where "stale" limit 1`)).map((r) => r.id),
  ].sort();
  const stored = () =>
    sql(
      `select p."profile_id", p."product_id", p."amount" from "price_profile_prices" p
         join "price_profiles" f on f."id" = p."profile_id" and f."serving_generation" = p."generation"
        order by 1, 2`,
    );
  const rebuild = async (): Promise<void> => {
    await generation().bump({ kind: 'all' });
    await settlePriceSurface(h);
  };

  /** The order the surface gives each viewer over `ids` is the order of the prices on their cards. */
  const expectOrderIsLive = async (ids: readonly string[], note = ''): Promise<void> => {
    const refs = await resolve<{ listAll(): Promise<Array<{ id: string; attributeValues: Record<string, unknown> }>> }>(
      'catalogProductReadPort',
    ).listAll();
    for (const viewer of viewers) {
      const listing = await f.pricing.resolveListingPrices({
        products: refs.filter((p) => ids.includes(p.id)),
        context: viewer.context,
      });
      const cards = [...listing]
        .flatMap(([productId, price]) => (price.source === 'price_list' ? [{ productId, amount: price.amount }] : []))
        .sort((a, b) => Number(a.amount) - Number(b.amount) || (a.productId < b.productId ? -1 : 1));
      const chunk = await f.pricing.orderByUnitPrice({
        context: viewer.context,
        direction: 'asc',
        after: null,
        limit: 500,
        restrictToProductIds: [...ids],
      });
      expect(chunk.unordered, viewer.label).not.toBe(true);
      expect(
        chunk.rows.map(({ productId, amount }) => ({ productId, amount })),
        `${viewer.label}${note}`,
      ).toEqual(cards);
    }
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    categories = resolve<CatalogCategoryCommandPort>('catalogCategoryCommandPort');
    products = resolve<CatalogProductCommandPort>('catalogProductCommandPort');
    const { CH1 } = f.channels;
    const salesChannel = { id: CH1.id, defaultCurrency: CH1.defaultCurrency };
    viewers = [
      { label: 'guest', context: { salesChannel } },
      { label: 'Beta', context: { salesChannel, organization: f.orgs.Beta } },
      { label: 'Acme', context: { salesChannel, organization: f.orgs.Acme } },
    ];
  }, 5 * 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await sql(`delete from "price_display_mode_overrides"`);
    await f.clearBooks();
    await rebuild();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** Register the viewers' profiles over the books of the case, and build them. */
  const warm = async (): Promise<void> => {
    for (const { context } of viewers) await f.pricing.orderByUnitPrice({ context, direction: 'asc', after: null, limit: 1 });
    await rebuild();
  };

  it.each<[string, (id: string, other: string) => Promise<unknown>]>([
    ['name', (id) => categories.update(id, { name: { en: 'Renamed' } })],
    ['order', (id) => categories.move(id, { parentId: null, position: 77 })],
    ['visibility', (id) => categories.update(id, { isActive: false })],
    ['parent', (id, other) => categories.move(id, { parentId: other })],
    ['deletion', (id) => categories.delete(id)],
  ])('moves no price by its %s, and marks nothing', async (_what, change) => {
    const [own, other] = [await category(), await category()];
    const ids = [await product(100, [own]), await product(60, [own, other]), await product(80, [other])];
    await f.book({ audience: 'everyone', rows: [{ category: own, percent: '-10' }] });
    await f.book({ audience: { groups: [f.groups.VIP] }, rows: [{ category: own, fixed: '70' }] });
    await warm();
    const before = await stored();
    await system(() => change(own, other));
    expect(await marked()).toEqual([]);
    await expectOrderIsLive(ids);
    await rebuild();
    expect(await stored()).toEqual(before);
  });

  it('a price for a category reaches a product the connector port assigns to a category an import created', async () => {
    const slug = `cc-imported-${stamp}`;
    await system(() =>
      resolve<CatalogBulkImportPort>('catalogBulkImportPort').importCategories([
        { slug, parentSlug: null, sortOrder: 0, name: { en: 'Imported' }, isActive: true },
      ]),
    );
    const [created] = await sql<{ id: string }>('select "id" from "categories" where "slug" = ?', [slug]);
    const [assigned, other] = [await product(100, []), await product(60, [])];
    await f.book({ audience: 'everyone', rows: [{ category: created!.id, fixed: '55' }] });
    await warm();
    await system(() => products.update(assigned, { categoryIds: [created!.id] }));
    expect(await marked()).toEqual([assigned]);
    await settlePriceSurface(h);
    const chunk = await f.pricing.orderByUnitPrice({
      context: viewers[0]!.context,
      direction: 'asc',
      after: null,
      limit: 10,
      restrictToProductIds: [assigned, other],
    });
    expect(chunk.rows.map((r) => [r.productId, Number(r.amount)])).toEqual([
      [assigned, 55],
      [other, 60],
    ]);
    await expectOrderIsLive([assigned, other]);
  });

  /** Two categories set to different modes, a product in both, and products the change cannot concern. */
  const contested = async () => {
    const parent = await category();
    const [hidden, shown] = [await category(null, 1), await category(null, 2)];
    const both = await product(100, [hidden, shown]);
    const rest = [await product(60, [hidden]), await product(80, [shown]), await product(90, [parent])];
    await setMode(hidden, 'none');
    await setMode(shown, 'gross_only');
    await warm();
    await expectOrderIsLive([both, ...rest]);
    return { parent, hidden, shown, both, ids: [both, ...rest] };
  };

  it('a move that lets another display mode win puts the product on the surface, and marks it alone', async () => {
    const { parent, shown, both, ids } = await contested();
    expect((await stored()).some((r) => (r as { product_id: string }).product_id === both)).toBe(false);
    await system(() => categories.move(shown, { parentId: parent }));
    expect(await marked()).toEqual([both]);
    await settlePriceSurface(h);
    expect((await stored()).some((r) => (r as { product_id: string }).product_id === both)).toBe(true);
    await expectOrderIsLive(ids);
    // And back: the category's old parent is stored nowhere, and is not needed.
    await system(() => categories.move(shown, { parentId: null }));
    expect(await marked()).toEqual([both]);
    await settlePriceSurface(h);
    await expectOrderIsLive(ids);
  });

  it.each<['hidden' | 'shown', number]>([
    ['hidden', 1],
    ['shown', 0],
  ])('a deleted category keeps its rank among the display modes: %s wins', async (winner, order) => {
    const categoriesOf = await contested();
    const { both, ids } = categoriesOf;
    const onSurface = async (): Promise<boolean> => (await stored()).some((r) => (r as { product_id: string }).product_id === both);
    if (order === 0) {
      await system(() => categories.update(categoriesOf.shown, { sortOrder: order }));
      await settlePriceSurface(h);
    }
    expect(await onSurface()).toBe(winner === 'shown');
    await system(() => categories.delete(categoriesOf[winner]));
    // Its assignments and its mode stay, so nothing moves: the cards say so, and a full rebuild does.
    expect(await marked()).toEqual([]);
    await expectOrderIsLive(ids);
    await rebuild();
    expect(await onSurface()).toBe(winner === 'shown');
    await expectOrderIsLive(ids);
  });

  it('so does moving a category above one of them', async () => {
    const { parent, shown, both, ids } = await contested();
    const middle = await category();
    await system(() => categories.move(shown, { parentId: middle }));
    const deep = await category(parent);
    await setMode(deep, 'none');
    await sql('insert into "product_categories" ("product_id", "category_id") values (?, ?)', [both, deep]);
    await rebuild();
    await system(() => categories.move(middle, { parentId: deep }));
    expect(await marked()).toEqual([both]);
    await settlePriceSurface(h);
    await expectOrderIsLive(ids);
  });

  it('and so does a new order between two of the same depth', async () => {
    const { shown, both, ids } = await contested();
    await system(() => categories.move(shown, { parentId: null, position: 0 }));
    expect(await marked()).toEqual([both]);
    await settlePriceSurface(h);
    expect((await stored()).some((r) => (r as { product_id: string }).product_id === both)).toBe(true);
    await expectOrderIsLive(ids);
  });

  it('several categories moved by one import are answered together', async () => {
    const { hidden, shown, both, ids } = await contested();
    const second = [await category(null, 3), await category(null, 4)] as const;
    const other = await product(70, [...second]);
    await setMode(second[0], 'none');
    await setMode(second[1], 'both');
    await rebuild();
    const slugs = new Map(
      (await sql<{ id: string; slug: string }>('select "id", "slug" from "categories"')).map((row) => [row.id, row.slug]),
    );
    const row = (id: string, sortOrder: number) => ({ slug: slugs.get(id)!, parentSlug: null, sortOrder });
    const report = await system(() =>
      resolve<CatalogBulkImportPort>('catalogBulkImportPort').importCategories([
        row(hidden, 9),
        row(shown, 0),
        row(second[0], 9),
        row(second[1], 0),
      ]),
    );
    expect(report).toMatchObject({ imported: 4, errors: [] });
    expect(await marked()).toEqual([both, other].sort());
    await settlePriceSurface(h);
    await expectOrderIsLive([...ids, other]);
  });

  it('a lookup that fails marks every profile', async () => {
    const { parent, shown, ids } = await contested();
    const reads = resolve<{ ancestorsOf(id: string): Promise<unknown> }>('catalogCategoryReadPort');
    vi.spyOn(reads, 'ancestorsOf').mockRejectedValue(new Error('no answer'));
    await system(() => categories.move(shown, { parentId: parent }));
    vi.restoreAllMocks();
    expect(await marked()).toEqual(['whole']);
    await settlePriceSurface(h);
    await expectOrderIsLive(ids);
  });

  it('a display mode on a parent does not reach a product assigned to its child only', async () => {
    const parent = await category();
    const child = await category(parent);
    const id = await product(100, [child]);
    await setMode(parent, 'none');
    await warm();
    const listing = await f.pricing.resolveListingPrices({
      products: [{ id, attributeValues: {} }],
      context: viewers[0]!.context,
    });
    expect(listing.get(id)).toMatchObject({ source: 'price_list' });
    await expectOrderIsLive([id]);
  });

  it('clears the cached prices also when it marks nothing', async () => {
    const id = await category();
    const bump = vi.spyOn(generation(), 'bump');
    await system(() => categories.update(id, { name: { en: 'Renamed' } }));
    expect(bump.mock.calls.map(([change]) => change)).toEqual([{ kind: 'category_tree', categoryIds: [id] }]);
    expect(await marked()).toEqual([]);
  });

  it('with more display modes than are read one by one, marks the subtree', async () => {
    const parent = await category();
    const child = await category(parent);
    const [below, outside] = [await product(100, [child]), await product(60, [])];
    await warm();
    await sql(
      `insert into "price_display_mode_overrides" ("scope", "target_id", "mode")
       select 'category', gen_random_uuid(), 'none' from generate_series(1, 201)`,
    );
    await system(() => categories.update(parent, { name: { en: 'Renamed' } }));
    expect(await marked()).toEqual([below]);
    await settlePriceSurface(h);
    await expectOrderIsLive([below, outside]);
  });

  it('gives what marking the whole subtree gives, for random trees and changes', async () => {
    const seed = Number(process.env['CATEGORY_CHANGES_SEED'] ?? 3323);
    let state = seed;
    // mulberry32 — the same sequence for the same seed.
    const random = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (n: number): number => Math.floor(random() * n);
    const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;

    const parentOf = new Map<string, string | null>();
    for (let i = 0; i < 12; i += 1) {
      const parent = i < 3 ? null : pick([...parentOf.keys()]);
      parentOf.set(await category(parent, below(3)), parent);
    }
    const all = [...parentOf.keys()];
    const ids: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const own = new Set<string>();
      for (let n = 1 + below(4); n > 0; n -= 1) own.add(pick(all));
      ids.push(await product(20 + i * 3, [...own]));
    }
    const modes: DisplayMode[] = ['none', 'gross_only', 'none', 'net_only', 'none', 'both', 'none', 'gross_only', 'none', 'net_only'];
    const free = [...all];
    for (const mode of modes) await setMode(free.splice(below(free.length), 1)[0]!, mode);
    await f.book({ audience: 'everyone', rows: [{ category: pick(all), percent: '-10' }, { category: pick(all), fixed: '33' }] });
    await f.book({ audience: { groups: [f.groups.VIP] }, rows: [{ category: pick(all), percent: '-25' }] });
    await warm();
    await expectOrderIsLive(ids, `, seed ${seed}, at the start`);

    const under = (id: string, ancestor: string): boolean => {
      for (let at: string | null = id; at !== null; at = parentOf.get(at) ?? null) if (at === ancestor) return true;
      return false;
    };
    let moved = 0;
    for (let step = 0; step < 40; step += 1) {
      const live = [...parentOf.keys()];
      const id = pick(live);
      const kind = pick(['move', 'move', 'move', 'reorder', 'reorder', 'visibility', 'delete'] as const);
      const note = `, seed ${seed}, step ${step}: ${kind} ${all.indexOf(id)}`;
      const before = await stored();
      if (kind === 'move') {
        const parentId = pick([null, ...live.filter((c) => !under(c, id))]);
        await system(() => categories.move(id, { parentId }));
        parentOf.set(id, parentId);
      } else if (kind === 'reorder') {
        await system(() => categories.move(id, { parentId: parentOf.get(id) ?? null, position: below(5) }));
      } else if (kind === 'visibility') {
        await system(() => categories.update(id, { isActive: random() < 0.5 }));
      } else {
        if (live.length < 7 || live.some((c) => parentOf.get(c) === id)) continue;
        await system(() => categories.delete(id));
        parentOf.delete(id);
      }
      await settlePriceSurface(h);
      const narrow = await stored();
      await expectOrderIsLive(ids, note);
      await generation().bump({ kind: 'categories', categoryIds: [id] });
      await settlePriceSurface(h);
      expect(await stored(), `the whole subtree gives another surface${note}`).toEqual(narrow);
      if (JSON.stringify(before) !== JSON.stringify(narrow)) moved += 1;
    }
    // The changes do reach the surface: a run in which none did would prove nothing.
    expect(moved, `seed ${seed}`).toBeGreaterThan(3);
  }, 5 * 60_000);
});
