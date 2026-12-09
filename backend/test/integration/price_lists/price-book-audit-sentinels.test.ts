import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PRICE_BOOK_ROW_WRITE_PORT,
  type PriceBook,
  type PriceBookRowWritePort,
} from '@endora-commerce/contracts';
import type { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues, type AuditSentinel } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { priceBookApi, type ApiClient } from '../../helpers/price-book-admin.js';

/**
 * The audit-state rule for price books (`specs/conventions/audit-state.md` §6,
 * D-288, owner ruling O-3; issue #470 stage 5). A price book and its rows are
 * `@RuleScoped`, and the platform audit log is one global table read under
 * `audit_log:read` without Organization reach, so a `price_list.*` entry
 * carries **names and structure**: ids, codes, dates, booleans, counts, the
 * names of what changed and `valueChangeId(s)`. The book's name, its priority,
 * its audience members, a duplicate's multiplier and every row's price and
 * quantity window go to the book's own price-change history instead, written
 * in the same Command, and the history reads serve them from there.
 *
 * One book walked through every Command that writes it, every value seeded
 * with a sentinel, then a copy, a base-price write and the deletes; every
 * audit entry those Commands wrote is handed to `expectNoAuditValues` and its
 * top-level keys to `PRICE_LISTS_AUDIT_KEYS`. Against the database, through
 * the real Command Bus and audit port, because the Commands lock, bump and
 * read rows by SQL a stand-in would have to reimplement. Every row it writes
 * is its own books', or the fixture's base prices, restored at the end.
 */

const S = {
  name: 'S470-NAME',
  nameNew: 'S470-NAME-NEW',
  copy: 'S470-COPY',
  amount: '470470.47',
  amountTwo: '470471.47',
  amountChanged: '470472.47',
  amountCategory: '470473.47',
  amountPort: '470474.47',
  percent: '-47.47',
  multiplier: '4.704747',
} as const;
const PRIORITY = 470471;
const PRIORITY_NEW = 470472;
const MIN_QUANTITY = 4704707;
const MAX_QUANTITY = 4704747;

