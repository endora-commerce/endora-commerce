import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import type { PromotionService } from '../../../../packages/modules/promotions/src/backend/services/promotion-service.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import { PromotionStatsService } from '../../../../packages/modules/promotions/src/backend/services/promotion-stats-service.js';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { AdminRole, AdminUser, Order, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { makeOrganization } from '../related_payers/fixtures.js';


/**
 * Feature 045 (US7) — statistics reconcile with the finalized usages, overall
 * and per dimension.
 */
/**
 * A bare placed order for a redemption row to reference (D-94.1).
 *
 * `promotion_usages_order_fk` (`on delete restrict`) refuses the fixed literal
 * order ids this file used to finalize against. Kept local rather than added to
 * `seed-commerce.ts`: what these cases need is a row with an id, not the
 * commerce fixture.
 */
async function seedOrderId(em: EntityManager, organizationId: string): Promise<string> {
  const order = em.create(Order, {
    organizationId,
    placedByCustomerAccountId: randomUUID(),
    salesChannelId: randomUUID(),
    status: 'paid',
    paymentStatus: 'paid',
    deliveryAddress: { recipientName: 'S', street: 's', city: 'c', postalCode: '00-000', country: 'PL' },
    billingAddress: { recipientName: 'S', street: 's', city: 'c', postalCode: '00-000', country: 'PL' },
    deliveryMethodId: randomUUID(),
    deliveryMethodSnapshot: { code: 'p', name: 'P', cost: 0 },
    paymentMethodId: randomUUID(),
    paymentMethodSnapshot: { code: 'bt', name: 'BT', kind: 'bank_transfer' },
    subtotal: '10.00',
    taxTotal: '0.00',
    deliveryTotal: '0.00',
    total: '10.00',
    currency: 'PLN',
    placedAt: new Date(),
  });
  await em.persist(order).flush();
  return order.id;
}

describe('promotion statistics', () => {
  let h: BackendServerHandle;
  let svc: PromotionService;
  let stats: PromotionStatsService;

  beforeAll(async () => {
    h = await setupBackendServer();
    svc = promotionServiceFor(h);
    stats = new PromotionStatsService(h.em);
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    await h.em().getConnection().execute('truncate table promotions cascade');
    await h.em().getConnection().execute('truncate table promotion_usages cascade');
    await h.em().getConnection().execute('truncate table promotion_usage_counters cascade');
  });

  const ORG_A = '00000000-0000-4000-8000-0000000000a1';
  const ORG_B = '00000000-0000-4000-8000-0000000000a2';
  const CH = '00000000-0000-4000-8000-0000000000f1';

  it('reconciles totals and an organization breakdown', async () => {
    const p = await svc.create({ name: 's', action: { type: 'free_delivery' }, rule: { kind: 'all' } });
    const fin = (orderId: string, organizationId: string, amount: number) =>
      h.em().transactional((tx) =>
        svc.finalizeUsage(tx, {
          orderId,
          currency: 'PLN',
          ctx: { organizationId, customerAccountId: null, customerGroupId: null, salesChannelId: CH },
          applied: [{ promotionId: p.id, couponId: null, amount }],
        }),
      );
    // Real order rows since D-94.1: `promotion_usages_order_fk` refuses the
    // literal ids this case used to finalize against. `ORG_A` / `ORG_B` stay
    // literals — `promotion_usages.organization_id` is one of the 141 columns
    // D-94.6 classified and left unconstrained.
    await fin(await seedOrderId(h.em(), ORG_A), ORG_A, 10);
    await fin(await seedOrderId(h.em(), ORG_A), ORG_A, 15);
    await fin(await seedOrderId(h.em(), ORG_B), ORG_B, 5);

    const totals = await stats.forPromotion(p.id);
    expect(totals.totalUses).toBe(3);
    expect(totals.totalDiscount).toBeCloseTo(30, 2);

    const byOrg = await stats.forPromotion(p.id, { groupBy: 'organization' });
    const a = byOrg.breakdown.find((b) => b.key === ORG_A);
    const b = byOrg.breakdown.find((b) => b.key === ORG_B);
    expect(a?.uses).toBe(2);
    expect(a?.discount).toBeCloseTo(25, 2);
    expect(b?.uses).toBe(1);
    expect(b?.discount).toBeCloseTo(5, 2);
  });
});

