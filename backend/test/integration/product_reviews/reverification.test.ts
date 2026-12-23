import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PRODUCT_REVIEW_EVENTS } from '@endora-commerce/contracts';
import type {
  ReverificationService,
  ReverifyRequest,
} from '../../../../packages/modules/product_reviews/src/backend/services/reverification.service.js';
import type { ReviewErasureService } from '../../../../packages/modules/product_reviews/src/backend/services/review-erasure.service.js';
import {
  runProductReviewsMaintenanceJob,
  runReverifyJob,
  type ProductReviewsMaintenanceJobDeps,
} from '../../../../packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import {
  PR_CHANNEL_A,
  channelIdOf,
  clearProductReviews,
  deletePurchases,
  insertPurchase,
  insertReview,
  readRows,
  recountSummaries,
  type ReviewAuthor,
} from '../../helpers/seed-product-reviews.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/` T047b, T047c against Postgres and the real ports — the badge follows its
 * order (FR-019, SC-011, research R-5a, option D). What a decision is made of is
 * `reverification.service.test.ts`'s; refunds and complaints are `refund-parity.test.ts`'s.
 */

const DAY = 24 * 60 * 60 * 1000;
const RUN = randomUUID().slice(0, 8);
const ago = (days: number): Date => new Date(Date.now() - days * DAY);

