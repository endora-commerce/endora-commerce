import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  StockSettlementConfirmResponseSchema,
  StockSettlementCurrentResponseSchema,
  StockSettlementItemsResponseSchema,
  StockSettlementQueuedResponseSchema,
  StockSettlementResponseSchema,
} from '@endora-commerce/contracts';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIES, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { sentStockFixture, type SentStockFixture } from '../../helpers/sent-stock-settlement-fixture.js';
import { runStockSettlementJob, type StockSettlementJobData } from '../../../../packages/modules/orders/dist/backend/workers/stock-settlement-worker.js';

/**
 * Issue #3898, part 3 — the routes of the screen that settles the stock of orders sent before the
 * 0.118.0 upgrade. Every route is gated by `inventory:write`; an item's order is named only for a
 * reader who may read orders. Every write is refused while `orders.consume_on_sent` or `inventory`
 * is off, and the items filter by outcome and by reason.
 *
 * The queue is the container's `orderStockSettlementQueue`, replaced here by one that runs each job
 * at once, the way the worker would, so a start's result can be read straight after it.
 */
const BASE = '/api/v1/admin/orders/stock-settlement';
const MINUTE = 60_000;

describe('orders stock-settlement routes (issue #3898) [contract]', () => {
  let h: BackendServerHandle;
  let f: SentStockFixture;
  const run = randomUUID().slice(0, 8);
  const SUPER = { b2b_session: 'stub-admin-session' };
  const STOCK_ONLY = { b2b_session: `stub-settle-stock-only-${run}` };
  const ORDERS_ONLY = { b2b_session: `stub-settle-orders-only-${run}` };
  const BOTH = { b2b_session: `stub-settle-both-${run}` };
  const jobs: StockSettlementJobData[] = [];
  let queueRuns = true;
  /** The queue answers that it runs, then fails to take the job. */
  let enqueueFails = false;
  const made: string[] = [];

  const asAdmin = async (key: string, permissions: string[]) => {
    const em = h.em();
    const role = em.create(AdminRole, { code: `settle_${key}_${run}`, name: `settle ${key} ${run}`, permissions });
    await em.persist(role).flush();
    const admin = em.create(AdminUser, {
      email: `settle-${key}-${run}@orders.local`,
      passwordHash: 'x'.repeat(60),
      adminRoleId: role.id,
      firstName: 'Stock',
      lastName: key,
    });
    await em.persist(admin).flush();
    return admin.id;
  };

  async function setSetting(code: string, value: unknown): Promise<void> {
    await f.sql(`update "settings" set "global_value" = ?::jsonb where "code" = ?`, [JSON.stringify(value), code]);
    await h.settings.cache.invalidate(code);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await sentStockFixture(h);
    ADMIN_COOKIES[STOCK_ONLY.b2b_session] = { adminUserId: await asAdmin('stock', ['inventory:write']) };
    ADMIN_COOKIES[ORDERS_ONLY.b2b_session] = { adminUserId: await asAdmin('orders', ['orders:read', 'orders:write', 'inventory:read']) };
    ADMIN_COOKIES[BOTH.b2b_session] = { adminUserId: await asAdmin('both', ['inventory:write', 'orders:read']) };
    const cradle = h.container.cradle as Record<string, unknown>;
    h.container.register({
      orderStockSettlementQueue: asValue({
        available: () => queueRuns,
        enqueue: async (job: StockSettlementJobData) => {
          if (!queueRuns) return false;
          if (enqueueFails) throw new Error('the queue refused the job');
          jobs.push(job);
          await runStockSettlementJob(
            {
              settlements: cradle['orderStockSettlementApplyService'] as never,
              previews: cradle['orderStockSettlementPreviewService'] as never,
              log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
            },
            job,
          );
          return true;
        },
      }),
    });
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  beforeEach(async () => {
    queueRuns = true;
    enqueueFails = false;
    jobs.length = 0;
    await setSetting('orders.stock.consume_on_sent', true);
    await setSetting('orders.stock.sent_status', 'shipment_sent');
    if (made.length > 0) {
      await f.sql(`update "orders" set "status" = 'on_hold' where "id" = any(?::uuid[])`, [`{${made.join(',')}}`]);
    }
    await f.sql(`update "order_stock_settlements" set "status" = 'abandoned' where "status" in ('previewing', 'previewed', 'applying')`);
  });

  async function sentOrder(productId: string, quantity: number): Promise<string> {
    const orderId = await f.place(productId, [{ variantId: null, quantity }]);
    made.push(orderId);
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [orderId]);
    await f.audit({
      action: 'order.status_transition',
      objectType: 'order',
      objectId: orderId,
      stateAfter: { status: 'shipment_sent' },
      actedAt: new Date(Date.now() - 60 * MINUTE),
    });
    return orderId;
  }

  async function stocked(onHand: number): Promise<{ productId: string; warehouseId: string }> {
    const warehouseId = await f.warehouse();
    const product = await f.product();
    await f.setOnHand(product.id, null, warehouseId, onHand);
    return { productId: product.id, warehouseId };
  }

  /** One consume and one listed order (counted by hand after it was sent). */
  async function twoOrders(): Promise<{ consumeOrder: string; listedOrder: string; listed: { productId: string; warehouseId: string } }> {
    const c = await stocked(10);
    const consumeOrder = await sentOrder(c.productId, 2);
    const listed = await stocked(10);
    const listedOrder = await sentOrder(listed.productId, 3);
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      payload: { productId: listed.productId, warehouseId: listed.warehouseId, onHand: 7 },
      cookies: SUPER,
    });
    expect(put.statusCode, put.body).toBe(200);
    return { consumeOrder, listedOrder, listed };
  }

  const prepare = async (cookies = SUPER): Promise<string> => {
    const res = await h.app.inject({ method: 'POST', url: BASE, cookies });
    expect(res.statusCode, res.body).toBe(202);
    return StockSettlementQueuedResponseSchema.parse(res.json()).data.settlementId;
  };

  it('prepares a preview through the queue, and reads it with totals, progress and reasons', async () => {
    const empty = await h.app.inject({ method: 'GET', url: BASE, cookies: STOCK_ONLY });
    expect(empty.statusCode, empty.body).toBe(200);
    StockSettlementCurrentResponseSchema.parse(empty.json());

    await twoOrders();
    const id = await prepare(STOCK_ONLY);
    expect(jobs).toEqual([{ kind: 'preview' }]);

    const read = await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: STOCK_ONLY });
    expect(read.statusCode, read.body).toBe(200);
    const settlement = StockSettlementResponseSchema.parse(read.json()).data;
    expect(settlement.status).toBe('previewed');
    expect(settlement.totals?.byOutcome.consume.allocations).toBeGreaterThanOrEqual(1);
    expect(settlement.totals?.byOutcome.listed.allocations).toBeGreaterThanOrEqual(1);
    expect(settlement.progress.pending).toBe(settlement.progress.items);
    expect(settlement.reasons.map((r) => r.reason)).toContain('counted_by_hand_after_sent');

    const current = StockSettlementCurrentResponseSchema.parse((await h.app.inject({ method: 'GET', url: BASE, cookies: STOCK_ONLY })).json());
    expect(current.data?.id).toBe(id);

    const again = await h.app.inject({ method: 'POST', url: BASE, cookies: STOCK_ONLY });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_OPEN);
  });

  it('serves the shop’s time zone, the default channel’s, on every settlement it answers (issue #3964)', async () => {
    const [channel] = await f.sql<{ code: string }>(`select "code" from "sales_channels" where "system_default" = true`);
    const zoneOn = (value: string) =>
      h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/settings/sales_channels.time_zone/value',
        cookies: SUPER,
        payload: { scope: 'subset', salesChannelCodes: [channel!.code], value },
      });
    await twoOrders();
    const id = await prepare();
    const read = async () => StockSettlementResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: SUPER })).json()).data;
    try {
      const stored = await zoneOn('America/New_York');
      expect(stored.statusCode, stored.body).toBe(200);
      expect((await read()).timeZone).toBe('America/New_York');
      const current = StockSettlementCurrentResponseSchema.parse((await h.app.inject({ method: 'GET', url: BASE, cookies: SUPER })).json());
      expect(current.data?.timeZone).toBe('America/New_York');
      expect((await zoneOn('Asia/Tokyo')).statusCode).toBe(200);
      expect((await read()).timeZone).toBe('Asia/Tokyo');
    } finally {
      await f.sql(
        `delete from "setting_values" where "setting_id" = (select "id" from "settings" where "code" = 'sales_channels.time_zone')`,
      );
      await h.settings.cache.invalidate('sales_channels.time_zone');
    }
  });

  it('filters the items by outcome and by reason, and pages them', async () => {
    const { listedOrder } = await twoOrders();
    const id = await prepare();

    const listed = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?outcome=listed`, cookies: SUPER })).json(),
    );
    expect(listed.data.length).toBeGreaterThanOrEqual(1);
    expect(listed.data.every((item) => item.outcome === 'listed')).toBe(true);
    expect(listed.data.map((item) => item.order?.id)).toContain(listedOrder);

    const byReason = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?reason=counted_by_hand_after_sent`, cookies: SUPER })).json(),
    );
    expect(byReason.data.length).toBeGreaterThanOrEqual(1);
    expect(byReason.data.every((item) => item.reason === 'counted_by_hand_after_sent')).toBe(true);
    expect(byReason.total).toBe(byReason.data.length);

    const none = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?outcome=consume&reason=counted_by_hand_after_sent`, cookies: SUPER })).json(),
    );
    expect(none.data).toEqual([]);
    expect(none.total).toBe(0);

    const first = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?limit=1`, cookies: SUPER })).json(),
    );
    expect(first.data).toHaveLength(1);
    expect(first.pagination.hasMore).toBe(true);
    const second = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?limit=1&cursor=${first.pagination.cursor}`, cookies: SUPER })).json(),
    );
    expect(second.data[0]?.id).not.toBe(first.data[0]?.id);

    const bad = await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?outcome=lost`, cookies: SUPER });
    expect(bad.statusCode).toBe(400);
  });

  it('names an item’s order only for a reader who may read orders', async () => {
    await twoOrders();
    const id = await prepare();
    const stockOnly = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items`, cookies: STOCK_ONLY })).json(),
    );
    expect(stockOnly.data.length).toBeGreaterThan(0);
    expect(stockOnly.data.every((item) => item.order === null)).toBe(true);
    const both = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items`, cookies: BOTH })).json(),
    );
    expect(both.data.every((item) => item.order !== null && typeof item.order.id === 'string')).toBe(true);
  });

  it('names the variant of a line, and answers the line of a variant the catalogue no longer has without one', async () => {
    const warehouseId = await f.warehouse();
    const product = await f.product(2);
    const [kept, gone] = product.variants as [string, string];
    await f.setOnHand(product.id, null, warehouseId, 20);
    const orderId = await f.place(product.id, [
      { variantId: kept, quantity: 2 },
      { variantId: gone, quantity: 1 },
    ]);
    made.push(orderId);
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [orderId]);
    // A variant deleted on its own leaves no row; one deleted with its product keeps its SKU.
    await f.sql(`delete from "product_variants" where "id" = ?`, [gone]);
    const id = await prepare();
    const answer = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?limit=200`, cookies: SUPER })).json(),
    );
    const mine = answer.data.filter((line) => line.productId === product.id);
    expect(mine).toHaveLength(2);
    expect(mine.find((line) => line.variantId === kept)?.variantSku).toBe(`${product.sku}-V0`);
    expect(mine.find((line) => line.variantId === gone)?.variantSku).toBeNull();
    expect(answer.data.filter((line) => line.variantId === null).every((line) => line.variantSku === null)).toBe(true);
  });

  it('gates every route by inventory:write', async () => {
    await twoOrders();
    const id = await prepare();
    const routes: Array<{ method: 'GET' | 'POST'; url: string; payload?: unknown }> = [
      { method: 'GET', url: BASE },
      { method: 'POST', url: BASE },
      { method: 'GET', url: `${BASE}/${id}` },
      { method: 'GET', url: `${BASE}/${id}/items` },
      { method: 'POST', url: `${BASE}/${id}/confirm`, payload: { itemIds: [randomUUID()] } },
      { method: 'POST', url: `${BASE}/${id}/apply` },
      { method: 'POST', url: `${BASE}/${id}/abandon` },
    ];
    for (const route of routes) {
      const refused = await h.app.inject({ ...route, cookies: ORDERS_ONLY } as never);
      expect(refused.statusCode, `${route.method} ${route.url}`).toBe(403);
      const anonymous = await h.app.inject(route as never);
      expect(anonymous.statusCode, `${route.method} ${route.url}`).toBe(401);
    }
    expect((await h.app.inject({ method: 'GET', url: `${BASE}/${randomUUID()}`, cookies: STOCK_ONLY })).statusCode).toBe(404);
  });

  it('is refused, in words, to an administrator who sees only some customers, whatever they are allowed', async () => {
    // The settlement covers every customer's orders: a reach limited to some of them reaches none of it.
    const { listedOrder } = await twoOrders();
    const id = await prepare();
    const cookie = `stub-settle-rep-${run}`;
    const em = h.em().fork();
    const role =
      (await em.findOne(AdminRole, { code: 'sales_representative' })) ??
      em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: [] });
    role.permissions = [...new Set([...role.permissions, 'inventory:write', 'orders:read'])];
    await em.persist(role).flush();
    const rep = em.create(AdminUser, {
      email: `settle-rep-${run}@orders.local`,
      passwordHash: 'x'.repeat(60),
      adminRoleId: role.id,
      firstName: 'Stock',
      lastName: 'Rep',
    });
    await em.persist(rep).flush();
    await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id })).flush();
    ADMIN_COOKIES[cookie] = { adminUserId: rep.id };
    const listedId = (await f.sql<{ id: string }>(`select "id" from "order_stock_settlement_items" where "settlement_id" = ? and "order_id" = ?`, [id, listedOrder]))[0]!.id;
    try {
      const routes: Array<{ method: 'GET' | 'POST'; url: string; payload?: unknown }> = [
        { method: 'GET', url: BASE },
        { method: 'POST', url: BASE },
        { method: 'GET', url: `${BASE}/${id}` },
        { method: 'GET', url: `${BASE}/${id}/items` },
        { method: 'POST', url: `${BASE}/${id}/confirm`, payload: { itemIds: [listedId] } },
        { method: 'POST', url: `${BASE}/${id}/apply` },
        { method: 'POST', url: `${BASE}/${id}/abandon` },
      ];
      for (const route of routes) {
        const refused = await h.app.inject({ ...route, cookies: { b2b_session: cookie } } as never);
        expect(refused.statusCode, `${route.method} ${route.url}: ${refused.body}`).toBe(403);
        const body = refused.json() as { error: { code: string; message: string } };
        expect(body.error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_SCOPE_REFUSED);
        expect(body.error.message).toMatch(/every customer/);
      }
      // Nothing was written: the line is still listed and the settlement still a preview.
      const [item] = await f.sql<{ outcome: string }>(`select "outcome" from "order_stock_settlement_items" where "id" = ?`, [listedId]);
      expect(item!.outcome).toBe('listed');
      const [row] = await f.sql<{ status: string }>(`select "status" from "order_stock_settlements" where "id" = ?`, [id]);
      expect(row!.status).toBe('previewed');
    } finally {
      delete ADMIN_COOKIES[cookie];
      await f.sql(`delete from "organization_sales_rep_assignments" where "admin_user_id" = ?`, [rep.id]);
    }
  });

  it('offers the palette entry only to an administrator who sees every customer (issue #3964)', async () => {
    const paletteIds = async (cookies: Record<string, string>, language = 'en'): Promise<string[]> => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/admin-actions?language=${language}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: { data: Array<{ moduleId: string; actionId: string }> } }).data.data
        .filter((action) => action.moduleId === 'inventory')
        .map((action) => action.actionId);
    };
    expect(await paletteIds(STOCK_ONLY)).toContain('stock-settlement');

    const cookie = `stub-settle-palette-rep-${run}`;
    const em = h.em().fork();
    const role =
      (await em.findOne(AdminRole, { code: 'sales_representative' })) ??
      em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: [] });
    role.permissions = [...new Set([...role.permissions, 'inventory:write', 'orders:read'])];
    await em.persist(role).flush();
    const rep = em.create(AdminUser, {
      email: `settle-palette-rep-${run}@orders.local`,
      passwordHash: 'x'.repeat(60),
      adminRoleId: role.id,
      firstName: 'Stock',
      lastName: 'Palette',
    });
    await em.persist(rep).flush();
    ADMIN_COOKIES[cookie] = { adminUserId: rep.id };
    try {
      // Before the reach is restricted the entry is offered; once it is, the next read leaves it
      // out, in every language the palette asks in, while inventory's other entries stay. The
      // entry is `inventory`'s since issue #3997.
      await f.sql(`update "admin_users" set "admin_role_id" = ? where "id" = ?`, [
        (await em.findOneOrFail(AdminRole, { code: `settle_both_${run}` })).id,
        rep.id,
      ]);
      expect(await paletteIds({ b2b_session: cookie })).toContain('stock-settlement');
      await f.sql(`update "admin_users" set "admin_role_id" = ? where "id" = ?`, [role.id, rep.id]);
      await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id })).flush();
      for (const language of ['en', 'pl']) {
        const ids = await paletteIds({ b2b_session: cookie }, language);
        expect(ids, language).not.toContain('stock-settlement');
        expect(ids.length, language).toBeGreaterThan(0);
      }
    } finally {
      delete ADMIN_COOKIES[cookie];
      await f.sql(`delete from "organization_sales_rep_assignments" where "admin_user_id" = ?`, [rep.id]);
    }
  });

  it('confirms listed items as frees for the operator, and leaves every other item', async () => {
    await twoOrders();
    const id = await prepare();
    const all = StockSettlementItemsResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items`, cookies: SUPER })).json());
    const listed = all.data.filter((item) => item.outcome === 'listed');
    const consume = all.data.filter((item) => item.outcome === 'consume');
    expect(listed.length).toBeGreaterThan(0);

    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${id}/confirm`,
      payload: { itemIds: [...listed.map((item) => item.id), consume[0]!.id] },
      cookies: STOCK_ONLY,
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = StockSettlementConfirmResponseSchema.parse(res.json()).data;
    expect(body.confirmed).toBe(listed.length);
    expect(body.settlement.totals?.byOutcome.listed.allocations).toBe(0);

    const confirmed = StockSettlementItemsResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${id}/items?reason=operator_confirmed`, cookies: SUPER })).json(),
    );
    expect(confirmed.data.map((item) => item.id).sort()).toEqual(listed.map((item) => item.id).sort());
    expect(confirmed.data.every((item) => item.outcome === 'free' && item.confirmedAt !== null)).toBe(true);
    const audits = await f.sql<{ id: string }>(
      `select "id" from "audit_log_entries" where "action" = 'order.stock_settlement.confirm' and "object_id" = ?`,
      [id],
    );
    expect(audits).toHaveLength(1);

    const bad = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/confirm`, payload: { itemIds: [] }, cookies: SUPER });
    expect(bad.statusCode).toBe(400);
  });

  it('applies through the queue, then refuses a second confirm and apply', async () => {
    await twoOrders();
    const id = await prepare();
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/apply`, cookies: STOCK_ONLY });
    expect(res.statusCode, res.body).toBe(202);
    expect(StockSettlementQueuedResponseSchema.parse(res.json()).data.status).toBe('applying');
    expect(jobs.at(-1)).toEqual({ kind: 'apply', settlementId: id });

    const read = StockSettlementResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: SUPER })).json()).data;
    expect(read.status).toBe('finished');
    expect(read.applied?.done.consume.allocations).toBeGreaterThanOrEqual(1);
    expect(read.applied?.differsFromPreview).toBe(false);
    expect(read.progress.pending).toBe(0);

    const confirm = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/confirm`, payload: { itemIds: [randomUUID()] }, cookies: SUPER });
    expect(confirm.statusCode).toBe(409);
    expect(confirm.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED);
    const again = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/apply`, cookies: SUPER });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED);
  });

  it('abandons a preview so another can be prepared', async () => {
    await twoOrders();
    const id = await prepare();
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/abandon`, cookies: STOCK_ONLY });
    expect(res.statusCode, res.body).toBe(200);
    expect(StockSettlementResponseSchema.parse(res.json()).data.status).toBe('abandoned');
    const again = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/abandon`, cookies: STOCK_ONLY });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED);
    expect(await prepare()).not.toBe(id);
  });

  it('continues only the preview it names: abandoned meanwhile, it opens none (issue #3997)', async () => {
    await twoOrders();
    const id = await prepare();
    const openCount = async () =>
      (await f.sql<{ n: number }>(`select count(*)::int as "n" from "order_stock_settlements" where "status" in ('previewing', 'previewed', 'applying')`))[0]!.n;

    // Still being prepared: carried on, the same settlement.
    await f.sql(`update "order_stock_settlements" set "status" = 'previewing' where "id" = ?`, [id]);
    jobs.length = 0;
    const carried = await h.app.inject({ method: 'POST', url: BASE, cookies: STOCK_ONLY, payload: { settlementId: id } });
    expect(carried.statusCode, carried.body).toBe(202);
    expect(carried.json().data.settlementId).toBe(id);
    expect(jobs).toEqual([{ kind: 'preview' }]);

    // Another settlement named while this one is open: refused as open.
    const other = await h.app.inject({ method: 'POST', url: BASE, cookies: STOCK_ONLY, payload: { settlementId: randomUUID() } });
    expect(other.statusCode, other.body).toBe(409);
    expect(other.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_OPEN);

    // Abandoned by someone else: no new settlement with a new day, and no job.
    const abandoned = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/abandon`, cookies: STOCK_ONLY });
    expect(abandoned.statusCode, abandoned.body).toBe(200);
    jobs.length = 0;
    const res = await h.app.inject({ method: 'POST', url: BASE, cookies: STOCK_ONLY, payload: { settlementId: id } });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED);
    expect(await openCount()).toBe(0);
    expect(jobs).toEqual([]);

    // Named nothing: a first start opens a new one, as before.
    expect(await prepare()).not.toBe(id);
  });

  it('refuses every write while the switch is off, and keeps the settlement readable', async () => {
    await twoOrders();
    const id = await prepare();
    await setSetting('orders.stock.consume_on_sent', false);
    for (const route of [
      { method: 'POST' as const, url: BASE },
      { method: 'POST' as const, url: `${BASE}/${id}/confirm`, payload: { itemIds: [randomUUID()] } },
      { method: 'POST' as const, url: `${BASE}/${id}/apply` },
    ]) {
      const res = await h.app.inject({ ...route, cookies: SUPER });
      expect(res.statusCode, route.url).toBe(409);
      expect(res.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF);
    }
    const read = await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: SUPER });
    expect(read.statusCode).toBe(200);
    // Issue #3964 — the screen is told why nothing moves, rather than left to wait.
    expect(StockSettlementResponseSchema.parse(read.json()).data.consumeOnSent).toBe(false);
    expect(jobs).toEqual([{ kind: 'preview' }]);
  });

  it('says the switch is on, and when a step of the settlement last moved (issue #3964)', async () => {
    await twoOrders();
    const before = Date.now();
    const id = await prepare();
    const read = StockSettlementResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: SUPER })).json()).data;
    expect(read.consumeOnSent).toBe(true);
    expect(read.lastProgressAt).not.toBeNull();
    expect(Date.parse(read.lastProgressAt!)).toBeGreaterThanOrEqual(before - 1000);
  });

  it('refuses every route while inventory is off', async () => {
    await twoOrders();
    const id = await prepare();
    await withModuleOff('inventory', 'deactivated', async () => {
      for (const route of [
        { method: 'GET' as const, url: BASE },
        { method: 'POST' as const, url: BASE },
        { method: 'GET' as const, url: `${BASE}/${id}` },
        { method: 'GET' as const, url: `${BASE}/${id}/items` },
        { method: 'POST' as const, url: `${BASE}/${id}/confirm`, payload: { itemIds: [randomUUID()] } },
        { method: 'POST' as const, url: `${BASE}/${id}/apply` },
        { method: 'POST' as const, url: `${BASE}/${id}/abandon` },
      ]) {
        const res = await h.app.inject({ ...route, cookies: SUPER });
        expect(res.statusCode, `${route.method} ${route.url}`).toBe(503);
        expect(res.json().error.code).toBe(ERROR_CODES.MODULE_DISABLED);
      }
    });
    expect(jobs).toEqual([{ kind: 'preview' }]);
  });

  it('offers the palette entry while inventory is on, and none while it is off (issue #3997)', async () => {
    const paletteIds = async (): Promise<string[]> => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=en', cookies: SUPER });
      expect(res.statusCode, 'the palette registry must answer').toBe(200);
      return (res.json() as { data: { data: { actionId: string }[] } }).data.data.map((action) => action.actionId);
    };
    // The positive control first: a registry answering nothing would pass the off case alone.
    expect(await paletteIds()).toContain('stock-settlement');
    await withModuleOff('inventory', 'deactivated', async () => {
      expect(await paletteIds()).not.toContain('stock-settlement');
    });
    expect(await paletteIds()).toContain('stock-settlement');
  });

  it('says so when no queue runs, and opens nothing', async () => {
    await twoOrders();
    queueRuns = false;
    const res = await h.app.inject({ method: 'POST', url: BASE, cookies: SUPER });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_QUEUE_UNAVAILABLE);
    const open = await f.sql<{ id: string }>(`select "id" from "order_stock_settlements" where "status" in ('previewing', 'previewed', 'applying')`);
    expect(open).toEqual([]);
  });

  it('answers an unknown settlement with its 404 on every id route, even with no queue running', async () => {
    queueRuns = false;
    const unknown = randomUUID();
    const routes: Array<{ method: 'GET' | 'POST'; url: string; payload?: unknown }> = [
      { method: 'GET', url: `${BASE}/${unknown}` },
      { method: 'GET', url: `${BASE}/${unknown}/items` },
      { method: 'POST', url: `${BASE}/${unknown}/confirm`, payload: { itemIds: [randomUUID()] } },
      { method: 'POST', url: `${BASE}/${unknown}/apply` },
      { method: 'POST', url: `${BASE}/${unknown}/abandon` },
    ];
    for (const route of routes) {
      const res = await h.app.inject({ ...route, cookies: SUPER } as never);
      expect(res.statusCode, `${route.method} ${route.url}: ${res.body}`).toBe(404);
      expect(res.json().error.code).toBe(ERROR_CODES.NOT_FOUND);
    }
    // A value that is not a uuid names no settlement either: the same 404, never a 400 (issue #781).
    for (const route of routes) {
      const res = await h.app.inject({ ...route, url: route.url.replace(unknown, '1c0785cf'), cookies: SUPER } as never);
      expect(res.statusCode, `${route.method} ${route.url} malformed: ${res.body}`).toBe(404);
      expect(res.json().error.code).toBe(ERROR_CODES.NOT_FOUND);
    }
    // Still 404 while the switch is off: there is nothing to refuse.
    await setSetting('orders.stock.consume_on_sent', false);
    for (const route of routes.filter((r) => r.method === 'POST')) {
      const res = await h.app.inject({ ...route, cookies: SUPER } as never);
      expect(res.statusCode, `${route.method} ${route.url}: ${res.body}`).toBe(404);
    }
    expect(jobs).toEqual([]);
  });

  it('refuses to apply a settlement that cannot be applied for its state, before it asks for the queue', async () => {
    await twoOrders();
    const id = await prepare();
    const abandoned = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/abandon`, cookies: SUPER });
    expect(abandoned.statusCode, abandoned.body).toBe(200);
    queueRuns = false;
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/apply`, cookies: SUPER });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_NOT_PREVIEWED);
    const [row] = await f.sql<{ status: string }>(`select "status" from "order_stock_settlements" where "id" = ?`, [id]);
    expect(row!.status).toBe('abandoned');
  });

  it('still says so when no queue runs for a settlement that could be applied, and leaves it previewed', async () => {
    await twoOrders();
    const id = await prepare();
    queueRuns = false;
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/apply`, cookies: SUPER });
    expect(res.statusCode, res.body).toBe(503);
    expect(res.json().error.code).toBe(ERROR_CODES.STOCK_SETTLEMENT_QUEUE_UNAVAILABLE);
    const [row] = await f.sql<{ status: string }>(`select "status" from "order_stock_settlements" where "id" = ?`, [id]);
    expect(row!.status).toBe('previewed');
  });

  it('keeps a failed batch on the screen when Continue applying cannot queue the run (issue #3964)', async () => {
    await twoOrders();
    const id = await prepare();
    await f.sql(`update "order_stock_settlements" set "status" = 'applying', "started_at" = now(), "last_error" = 'deadlock detected' where "id" = ?`, [id]);
    enqueueFails = true;
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/${id}/apply`, cookies: SUPER });
    expect(res.statusCode, res.body).toBe(500);
    const [row] = await f.sql<{ last_error: string | null }>(`select "last_error" from "order_stock_settlements" where "id" = ?`, [id]);
    expect(row!.last_error).toBe('deadlock detected');
  });
});
