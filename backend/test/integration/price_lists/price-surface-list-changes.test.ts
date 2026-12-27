import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ListingPriceViewerContext } from '@endora-commerce/contracts';
import { settlePriceSurface } from '../../helpers/price-surface.js';
import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3366 — what a change of a price list marks on the price surface.
 *
 * A list that is not in force prices nothing, so its changes mark nothing until the status sweep
 * meets its start. Among the changes of a list in force, its dates and the members of its audience
 * move no price either, and a new set of channels moves prices only where the list came or went.
 *
 * Time passes here by moving every list's dates back, because prices read the database's clock. A
 * server that was down is a clock that moved with no sweep.
 */
describe('price surface — a changed price list', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let viewers: Array<{ label: string; context: ListingPriceViewerContext }> = [];
  const DAY = 86_400_000;
  const sql = <T>(statement: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(statement, params);
  const resolve = <T>(name: string): T => (h.container as unknown as { resolve<U>(n: string): U }).resolve<T>(name);
  interface Swept {
    scheduledToActive: number;
    activeToExpired: number;
  }
  const handle = () =>
    resolve<{
      handle: {
        pricingGeneration: { bump(change: unknown): Promise<void>; invalidateAll(change: unknown): Promise<void> };
        statusWorker: { sweep(): Promise<Swept>; hasDueTransitions(): Promise<boolean> };
        pricingEngine: { priceSurface: { markWithin(...args: unknown[]): Promise<void> } };
      };
    }>('priceLists').handle;
  const sweep = () => handle().statusWorker.sweep();

  const from = (days: number) => new Date(Date.now() + days * DAY);
  const iso = (days: number) => from(days).toISOString();
  const ids = () => Object.values(f.products).map((p) => p.id);
  const versionOf = async (id: string) =>
    Number((await sql<{ version: number }>(`select "version" from "price_lists" where "id" = ?`, [id]))[0]!.version);
  const statusOf = async (id: string) =>
    (await sql<{ status: string }>(`select "status" from "price_lists" where "id" = ?`, [id]))[0]!.status;
  const patch = (id: string, body: Parameters<PricingFixture['books']['patchBook']>[1]) =>
    f.system(async () => f.books.patchBook(id, body, { expectedVersion: await versionOf(id) }));
  const setRow = (id: string, product: string, amount: string) =>
    f.system(() =>
      f.books.replaceProductRows(id, product, { product: [{ minQuantity: 1, maxQuantity: null, amount }], variants: {} }),
    );
  /** The clock moves on by so many days. */
  const pass = (days: number) =>
    sql(
      `update "price_lists" set "starts_at" = "starts_at" - ? * interval '1 day', "ends_at" = "ends_at" - ? * interval '1 day'
        where "is_system" = false`,
      [days, days],
    );

  /** Which profiles have work, as `channel/currency`, once each; `[]` when nothing is marked. */
  const marked = async (): Promise<string[]> => {
    const rows = await sql<{ channel: string; currency: string }>(
      `select distinct f."sales_channel_id" as "channel", f."currency_code" as "currency" from "price_profiles" f
        where f."stale" or exists (select 1 from "price_profile_stale_products" m where m."profile_id" = f."id")`,
    );
    const code = (id: string) => Object.entries(f.channels).find(([, c]) => c.id === id)?.[0] ?? id;
    return rows.map((r) => `${code(r.channel)}/${r.currency.trim()}`).sort();
  };
  const stored = () =>
    sql(
      `select p."profile_id", p."product_id", p."amount", p."max_amount", p."compare_at", p."source_tier"
         from "price_profile_prices" p
         join "price_profiles" f on f."id" = p."profile_id" and f."serving_generation" = p."generation"
        order by 1, 2`,
    );
  /** Register the viewers' profiles, and do what is marked. */
  const settle = async (): Promise<void> => {
    for (const { context } of viewers) await f.pricing.orderByUnitPrice({ context, direction: 'asc', after: null, limit: 1 });
    await settlePriceSurface(h);
  };
  const rebuild = async (): Promise<void> => {
    await handle().pricingGeneration.bump({ kind: 'all' });
    await settle();
  };

  /** The order the surface gives each viewer is the order of the prices on their cards. */
  const expectOrderIsLive = async (note = ''): Promise<void> => {
    const refs = await resolve<{ listAll(): Promise<Array<{ id: string; attributeValues: Record<string, unknown> }>> }>(
      'catalogProductReadPort',
    ).listAll();
    for (const viewer of viewers) {
      const listing = await f.pricing.resolveListingPrices({
        products: refs.filter((p) => ids().includes(p.id)),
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
        restrictToProductIds: ids(),
      });
      expect(chunk.unordered, `${viewer.label}${note}`).not.toBe(true);
      expect(
        chunk.rows.map(({ productId, amount }) => ({ productId, amount })),
        `${viewer.label}${note}`,
      ).toEqual(cards);
    }
  };
  /** What was marked is enough: doing it gives what rebuilding everything gives, and the live prices. */
  const expectMarksWereEnough = async (note = ''): Promise<void> => {
    await settle();
    const narrow = await stored();
    await expectOrderIsLive(note);
    await rebuild();
    expect(await stored(), `a full rebuild gives another surface${note}`).toEqual(narrow);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    const { CH1, CH2 } = f.channels;
    const on = (c: typeof CH1, extra: Omit<ListingPriceViewerContext, 'salesChannel'> = {}): ListingPriceViewerContext => ({
      salesChannel: { id: c.id, defaultCurrency: c.defaultCurrency },
      currencyCode: 'PLN',
      ...extra,
    });
    viewers = [
      { label: 'guest CH1', context: on(CH1) },
      { label: 'guest CH2', context: on(CH2) },
      { label: 'Acme CH1', context: on(CH1, { organization: f.orgs.Acme }) },
      { label: 'Beta CH1', context: on(CH1, { organization: f.orgs.Beta }) },
      { label: 'Beta CH2', context: on(CH2, { organization: f.orgs.Beta }) },
      { label: 'Gamma + Gold', context: on(CH1, { organization: f.orgs.Gamma, customerGroupId: f.groups.Gold }) },
    ];
  }, 5 * 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await f.clearBooks();
    await rebuild();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const sale = (over: Partial<Parameters<PricingFixture['book']>[0]> = {}) =>
    f.book({
      audience: 'everyone',
      channels: [f.channels.CH1],
      rows: [{ product: f.products.P1, fixed: '7' }, { product: f.products.P2, fixed: '8' }],
      ...over,
    });

  describe('not in force', () => {
    it.each<[string, (id: string) => Promise<unknown>]>([
      ['its rows', (id) => setRow(id, f.products.P3.id, '3')],
      ['its start, still ahead', (id) => patch(id, { startsAt: iso(5) })],
      ['its end', (id) => patch(id, { endsAt: iso(30) })],
      ['its priority', (id) => patch(id, { priority: 9 })],
      ['its audience', (id) => patch(id, { audience: { kind: 'organizations', memberIds: [f.orgs.Beta.id] } })],
      ['its channels, in the header', (id) => patch(id, { channelIds: [f.channels.CH2.id] })],
      ['its channels, on their own', (id) => f.system(() => f.books.replaceChannels(id, [f.channels.CH1.id, f.channels.CH2.id]))],
      ['switching it on again', (id) => f.system(() => f.books.activate(id))],
      ['moving it back to draft', (id) => f.system(() => f.books.draftify(id))],
      ['deleting it', (id) => f.system(() => f.books.deleteBook(id))],
    ])('marks nothing: %s; the change is still announced', async (what, change) => {
      const emit = vi.spyOn(h.eventBus as unknown as { emit(name: string, payload: unknown): void }, 'emit');
      const announced = () =>
        emit.mock.calls.flatMap(([name, payload]) =>
          name === 'price_lists.catalogue_prices_changed' ? [(payload as { change: unknown }).change] : [],
        );
      // Never active, so that its audience may still change.
      const { id } = await sale({ activate: false, startsAt: from(3), endsAt: from(20) });
      if (what !== 'its audience') await f.system(() => f.books.activate(id));
      await settle();
      emit.mockClear();
      await change(id);
      expect(await marked()).toEqual([]);
      expect(announced()).toEqual([{ kind: 'books', books: [expect.objectContaining({ bookId: id })] }]);
      await expectMarksWereEnough();
    });

    it('switching it on marks nothing, and its start marks it by itself, after many changes of its dates', async () => {
      const { id } = await sale({ activate: false, startsAt: from(3), endsAt: from(20) });
      await settle();
      await f.system(() => f.books.activate(id));
      for (const [start, end] of [
        [9, 20],
        [2, 4],
        [6, 30],
        [4, 8],
      ] as const) {
        await patch(id, { startsAt: iso(start), endsAt: iso(end) });
      }
      await setRow(id, f.products.P3.id, '3');
      expect(await marked()).toEqual([]);
      await pass(3);
      expect(await sweep()).toEqual({ scheduledToActive: 0, activeToExpired: 0 });
      await pass(2);
      expect(await sweep()).toEqual({ scheduledToActive: 1, activeToExpired: 0 });
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();

      // In force: its end moves twice, and then it comes.
      await patch(id, { endsAt: iso(12) });
      await patch(id, { endsAt: iso(5) });
      expect(await marked()).toEqual([]);
      await pass(6);
      expect(await sweep()).toEqual({ scheduledToActive: 0, activeToExpired: 1 });
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });
  });

  describe('in force', () => {
    it.each<[string, (id: string) => Promise<unknown>]>([
      ['its end, still ahead', (id) => patch(id, { endsAt: iso(40) })],
      ['its end taken away', (id) => patch(id, { endsAt: null })],
      ['its start, still past', (id) => patch(id, { startsAt: iso(-9) })],
      ['switching it on again', (id) => f.system(() => f.books.activate(id))],
      ['the same channels', (id) => f.system(() => f.books.replaceChannels(id, [f.channels.CH1.id]))],
    ])('marks nothing: %s', async (_what, change) => {
      const { id } = await sale({ startsAt: from(-3), endsAt: from(20) });
      await settle();
      await change(id);
      expect(await marked()).toEqual([]);
      await expectMarksWereEnough();
    });

    it('a member who joins or leaves marks nothing: they ask for another profile', async () => {
      const { id } = await sale({ audience: { organizations: [f.orgs.Acme] } });
      await settle();
      await patch(id, { audience: { kind: 'organizations', memberIds: [f.orgs.Acme.id, f.orgs.Beta.id] } });
      expect(await marked()).toEqual([]);
      await expectMarksWereEnough();
      await patch(id, { audience: { kind: 'organizations', memberIds: [f.orgs.Beta.id] } });
      expect(await marked()).toEqual([]);
      await expectMarksWereEnough();
    });

    it.each<[string, (id: string, channels: string[]) => Promise<unknown>]>([
      ['in the header', (id, channelIds) => patch(id, { channelIds })],
      ['on their own', (id, channelIds) => f.system(() => f.books.replaceChannels(id, channelIds))],
    ])('new channels %s mark the channels it joined or left', async (_what, change) => {
      const { CH1, CH2 } = f.channels;
      for (const audience of ['everyone', { organizations: [f.orgs.Beta] }] as const) {
        const { id } = await sale({ audience: audience as 'everyone', channels: [CH1, CH2] });
        await settle();
        await change(id, [CH1.id]);
        expect(await marked()).toEqual(['CH2/PLN']);
        await expectMarksWereEnough();
        await change(id, [CH1.id, CH2.id]);
        expect(await marked()).toEqual(['CH2/PLN']);
        await expectMarksWereEnough();
        await f.clearBooks();
        await rebuild();
      }
    });

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['its rows', (id) => setRow(id, f.products.P3.id, '3')],
      ['its priority', (id) => patch(id, { priority: 9 })],
      ['a start moved ahead', (id) => patch(id, { startsAt: iso(2) })],
      ['an end moved to the past', (id) => patch(id, { endsAt: iso(-1) })],
      ['moving it back to draft', (id) => f.system(() => f.books.draftify(id))],
      ['deleting it', (id) => f.system(() => f.books.deleteBook(id))],
    ])('marks what it moves: %s', async (_what, change) => {
      const { id } = await sale({ startsAt: from(-3), endsAt: from(20) });
      await settle();
      await change(id);
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });
  });

  describe('a start or an end that no sweep has met yet', () => {
    it.each<[string, (id: string) => Promise<unknown>]>([
      ['moved back to draft', (id) => f.system(() => f.books.draftify(id))],
      ['its start moved ahead', (id) => patch(id, { startsAt: iso(2) })],
      ['deleted', (id) => f.system(() => f.books.deleteBook(id))],
    ])('a list that has started, and is in the order already: %s', async (_what, change) => {
      const { id } = await sale({ startsAt: from(1), endsAt: from(20) });
      await pass(2);
      await rebuild();
      expect(await statusOf(id)).toBe('scheduled');
      await change(id);
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['its end moved, still past', (id) => patch(id, { endsAt: iso(-0.5) })],
      ['moved back to draft', (id) => f.system(() => f.books.draftify(id))],
      ['deleted', (id) => f.system(() => f.books.deleteBook(id))],
      ['switched on again', (id) => f.system(() => f.books.activate(id))],
    ])('a list that has ended, and is in the order still: %s', async (_what, change) => {
      const { id } = await sale({ startsAt: from(-3), endsAt: from(1) });
      await settle();
      await pass(2);
      expect(await statusOf(id)).toBe('active');
      await change(id);
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });

    it('a list that has ended, left the order by another change, and is prolonged', async () => {
      const { id } = await sale({ startsAt: from(-3), endsAt: from(1) });
      await pass(2);
      await rebuild();
      await patch(id, { endsAt: iso(9) });
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });

    it('a server that was down for the whole sale', async () => {
      await sale({ startsAt: from(1), endsAt: from(2) });
      await settle();
      await pass(9);
      await sweep();
      await sweep();
      await expectMarksWereEnough();
    });
  });

  it('a write decides by the list as it is when it writes, not as it was first read', async () => {
    const { id } = await sale({ startsAt: from(5), endsAt: from(20) });
    await settle();
    // Another write starts the list and has not committed: the draft reads "scheduled" and waits for it.
    const em = h.em();
    let drafted: Promise<void> | undefined;
    await em.transactional(async (tx) => {
      await tx.execute(`update "price_lists" set "status" = 'active', "starts_at" = now() - interval '1 day' where "id" = ?`, [id]);
      drafted = f.system(() => f.books.draftify(id));
      await vi.waitFor(async () => {
        const [row] = await sql<{ n: number }>(
          `select count(*)::int as "n" from pg_stat_activity where "wait_event_type" = 'Lock' and "datname" = current_database()`,
        );
        expect(row!.n).toBeGreaterThan(0);
      });
    });
    await drafted;
    expect(await statusOf(id)).toBe('draft');
    expect(await marked()).toEqual(['CH1/PLN']);
  });

  describe('a sweep that is cut short', () => {
    it('keeps the marks with the status: the process may end right after', async () => {
      const { id } = await sale({ startsAt: from(1), endsAt: from(20) });
      await settle();
      await pass(2);
      vi.spyOn(handle().pricingGeneration, 'bump').mockRejectedValue(new Error('gone'));
      await expect(sweep()).rejects.toThrow('gone');
      vi.restoreAllMocks();
      expect(await statusOf(id)).toBe('active');
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });

    it('keeps neither when the marks cannot be written, and the next one does both', async () => {
      const { id } = await sale({ startsAt: from(1), endsAt: from(20) });
      await settle();
      await pass(2);
      vi.spyOn(handle().pricingEngine.priceSurface, 'markWithin').mockRejectedValue(new Error('no marks'));
      await expect(sweep()).rejects.toThrow('no marks');
      vi.restoreAllMocks();
      expect(await statusOf(id)).toBe('scheduled');
      expect(await sweep()).toEqual({ scheduledToActive: 1, activeToExpired: 0 });
      expect(await marked()).toEqual(['CH1/PLN']);
      await expectMarksWereEnough();
    });

    it('marks every profile when it cannot tell which', async () => {
      const { id } = await sale({ startsAt: from(1), endsAt: from(20), rows: [{ category: f.categories.screws, percent: '-10' }] });
      await settle();
      await pass(2);
      vi.spyOn(resolve<{ listProductIdsInCategory(id: string): Promise<unknown> }>('catalogCategoryReadPort'), 'listProductIdsInCategory')
        .mockRejectedValue(new Error('no answer'));
      await sweep();
      vi.restoreAllMocks();
      expect(await statusOf(id)).toBe('active');
      expect(await sql(`select 1 from "price_profiles" where not "stale"`)).toEqual([]);
      await expectMarksWereEnough();
    });
  });

  describe('two clocks: this server is ahead of the database, whose clock the prices go by', () => {
    const ahead = async <T>(work: () => Promise<T>): Promise<T> => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60_000 });
      try {
        return await work();
      } finally {
        vi.useRealTimers();
      }
    };
    const soon = 5 / (24 * 60);

    it('the sweep starts and ends a list when the database does', async () => {
      const starting = await sale({ startsAt: from(soon), endsAt: from(20) });
      const ending = await sale({ startsAt: from(-3), endsAt: from(soon) });
      await settle();
      expect(await ahead(sweep)).toEqual({ scheduledToActive: 0, activeToExpired: 0 });
      expect(await ahead(() => handle().statusWorker.hasDueTransitions())).toBe(false);
      expect([await statusOf(starting.id), await statusOf(ending.id)]).toEqual(['scheduled', 'active']);
      await pass(2 * soon);
      expect(await handle().statusWorker.hasDueTransitions()).toBe(true);
      expect(await sweep()).toEqual({ scheduledToActive: 1, activeToExpired: 1 });
      await expectMarksWereEnough();
    });

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['switched on', (id) => f.system(() => f.books.activate(id))],
      ['its dates changed', (id) => patch(id, { endsAt: iso(9) })],
    ])('a list that starts soon is scheduled, so that its start marks it: %s', async (_what, change) => {
      const { id } = await sale({ startsAt: from(soon), endsAt: from(20) });
      await settle();
      await ahead(() => change(id));
      expect(await statusOf(id)).toBe('scheduled');
      await settle();
      await pass(2 * soon);
      expect(await sweep()).toMatchObject({ scheduledToActive: 1 });
      await expectMarksWereEnough();
    });
  });

  describe('a write whose process ends right after its commit', () => {
    it.each<[string, (id: string) => Promise<unknown>]>([
      ['switched on', (id) => f.system(() => f.books.activate(id))],
      ['moved back to draft', (id) => f.system(() => f.books.draftify(id))],
      ['its rows', (id) => setRow(id, f.products.P3.id, '3')],
      ['its channels', (id) => f.system(() => f.books.replaceChannels(id, [f.channels.CH2.id]))],
      ['its channels, in the header', (id) => patch(id, { channelIds: [f.channels.CH1.id, f.channels.CH2.id] })],
      ['deleted', (id) => f.system(() => f.books.deleteBook(id))],
      ['a base price', () => f.setBase(f.products.P4, { product: [{ minQuantity: 1, maxQuantity: null, amount: '2' }], variants: {} })],
    ])('has its marks already: %s', async (what, change) => {
      const { id } = await sale({ activate: what !== 'switched on' });
      await settle();
      // Nothing after the commit happens: no cache is cleared, nothing is marked or asked for.
      vi.spyOn(handle().pricingGeneration, 'bump').mockResolvedValue(undefined);
      await change(id);
      vi.restoreAllMocks();
      expect(await marked()).not.toEqual([]);
      await expectMarksWereEnough();
      await f.resetBase();
    });

    it('keeps neither the write nor its marks when the marks cannot be written', async () => {
      const { id } = await sale({ activate: false });
      await settle();
      vi.spyOn(handle().pricingEngine.priceSurface, 'markWithin').mockRejectedValue(new Error('no marks'));
      await expect(f.system(() => f.books.activate(id))).rejects.toThrow('no marks');
      vi.restoreAllMocks();
      expect(await statusOf(id)).toBe('draft');
      expect(await marked()).toEqual([]);
    });
  });

  it('a list drafted and deleted at the same time leaves the order', async () => {
    const { id } = await sale();
    await settle();
    // The draft has not committed, and its marks are lost with it: the delete reads "active" and waits.
    let deleted: Promise<void> | undefined;
    await h.em().transactional(async (tx) => {
      await tx.execute(`update "price_lists" set "status" = 'draft' where "id" = ?`, [id]);
      deleted = f.system(() => f.books.deleteBook(id));
      await vi.waitFor(async () => {
        const [row] = await sql<{ n: number }>(
          `select count(*)::int as "n" from pg_stat_activity where "wait_event_type" = 'Lock' and "datname" = current_database()`,
        );
        expect(row!.n).toBeGreaterThan(0);
      });
    });
    await deleted;
    expect(await marked()).toEqual(['CH1/PLN']);
    await expectMarksWereEnough();
  });

  it('gives what a full rebuild gives after every step, for random changes and a moving clock', async () => {
    const seed = Number(process.env['LIST_CHANGES_SEED'] ?? 6);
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
    const steps = Number(process.env['LIST_CHANGES_STEPS'] ?? 120);
    const { CH1, CH2 } = f.channels;
    const channelSets = [[CH1], [CH2], [CH1, CH2]];
    const orgs = [f.orgs.Acme, f.orgs.Beta, f.orgs.Gamma];
    const amount = () => String(1 + below(120));

    const books: string[] = [];
    let made = 0;
    const add = async () => {
      const start = pick([null, -4, 1, 3, 6]);
      made += 1;
      const { id } = await f.book({
        name: `Random ${String(made).padStart(3, '0')}`,
        audience: pick(['everyone', 'everyone', { organizations: [pick(orgs)] }, { groups: [f.groups.Gold] }] as const) as 'everyone',
        channels: pick(channelSets),
        priority: below(4),
        startsAt: start === null ? null : from(start),
        endsAt: random() < 0.5 ? from(7 + below(5)) : null,
        rows: [{ product: pick(Object.values(f.products)), fixed: amount() }, { category: f.categories.screws, percent: `-${5 + below(40)}` }],
      });
      books.push(id);
    };
    for (let i = 0; i < 5; i += 1) await add();
    await settle();

    // A sweep is still to come: until it has, a list may be in the order or not.
    let down = false;
    let compared = 0;
    let moved = 0;
    let silent = 0;
    for (let step = 0; step < steps; step += 1) {
      // While the server is down, mostly the lists its sweep has yet to meet, and the writes that take
      // them out of its sight.
      const waiting = down
        ? (
            await sql<{ id: string }>(
              `select "id" from "price_lists" where ("status" = 'scheduled' and "starts_at" <= now())
                  or ("status" = 'active' and "ends_at" <= now()) order by "name"`,
            )
          ).map((row) => row.id)
        : [];
      const late = waiting.length > 0 && random() < 0.8;
      const id = pick(late ? waiting : books);
      const kind = late
        ? pick(['prolong', 'prolong', 'dates', 'dates', 'activate', 'draft', 'replace'] as const)
        : pick([...(['clock', 'dates'] as const).flatMap((k) => [k, k, k]), 'rows', 'priority', 'members', 'channels', 'activate', 'draft', 'replace', 'other'] as const);
      const note = `, seed ${seed}, step ${step}: ${kind} ${books.indexOf(id)}`;
      const before = JSON.stringify(await stored());
      // Something else may have refreshed the order since the clock moved.
      if (late && random() < 0.5) await rebuild();
      if (kind === 'prolong') {
        await patch(id, { endsAt: iso(1 + below(6)) });
      } else if (kind === 'clock') {
        await pass(1 + below(3));
        down = random() < 0.6;
      } else if (kind === 'dates') {
        const [row] = await sql<{ starts_at: string | null; ends_at: string | null }>(`select "starts_at", "ends_at" from "price_lists" where "id" = ?`, [id]);
        const startsAt = pick([null, iso(-1 - below(4)), iso(1 + below(5)), undefined]);
        const start = startsAt === undefined ? row!.starts_at : startsAt;
        const earliest = start === null ? Date.now() - 2 * DAY : new Date(start).getTime();
        const endsAt = pick([null, new Date(earliest + (1 + below(6)) * DAY).toISOString()]);
        await patch(id, { ...(startsAt === undefined ? {} : { startsAt }), endsAt });
      } else if (kind === 'rows') {
        if ((await statusOf(id)) === 'expired') continue;
        const [row] = await sql<{ over: boolean }>(`select coalesce("ends_at" <= now(), false) as "over" from "price_lists" where "id" = ?`, [id]);
        if (row!.over) continue;
        await setRow(id, pick(Object.values(f.products)).id, amount());
      } else if (kind === 'priority') {
        await patch(id, { priority: below(6) });
      } else if (kind === 'members') {
        const [row] = await sql<{ audience_kind: string }>(`select "audience_kind" from "price_lists" where "id" = ?`, [id]);
        if (row!.audience_kind !== 'organizations') continue;
        const memberIds = orgs.filter(() => random() < 0.6).map((o) => o.id);
        await patch(id, { audience: { kind: 'organizations', memberIds: memberIds.length > 0 ? memberIds : [orgs[0]!.id] } });
      } else if (kind === 'channels') {
        const channelIds = pick(channelSets).map((c) => c.id);
        if (random() < 0.5) await patch(id, { channelIds });
        else await f.system(() => f.books.replaceChannels(id, channelIds));
      } else if (kind === 'activate') {
        await f.system(() => f.books.activate(id));
      } else if (kind === 'draft') {
        await f.system(() => f.books.draftify(id));
      } else if (kind === 'replace') {
        await f.system(() => f.books.deleteBook(id));
        books.splice(books.indexOf(id), 1);
        await add();
      } else {
        // Something else refreshes the whole order, with a sweep still to come or not.
        await rebuild();
      }
      if (down && (kind === 'clock' || random() < 0.4)) {
        // Still down for the sweep; the admin's changes and the refresh go on.
        await settle();
        continue;
      }
      down = false;
      // As the timer does: one list may start and end, which takes two.
      while (Object.values(await sweep()).some((n) => n > 0));
      if ((await marked()).length === 0 && kind !== 'clock' && kind !== 'other') silent += 1;
      await settle();
      const narrow = await stored();
      await expectOrderIsLive(note);
      await rebuild();
      expect(await stored(), `a full rebuild gives another surface${note}`).toEqual(narrow);
      compared += 1;
      if (before !== JSON.stringify(narrow)) moved += 1;
    }
    // The run did compare, and both kinds of change were met.
    expect(compared, `seed ${seed}`).toBeGreaterThan(steps / 3);
    expect(moved, `seed ${seed}`).toBeGreaterThan(steps / 15);
    expect(silent, `seed ${seed}`).toBeGreaterThan(3);
  }, 10 * 60_000);
});