describe('product_reviews — the badge follows its order', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let orgA: string;
  let orgB: string;
  const asked: ReverifyRequest[] = [];
  const accounts: string[] = [];
  const orders: string[] = [];
  const announced: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: {
        productReviewsReverifyProducer: {
          enqueue: async (request: ReverifyRequest) => asked.push(request) > 0,
          close: async () => undefined,
        },
      },
    });
    channelId = await channelIdOf(h, PR_CHANNEL_A);
    orgA = await seedCrmOrganization(h.em(), `product-reviews-reverify-a-${RUN}`);
    orgB = await seedCrmOrganization(h.em(), `product-reviews-reverify-b-${RUN}`);
    h.eventBus.on(PRODUCT_REVIEW_EVENTS.VERIFICATION_CHANGED as never, ((payload: Record<string, unknown>) => {
      announced.push(payload);
    }) as never);
  }, 120_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearProductReviews(h);
    await deletePurchases(h, orders.splice(0));
    asked.length = 0;
    announced.length = 0;
  });

  afterAll(async () => {
    if (h && accounts.length > 0) {
      await readRows(h, `delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
    }
    await teardownBackendServer(h);
  });

  async function author(organizationId = orgA): Promise<ReviewAuthor> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${randomUUID()}@product-reviews-reverify.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Reverify',
      lastName: RUN,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return { customerAccountId: row.id, organizationId };
  }

  async function purchase(by: ReviewAuthor, productId: string, extra: Partial<Parameters<typeof insertPurchase>[1]> = {}): Promise<string> {
    const id = await insertPurchase(h, { ...by, salesChannelId: channelId, productId, placedAt: ago(10), ...extra });
    orders.push(id);
    return id;
  }

  const verifiedBy = (orderId: string, extra: Record<string, unknown> = {}) => ({
    verified: true,
    verification_basis: 'order',
    verified_order_id: orderId,
    verified_checked_at: ago(1),
    authored_at: ago(5),
    ...extra,
  });
  const unverified = (extra: Record<string, unknown> = {}) => ({ authored_at: ago(5), ...extra });
  const review = (by: ReviewAuthor, productId: string, overrides: Record<string, unknown>) =>
    insertReview(h, { productId, salesChannelId: channelId, author: by, overrides });

  const row = async (id: string) => (await readRows(h, `select * from "product_reviews" where "id" = ?`, [id]))[0]!;
  const badge = async (id: string) => {
    const stored = await row(id);
    return [stored.verified, stored.verified_order_id];
  };
  const setOrder = (id: string, column: 'status' | 'payment_status', value: string) =>
    readRows(h, `update "orders" set "${column}" = ? where "id" = ?`, [value, id]);
  const move = async (by: ReviewAuthor, organizationId: string) => {
    const [role] = await readRows<{ id: string }>(h, `select "id" from "organization_roles" where "organization_id" = ? limit 1`, [organizationId]);
    await readRows(h, `update "customer_accounts" set "organization_id" = ?, "organization_role_id" = ? where "id" = ?`, [organizationId, role!.id, by.customerAccountId]);
  };
  const deps = () => h.container.resolve<ProductReviewsMaintenanceJobDeps>('productReviewsMaintenanceDeps');
  const service = () => h.container.resolve<ReverificationService>('productReviewsReverification');
  const job = (trigger: ReverifyRequest['trigger'], orderId: string) => runWithoutTenantContext(() => runReverifyJob(deps(), { trigger, orderId }));

  /** Announces an event as its owner does, and runs the jobs the module's subscribers asked for. */
  async function announce(eventName: string, payload: Record<string, unknown>): Promise<ReverifyRequest[]> {
    await h.eventBus.run(async () => {
      h.eventBus.emit(eventName as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...payload } as never);
    });
    const requests = asked.splice(0);
    for (const request of requests) await job(request.trigger, request.orderId);
    return requests;
  }

  it('a cancelled order takes the badge with it: count, event and audit say so, and nothing names the order', async () => {
    const from = new Date();
    const by = await author();
    const productId = randomUUID();
    const orderId = await purchase(by, productId);
    const id = await review(by, productId, verifiedBy(orderId));
    await recountSummaries(h, [productId]);
    const verifiedCount = async () =>
      (await readRows(h, `select "verified_count" from "product_review_rating_summaries" where "product_id" = ?`, [productId]))[0]!['verified_count'];
    expect(await verifiedCount()).toBe(1);

    await setOrder(orderId, 'status', 'cancelled');
    expect(await announce('order.cancelled.v1', { orderId })).toEqual([{ trigger: 'revoke', orderId }]);

    expect(await row(id)).toMatchObject({ verified: false, verification_basis: null, verified_order_id: orderId, status: 'approved', version: 2 });
    expect(await verifiedCount()).toBe(0);
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({ reviewId: id, productId, verified: false });
    const entries = (await h.auditLogService.query({ action: 'product_review.reverify' })).filter((entry) => entry.actedAt >= from);
    expect(entries).toHaveLength(1);
    for (const text of [JSON.stringify(announced), JSON.stringify(entries)]) {
      for (const secret of [orderId, orgA, by.customerAccountId]) expect(text).not.toContain(secret);
    }

    // Delivered again: nothing is left to change.
    await announce('order.cancelled.v1', { orderId });
    expect(announced).toHaveLength(1);
    expect((await row(id))['version']).toBe(2);
  });

  it('keeps the badge of an order that counts behind twenty newer ones that do not', async () => {
    const by = await author();
    const productId = randomUUID();
    const earned = await purchase(by, productId);
    for (let n = 0; n < 20; n += 1) await purchase(by, productId, { placedAt: ago(9), paymentStatus: 'refunded' });
    const id = await review(by, productId, verifiedBy(earned));

    await job('revoke', earned);
    expect(await badge(id)).toEqual([true, earned]);
  });

  it('moves to another order that qualifies, without a public change', async () => {
    const by = await author();
    const productId = randomUUID();
    const [earned, other] = [await purchase(by, productId), await purchase(by, productId, { placedAt: ago(20) })];
    const id = await review(by, productId, verifiedBy(earned));
    await setOrder(earned, 'payment_status', 'failed');
    await announce('payment.failed.v1', { orderId: earned });
    expect(await badge(id)).toEqual([true, other]);
    expect(announced).toEqual([]);
  });

  it('a payment grants the badge to a review written after the order was placed, and to no earlier one', async () => {
    const [by, early] = [await author(), await author()];
    const productId = randomUUID();
    const [orderId, late] = [
      await purchase(by, productId, { paymentStatus: 'awaiting_payment' }),
      await purchase(early, productId, { paymentStatus: 'awaiting_payment', placedAt: ago(2) }),
    ];
    const id = await review(by, productId, unverified());
    const before = await review(early, productId, unverified());
    await announce('payment.received.v1', { orderId });
    expect(await badge(id)).toEqual([false, null]);
    await setOrder(orderId, 'payment_status', 'paid');
    await setOrder(late, 'payment_status', 'paid');
    await announce('order.payment_status_changed.v1', { orderId, to: 'paid' });
    await announce('payment.received.v1', { orderId: late });
    expect(await badge(id)).toEqual([true, orderId]);
    expect(await badge(before)).toEqual([false, null]);
  });

  describe('an author who moved to another organisation', () => {
    it('keeps the badge while the order is good and loses it with that order, though another there qualifies', async () => {
      const by = await author();
      const productId = randomUUID();
      const [earned] = [await purchase(by, productId), await purchase(by, productId, { placedAt: ago(20) })];
      const id = await review(by, productId, verifiedBy(earned));
      await move(by, orgB);
      await job('revoke', earned);
      expect(await badge(id)).toEqual([true, earned]);
      await setOrder(earned, 'status', 'cancelled');
      await job('revoke', earned);
      expect(await badge(id)).toEqual([false, earned]);
    });

    it('is granted nothing for an order of the former one', async () => {
      const by = await author();
      const productId = randomUUID();
      const orderId = await purchase(by, productId);
      const id = await review(by, productId, unverified());
      await move(by, orgB);
      await job('grant', orderId);
      expect(await badge(id)).toEqual([false, null]);
    });
  });

  it('a blocked account loses the badge, and its order stays unnamed in the log', async () => {
    const by = await author();
    const productId = randomUUID();
    const orderId = await purchase(by, productId);
    const id = await review(by, productId, verifiedBy(orderId));
    await readRows(h, `update "customer_accounts" set "blocked_at" = now() where "id" = ?`, [by.customerAccountId]);
    await job('revoke', orderId);
    expect(await badge(id)).toEqual([false, orderId]);
  });

  describe('erasure wins', () => {
    const erase = (by: ReviewAuthor) => h.container.resolve<ReviewErasureService>('productReviewsErasureService').eraseForAccount(by.customerAccountId);

    it('an author erased between the decision and the write: nothing is written', async () => {
      const by = await author();
      const productId = randomUUID();
      const orderId = await purchase(by, productId);
      const id = await review(by, productId, unverified());
      const decide = service().decide.bind(service());
      vi.spyOn(service(), 'decide').mockImplementationOnce(async (...args) => {
        const decision = await decide(...args);
        expect(decision.verified).toBe(true);
        await erase(by);
        return decision;
      });
      await job('grant', orderId);
      expect(await row(id)).toMatchObject({ verified: false, verified_order_id: null, customer_account_id: null });
    });

    it('a re-check that stores an order while the erasure waits: the erasure clears it', async () => {
      const by = await author();
      const productId = randomUUID();
      const id = await review(by, productId, unverified());
      let erasure: Promise<number> | undefined;
      // The re-check's transaction, held open with its locks taken.
      await h.em().fork().transactional(async (tx) => {
        const run = (sql: string, params: unknown[]) => tx.getConnection().execute(sql, params, 'all', tx.getTransactionContext());
        await run('select pg_advisory_xact_lock(hashtext(?))', [`product_reviews:author:${by.customerAccountId}`]);
        await run('select 1 from "product_reviews" where "id" = ? for update', [id]);
        erasure = erase(by);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await run(`update "product_reviews" set "verified" = true, "verification_basis" = 'order', "verified_order_id" = ? where "id" = ?`, [randomUUID(), id]);
      });
      await erasure;
      expect(await row(id)).toMatchObject({ verified_order_id: null, customer_account_id: null, organization_id: null });
    });

    it('re-checks, erasures and a merge’s writes at once never deadlock and leave no order behind', async () => {
      const authors = await Promise.all(Array.from({ length: 4 }, () => author()));
      const products = [randomUUID(), randomUUID(), randomUUID()];
      const ids: string[] = [];
      const placed: string[] = [];
      for (const by of authors) {
        for (const productId of products) {
          placed.push(await purchase(by, productId));
          ids.push(await review(by, productId, unverified()));
        }
      }
      await Promise.all([
        ...placed.map((orderId) => job('grant', orderId)),
        ...[...placed].reverse().map((orderId) => job('grant', orderId)),
        ...authors.map((by) => erase(by)),
        withSystemScope('test: the write of an organisation merge', () =>
          readRows(h, `update "product_reviews" set "organization_id" = ? where "organization_id" = ? and "id" = any(?::uuid[])`, [orgB, orgA, `{${ids.join(',')}}`]),
        ),
      ]);
      for (const id of ids) expect(await row(id)).toMatchObject({ verified_order_id: null, customer_account_id: null });
    });
  });

  it('an imported and an anonymised review are left alone', async () => {
    const orderId = await purchase(await author(), randomUUID(), { status: 'cancelled' });
    const imported = await insertReview(h, { productId: randomUUID(), author: null, overrides: { source: 'import', verified: true, verification_basis: 'source' } });
    const anonymised = await insertReview(h, { productId: randomUUID(), author: null, overrides: { verified: true, verification_basis: 'order', verified_checked_at: ago(60) } });
    const before = [await row(imported), await row(anonymised)];
    await job('revoke', orderId);
    await runWithoutTenantContext(() => runProductReviewsMaintenanceJob(deps()));
    expect([await row(imported), await row(anonymised)]).toEqual(before);
  });

  describe('the daily run', () => {
    const recheck = (limit?: number) => withSystemScope('test: the daily re-check', () => service().recheck(new Date(), limit));

    it('catches up on what nobody heard, inside its windows only', async () => {
      const productId = randomUUID();
      const [stale, fresh, paid, old] = await Promise.all([author(), author(), author(), author()]);
      const cancelled = { status: 'cancelled' };
      const staleReview = await review(stale, productId, verifiedBy(await purchase(stale, productId, cancelled), { verified_checked_at: ago(31) }));
      const freshReview = await review(fresh, productId, verifiedBy(await purchase(fresh, productId, cancelled), { verified_checked_at: ago(29) }));
      const paidReview = await review(paid, productId, unverified());
      const paidOrder = await purchase(paid, productId);
      const oldReview = await review(old, productId, unverified({ authored_at: ago(91) }));
      await purchase(old, productId, { placedAt: ago(100) });

      await runWithoutTenantContext(() => runProductReviewsMaintenanceJob(deps()));

      expect((await badge(staleReview))[0]).toBe(false);
      expect((await badge(freshReview))[0]).toBe(true);
      expect(await badge(paidReview)).toEqual([true, paidOrder]);
      expect((await badge(oldReview))[0]).toBe(false);
    });

    it('each pass stops at its bound, longest unchecked first, and the next run goes on', async () => {
      const productId = randomUUID();
      const ids: string[] = [];
      for (const checked of [ago(3), null, ago(2)]) {
        ids.push(await review(await author(), productId, unverified({ verified_checked_at: checked })));
      }
      const checkedSince = async (from: Date) =>
        Promise.all(ids.map(async (id) => new Date((await row(id))['verified_checked_at'] as string) >= from));
      const from = new Date();
      await recheck(2);
      // The never-checked one and the one checked three days ago.
      expect(await checkedSince(from)).toEqual([true, true, false]);
      await recheck(2);
      expect((await checkedSince(from))[2]).toBe(true);
      expect(await Promise.all(ids.map(async (id) => (await row(id))['version']))).toEqual([1, 1, 1]);
    });

    it('with `returns` off it grants nothing, keeps a good badge, drops a cancelled one, and asks again once it is back', async () => {
      const productId = randomUUID();
      const [kept, dropped, waiting] = await Promise.all([author(), author(), author()]);
      const keptReview = await review(kept, productId, verifiedBy(await purchase(kept, productId), { verified_checked_at: ago(31) }));
      const droppedReview = await review(dropped, productId, verifiedBy(await purchase(dropped, productId, { status: 'cancelled' }), { verified_checked_at: ago(31) }));
      const waitingReview = await review(waiting, productId, unverified());
      const paidOrder = await purchase(waiting, productId);
      await withModuleOff('returns', 'deactivated', async () => {
        await recheck();
        await job('grant', paidOrder);
        expect(await row(keptReview)).toMatchObject({ verified: true, verified_returns_checked: false });
        expect((await badge(droppedReview))[0]).toBe(false);
        expect(await badge(waitingReview)).toEqual([false, null]);
      });
      await recheck();
      expect(await row(keptReview)).toMatchObject({ verified: true, verified_returns_checked: true });
      expect(await badge(waitingReview)).toEqual([true, paidOrder]);
    });
  });

  it('while the module is off its subscribers ask for nothing', async () => {
    const by = await author();
    const productId = randomUUID();
    const orderId = await purchase(by, productId, { status: 'cancelled' });
    const id = await review(by, productId, verifiedBy(orderId));
    await withModuleOff('product_reviews', 'deactivated', async () => {
      expect(await announce('order.cancelled.v1', { orderId })).toEqual([]);
      await job('revoke', orderId);
    });
    expect((await badge(id))[0]).toBe(true);
  });
});