/** The statistics follow the administrator's organizations; the usage limits do not. */
describe('promotion statistics by the reader’s organizations', () => {
  const stamp = randomUUID().slice(0, 8);
  const REP = `stub-promotion-stats-rep-${stamp}`;
  const IDLE_REP = `stub-promotion-stats-idle-${stamp}`;
  const CHANNEL = '00000000-0000-4000-8000-0000000000f1';
  const CUSTOMER_OWN = randomUUID();
  const CUSTOMER_OTHER = randomUUID();
  let h: BackendServerHandle;
  let svc: PromotionService;
  let own = '';
  let other = '';
  let promotionId = '';
  let couponId = '';
  let grantedBefore: string[] | null = null;

  type Stats = { totalUses: number; totalDiscount: number; currency: string | null; breakdown: Array<{ key: string | null; uses: number; discount: number }> };
  const read = async (cookie: string, url: string): Promise<Stats> => {
    const res = await h.app.inject({ method: 'GET', url, cookies: { b2b_session: cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Stats }).data;
  };
  const byKey = (stats: Stats) => Object.fromEntries(stats.breakdown.map((row) => [String(row.key), [row.uses, row.discount]]));
  const redeem = async (id: string, coupon: string | null, organizationId: string | null, customerAccountId: string | null, amount: number) => {
    const orderId = await seedOrderId(h.em(), organizationId ?? own);
    await h.em().transactional((tx) =>
      svc.finalizeUsage(tx, {
        orderId,
        currency: 'PLN',
        ctx: { organizationId, customerAccountId, customerGroupId: null, salesChannelId: CHANNEL },
        applied: [{ promotionId: id, couponId: coupon, amount }],
      }),
    );
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    svc = promotionServiceFor(h);
    own = await makeOrganization(h.em(), `stats own ${stamp}`);
    other = await makeOrganization(h.em(), `stats other ${stamp}`);
    await withSystemScope('promotion statistics test: two representatives', async () => {
      const em = h.orm.em.fork();
      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (role) {
        grantedBefore = [...role.permissions];
        role.permissions = [...new Set([...role.permissions, 'promotions:read'])];
      } else {
        role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['promotions:read'] });
      }
      await em.persist(role).flush();
      for (const [cookie, organizationId] of [[REP, own], [IDLE_REP, other]] as const) {
        const rep = em.create(AdminUser, {
          email: `${cookie}@promotion-stats.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: role.id,
          firstName: 'Stats',
          lastName: 'Rep',
        });
        await em.persist(rep).flush();
        // Each organization has a representative of its own: one with none is open to every representative.
        await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId, adminUserId: rep.id })).flush();
        ADMIN_COOKIES[cookie] = { adminUserId: rep.id };
      }
    });
    promotionId = (await svc.create({ name: `stats ${stamp}`, action: { type: 'free_delivery' }, rule: { kind: 'all' } })).id;
    couponId = randomUUID();
    await h.em().getConnection().execute(
      `insert into "promotion_coupons" ("id", "promotion_id", "code", "limit_scope", "created_at") values (?, ?, ?, 'per_coupon', now())`,
      [couponId, promotionId, `STATS-${stamp}`],
    );
    await redeem(promotionId, couponId, own, CUSTOMER_OWN, 10);
    await redeem(promotionId, couponId, own, CUSTOMER_OWN, 15);
    await redeem(promotionId, couponId, other, CUSTOMER_OTHER, 5);
    await redeem(promotionId, couponId, null, null, 2);
  }, 180_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP];
    delete ADMIN_COOKIES[IDLE_REP];
    if (grantedBefore !== null) {
      const permissions = grantedBefore;
      await withSystemScope('promotion statistics test: put the role back', async () => {
        const em = h.orm.em.fork();
        const role = await em.findOneOrFail(AdminRole, { code: 'sales_representative' });
        role.permissions = permissions;
        await em.flush();
      });
    }
    await teardownBackendServer(h);
  });

  const routes = () => [`/api/v1/admin/promotions/${promotionId}/stats`, `/api/v1/admin/promotions/coupons/${couponId}/stats`];

  it('a representative reads the figures of the organizations they reach, on both routes', async () => {
    for (const url of routes()) {
      const organizations = await read(REP, `${url}?groupBy=organization`);
      expect(organizations).toMatchObject({ totalUses: 2, totalDiscount: 25, currency: 'PLN' });
      expect(byKey(organizations)).toEqual({ [own]: [2, 25] });
      expect(byKey(await read(REP, `${url}?groupBy=customer`))).toEqual({ [CUSTOMER_OWN]: [2, 25] });
      expect(byKey(await read(IDLE_REP, `${url}?groupBy=organization`))).toEqual({ [other]: [1, 5] });
    }
  });

  it('an administrator without that limit reads every redemption, one without an organization included', async () => {
    for (const url of routes()) {
      const all = await read('stub-admin-session', `${url}?groupBy=organization`);
      expect(all).toMatchObject({ totalUses: 4, totalDiscount: 32, currency: 'PLN' });
      expect(byKey(all)).toEqual({ [own]: [2, 25], [other]: [1, 5], null: [1, 2] });
    }
  });

  it('a usage limit still counts the redemptions of every organization', async () => {
    const limited = await svc.create({ name: `limited ${stamp}`, action: { type: 'free_delivery' }, rule: { kind: 'all' }, usageLimitGlobal: 2 });
    await redeem(limited.id, null, own, CUSTOMER_OWN, 1);
    await redeem(limited.id, null, other, CUSTOMER_OTHER, 1);
    await expect(redeem(limited.id, null, own, CUSTOMER_OWN, 1)).rejects.toMatchObject({ code: 'PROMOTION_USAGE_LIMIT_REACHED' });
  });
});