describe('price_lists — the audit log carries names, never values (D-288, #470 stage 5)', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let api: ApiClient;
  let port: PriceBookRowWritePort;
  const B = '/api/v1/admin/price-books';
  const books: string[] = [];
  let sentinels: AuditSentinel[] = [];

  const resolve = <T>(name: string): T => (h.container as unknown as { resolve<U>(n: string): U }).resolve<T>(name);
  const entriesOf = async (bookId: string): Promise<AuditLogEntry[]> =>
    (await h.auditLogService.query({ objectType: 'price_list', objectId: bookId, limit: 500 })).reverse();
  const version = async (bookId: string) => (await api.get<{ data: PriceBook }>(`${B}/${bookId}`)).body.data.version;
  const ok = async <R extends { status: number; raw: string }>(run: Promise<R>): Promise<R> => {
    const res = await run;
    expect(res.status, res.raw).toBeLessThan(300);
    return res;
  };
  const changedFieldsOf = (entry: AuditLogEntry) => (entry.stateAfter ?? {})['changedFields'];
  const topLevelKeys = (entries: readonly AuditLogEntry[]) =>
    [...new Set(entries.flatMap((e) => [...Object.keys(e.stateBefore ?? {}), ...Object.keys(e.stateAfter ?? {})]))].sort();

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    api = priceBookApi(h);
    port = resolve<PriceBookRowWritePort>(PRICE_BOOK_ROW_WRITE_PORT);
    sentinels = [
      ...Object.values(S),
      470470.47,
      470471.47,
      470472.47,
      -47.47,
      PRIORITY,
      PRIORITY_NEW,
      MIN_QUANTITY,
      MAX_QUANTITY,
      f.orgs.Acme.id,
      f.orgs.Beta.id,
      f.orgs.Gamma.id,
    ];
  }, 5 * 60_000);

  afterAll(async () => {
    if (books.length > 0) {
      await h.em().fork().getConnection().execute(`delete from "price_lists" where "id" = any(?::uuid[])`, [`{${books.join(',')}}`]);
    }
    if (f) await f.resetBase();
    await teardownBackendServer(h);
  });

  it('every price-book Command records names and counts; the values reach only the book’s own history', async () => {
    // price_list.create
    const created = await ok(
      api.post<{ data: PriceBook }>(B, {
        name: S.name,
        type: 'regular',
        currencyCode: 'PLN',
        priority: PRIORITY,
        channelIds: [f.channels.CH1.id],
        audience: { kind: 'organizations', memberIds: [f.orgs.Acme.id, f.orgs.Beta.id] },
      }),
    );
    const id = created.body.data.id;
    books.push(id);

    // price_list.update — the header's values, a date, then the channel set.
    await ok(
      api.patch(`${B}/${id}`, {
        name: S.nameNew,
        priority: PRIORITY_NEW,
        endsAt: '2099-01-01T00:00:00.000Z',
        audience: { kind: 'organizations', memberIds: [f.orgs.Acme.id, f.orgs.Gamma.id] },
        expectedVersion: await version(id),
      }),
    );
    await ok(api.patch(`${B}/${id}`, { channelIds: [f.channels.CH1.id, f.channels.CH2.id], expectedVersion: await version(id) }));

    // price_list.rows_replace — added rows of every price kind, then a change and a removal.
    await ok(
      api.put(`${B}/${id}/rows`, {
        expectedVersion: await version(id),
        upsert: [
          { selection: { productId: f.products.P1.id }, minQuantity: 1, maxQuantity: MIN_QUANTITY - 1, price: { type: 'fixed', amount: S.amount } },
          { selection: { productId: f.products.P1.id }, minQuantity: MIN_QUANTITY, maxQuantity: MAX_QUANTITY, price: { type: 'fixed', amount: S.amountTwo } },
          { selection: { productId: f.products.P5.id, variantId: f.variants.P5r }, minQuantity: 1, price: { type: 'percent', percent: S.percent } },
          { selection: { categoryId: f.categories.bolts }, minQuantity: 1, price: { type: 'amount', amount: S.amountCategory } },
        ],
      }),
    );
    const stored = (await api.get<{ data: Array<{ id: string; minQuantity: number }> }>(`${B}/${id}/rows?productId=${f.products.P1.id}`)).body
      .data;
    const second = stored.find((row) => row.minQuantity === MIN_QUANTITY)!;
    await ok(
      api.put(`${B}/${id}/rows`, {
        expectedVersion: await version(id),
        upsert: [
          { selection: { productId: f.products.P1.id }, minQuantity: 1, maxQuantity: MIN_QUANTITY - 1, price: { type: 'fixed', amount: S.amountChanged } },
        ],
        delete: [second.id],
      }),
    );

    // price_list.book_rows_set and price_list.book_rows_remove, through the module port.
    await f.system(() => port.replaceBookRows(id, f.products.P2.id, { product: [{ minQuantity: 1, maxQuantity: null, amount: S.amountPort }] }));
    await f.system(() => port.removeBookRows(id, f.products.P2.id));

    // price_list.channels_replace, price_list.activate, price_list.draftify.
    await f.system(() => f.books.replaceChannels(id, [f.channels.CH1.id]));
    await ok(api.post(`${B}/${id}/activate`));
    await ok(api.post(`${B}/${id}/draftify`));

    // price_list.duplicate — the copy, with its own name, audience and a multiplier.
    const copied = await ok(
      api.post<{ data: PriceBook }>(`${B}/${id}/duplicate`, {
        name: S.copy,
        channelIds: [f.channels.CH1.id],
        currencyCode: 'PLN',
        audience: { kind: 'organizations', memberIds: [f.orgs.Beta.id] },
        amountMultiplier: S.multiplier,
      }),
    );
    const copyId = copied.body.data.id;
    books.push(copyId);

    // price_list.base_prices_set — the product's own tiers and a variant's adjustment.
    const baseEntries = () => h.auditLogService.query({ action: 'price_list.base_prices_set', limit: 500 });
    const earlier = new Set((await baseEntries()).map((entry) => entry.id));
    await ok(
      api.put(`${B}/base-prices/${f.products.P5.id}`, {
        byCurrency: {
          PLN: {
            product: [
              { minQuantity: 1, maxQuantity: MIN_QUANTITY - 1, amount: S.amount },
              { minQuantity: MIN_QUANTITY, maxQuantity: null, amount: S.amountTwo },
            ],
            variants: { [f.variants.P5r]: { type: 'percent', percent: S.percent } },
          },
        },
      }),
    );

    // The values are in the book's own history — read where they belong.
    const history = await ok(api.get<{ data: Array<{ id: string; headerAfter: Record<string, unknown> | null }> }>(`${B}/${id}/price-history`));
    expect(history.body.data.map((change) => change.headerAfter?.['name'])).toContain(S.nameNew);

    // price_list.delete, on the copy and on the book.
    await ok(api.delete(`${B}/${copyId}`));
    await ok(api.delete(`${B}/${id}`));

    const own = await entriesOf(id);
    const copy = await entriesOf(copyId);
    const base = (await baseEntries()).filter((entry) => !earlier.has(entry.id));
    expect(own.map((entry) => entry.action)).toEqual([
      'price_list.create',
      'price_list.update',
      'price_list.update',
      'price_list.rows_replace',
      'price_list.rows_replace',
      'price_list.book_rows_set',
      'price_list.book_rows_remove',
      'price_list.channels_replace',
      'price_list.activate',
      'price_list.draftify',
      'price_list.delete',
    ]);
    expect(copy.map((entry) => entry.action)).toEqual(['price_list.duplicate', 'price_list.delete']);
    expect(base).toHaveLength(1);
    const all = [...own, ...copy, ...base];

    expectNoAuditValues(all, sentinels);
    const { PRICE_LISTS_AUDIT_KEYS } = await import(
      '../../../../packages/modules/price_lists/src/backend/services/price-book-audit-state.js'
    );
    expect(topLevelKeys(all).filter((key) => !PRICE_LISTS_AUDIT_KEYS.has(key))).toEqual([]);

    // What changed is named.
    const [create, header, channels, added, changed, portSet, portRemove, replaced, activated, drafted, deleted] = own;
    expect(create!.stateAfter).toMatchObject({
      id,
      status: 'draft',
      currencyCode: 'PLN',
      audienceKind: 'organizations',
      memberCount: 2,
      channelIds: [f.channels.CH1.id],
      changedFields: ['audience', 'name', 'priority'],
      valueChangeId: expect.any(String),
    });
    expect(changedFieldsOf(header!)).toEqual(['audience', 'endsAt', 'name', 'priority']);
    expect(header!.stateAfter).toMatchObject({ endsAt: '2099-01-01T00:00:00.000Z', memberCount: 2, valueChangeId: expect.any(String) });
    expect(changedFieldsOf(channels!)).toEqual(['channelIds']);
    expect(channels!.stateAfter).not.toHaveProperty('valueChangeId');
    expect(added!.stateAfter).toMatchObject({ changedFields: ['rows'], addedCount: 4, changedCount: 0, removedCount: 0, valueChangeId: expect.any(String) });
    expect(changed!.stateAfter).toMatchObject({ changedFields: ['rows'], changedCount: 1, removedCount: 1 });
    expect(portSet!.stateAfter).toMatchObject({ productId: f.products.P2.id, changedFields: ['rows'], addedCount: 1 });
    expect(portRemove!.stateAfter).toMatchObject({ productId: f.products.P2.id, changedFields: ['rows'], removedCount: 1 });
    expect(changedFieldsOf(replaced!)).toEqual(['channelIds']);
    expect(changedFieldsOf(activated!)).toEqual(['everActivated', 'status']);
    expect(changedFieldsOf(drafted!)).toEqual(['status']);
    expect(deleted!.stateBefore).toMatchObject({ id, audienceKind: 'organizations', memberCount: 2, rowCount: 3 });
    expect(deleted!.stateAfter ?? null).toBeNull();
    expect(copy[0]!.stateAfter).toMatchObject({
      id: copyId,
      sourceBookId: id,
      rowCount: 3,
      memberCount: 1,
      changedFields: ['amountMultiplier', 'audience', 'name', 'priority', 'rows'],
      valueChangeId: expect.any(String),
    });
    expect(base[0]!.stateAfter).toMatchObject({
      productId: f.products.P5.id,
      changedFields: ['rows'],
      valueChangeIds: { PLN: expect.any(String) },
    });
  });
});
