import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, roundHalfUp } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import { Promotion } from '../entities/promotion.entity.js';
import { PromotionCoupon } from '../entities/promotion-coupon.entity.js';
import type { FinalizeAppliedPromotion, UsageContext } from '../../ports/index.js';

/**
 * Feature 045 (US5) — usage-limit enforcement.
 *
 * `filterExhausted` is the soft, best-effort gate used during cart pricing.
 * `finalize` is the hard, atomic gate run INSIDE the order-placement
 * transaction: counters are bumped with `UPDATE ... WHERE count < limit`, so
 * two carts racing for the final use can never both succeed (SC-005). It also
 * appends the `promotion_usages` rows that feed the statistics aggregates.
 */

/**
 * Both shapes are declared on this module's `./ports` subpath and re-exported
 * here, rather than the other way round: `PromotionUsageFinalizer.finalizeUsage`
 * names them, and a published signature whose argument type is only reachable at
 * a private path is a method a consumer cannot write a variable for. The
 * re-export is type-only, so it erases and this file still emits no binding it
 * does not own.
 */
export type { FinalizeAppliedPromotion, UsageContext } from '../../ports/index.js';

interface CounterGuard {
  scopeType: 'global' | 'organization' | 'customer' | 'coupon' | 'batch';
  scopeKey: string;
  limit: number;
}

function buildGuards(
  p: Promotion,
  coupon: PromotionCoupon | null,
  ctx: Pick<UsageContext, 'organizationId' | 'customerAccountId'>,
): CounterGuard[] {
  const guards: CounterGuard[] = [];
  if (p.usageLimitGlobal != null) {
    // The per-coupon vs shared-batch choice scopes the global pool (FR-028).
    if (coupon && coupon.limitScope === 'per_coupon') {
      guards.push({ scopeType: 'coupon', scopeKey: coupon.id, limit: p.usageLimitGlobal });
    } else if (coupon && coupon.limitScope === 'shared_batch') {
      guards.push({ scopeType: 'batch', scopeKey: coupon.batchId ?? coupon.id, limit: p.usageLimitGlobal });
    } else {
      guards.push({ scopeType: 'global', scopeKey: p.id, limit: p.usageLimitGlobal });
    }
  }
  if (p.usageLimitPerOrganization != null && ctx.organizationId) {
    guards.push({
      scopeType: 'organization',
      scopeKey: `${p.id}:${ctx.organizationId}`,
      limit: p.usageLimitPerOrganization,
    });
  }
  if (p.usageLimitPerCustomer != null && ctx.customerAccountId) {
    guards.push({
      scopeType: 'customer',
      scopeKey: `${p.id}:${ctx.customerAccountId}`,
      limit: p.usageLimitPerCustomer,
    });
  }
  return guards;
}

export class PromotionUsageService {
  constructor(private readonly emFactory: () => EntityManager) {}

  /**
   * The promotions whose total limit is reached, in one query (issue #3990). With an active coupon a
   * promotion applies only through one, and `buildGuards` then counts the limit per coupon or batch.
   */
  async usedUp(): Promise<Set<string>> {
    const rows = (await this.emFactory().execute(
      `select p."id" from "promotions" p
         join "promotion_usage_counters" c on c."scope_type" = 'global' and c."scope_key" = p."id"::text
        where c."count" >= p."usage_limit_global"
          and not exists (
            select 1 from "promotion_coupons" pc where pc."promotion_id" = p."id" and pc."is_active"
          )`,
    )) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Soft check (best-effort) — returns the set of promotion ids whose
   * promotion-level limits are already met for this context, so the resolver
   * can exclude them. The authoritative gate is `finalize`.
   */
  async filterExhausted(
    candidates: Promotion[],
    ctx: { organizationId: string | null; customerAccountId: string | null },
    /** The coupon presented: its own limit scope takes the place of the global one, as `finalize` counts it. */
    coupon: PromotionCoupon | null = null,
  ): Promise<Set<string>> {
    const exhausted = new Set<string>();
    const withLimits = candidates.filter(
      (p) =>
        p.usageLimitGlobal != null ||
        p.usageLimitPerOrganization != null ||
        p.usageLimitPerCustomer != null,
    );
    if (withLimits.length === 0) return exhausted;
    // `em.execute`, not `em.getKnex()`: a knex handle carries no transaction
    // context, and this soft check is the read half of the counter its own
    // `finalize` increments inside the placement transaction (D-94). Read on a
    // pooled connection it cannot see an increment the caller's transaction has
    // already made, so a limit met earlier in the same order would not exclude
    // the promotion here (issue #207).
    const em = this.emFactory();
    for (const p of withLimits) {
      for (const guard of buildGuards(p, coupon?.promotionId === p.id ? coupon : null, ctx)) {
        const rows = (await em.execute(
          `select "count" from "promotion_usage_counters"
            where "scope_type" = ? and "scope_key" = ?`,
          [guard.scopeType, guard.scopeKey],
        )) as Array<{ count: number }>;
        const row = rows[0];
        if (row && row.count >= guard.limit) {
          exhausted.add(p.id);
          break;
        }
      }
    }
    return exhausted;
  }

  /**
   * Hard gate — call INSIDE the order-placement transaction (`em` is the tx
   * EntityManager). Atomically bumps each scope counter; throws 409 if any cap
   * is hit so the surrounding transaction rolls back. Appends usage rows.
   */
  async finalize(
    em: EntityManager,
    input: { orderId: string; currency: string; ctx: UsageContext; applied: FinalizeAppliedPromotion[] },
  ): Promise<void> {
    if (input.applied.length === 0) return;
    /**
     * Every statement below runs on the **caller's** transaction, and since
     * D-94.1 it has to.
     *
     * This used to be `em.getKnex()`, which hands back the raw knex instance —
     * `SqlEntityManager.getKnex()` is `getConnection().getKnex()` and carries
     * no transaction context — so the counter increments and the
     * `promotion_usages` rows were committed the moment they ran, outside the
     * placement transaction that produced them. The method's own doc comment
     * has always said "MUST run inside the order-placement transaction", and
     * only the `throw` honoured it: a cap hit rolled the *order* back and left
     * the counter incremented and a redemption row against an order that never
     * existed. Which is one of the ways the orphans D-94.2 remedy 2 describes
     * came to be, and it stopped being invisible the day
     * `promotion_usages_order_fk` landed — the insert cannot see the
     * uncommitted order and Postgres refuses it.
     *
     * `getConnection().execute(sql, params, method, em.getTransactionContext())`
     * is the house pattern for this (`sales-channels.service.ts`), so the
     * statements are spelled out rather than built with a knex builder that
     * would need binding by hand.
     */
    const conn = em.getConnection();
    const trx = em.getTransactionContext();
    // `specs/192-organization-merge/` FR-047: the counters' scope keys and the
    // usage rows name the buyer's Organization in SQL the flush guard cannot see.
    assertMergeWritable('organization', input.ctx.organizationId ?? null);
    const promoIds = input.applied.map((a) => a.promotionId);
    const promos = await em.find(Promotion, { id: { $in: promoIds } });
    const promoById = new Map(promos.map((p) => [p.id, p]));
    const couponIds = input.applied.map((a) => a.couponId).filter((c): c is string => !!c);
    const coupons = couponIds.length > 0 ? await em.find(PromotionCoupon, { id: { $in: couponIds } }) : [];
    const couponById = new Map(coupons.map((c) => [c.id, c]));

    for (const a of input.applied) {
      const p = promoById.get(a.promotionId);
      if (!p) continue;
      const coupon = a.couponId ? (couponById.get(a.couponId) ?? null) : null;
      for (const g of buildGuards(p, coupon, input.ctx)) {
        await conn.execute(
          `insert into "promotion_usage_counters" ("id", "scope_type", "scope_key", "count")
             values (?, ?, ?, 0)
             on conflict ("scope_type", "scope_key") do nothing`,
          [randomUUID(), g.scopeType, g.scopeKey],
          'run',
          trx,
        );
        // `update … where count < limit` is the race gate (SC-005): two carts
        // going for the last use cannot both affect a row.
        const bumped = await conn.execute<{ affectedRows: number }>(
          `update "promotion_usage_counters"
              set "count" = "count" + 1
            where "scope_type" = ? and "scope_key" = ? and "count" < ?`,
          [g.scopeType, g.scopeKey, g.limit],
          'run',
          trx,
        );
        const affected = bumped.affectedRows;
        if (affected === 0) {
          // A buyer reads this (issue #628): the sentence names the coupon they
          // applied, when there is one, and never the promotion's id. The
          // promotion's name is the operator's, not shown on the storefront.
          // A code kept on the promotion itself is the buyer's coupon as much as a row of its own.
          const couponCode = coupon?.code ?? p.code;
          throw new HttpError(
            409,
            ERROR_CODES.PROMOTION_USAGE_LIMIT_REACHED,
            'A promotion in your cart has reached its usage limit, so the order was not placed.',
            couponCode
              ? { code: 'with_coupon', promotionId: a.promotionId, couponCode }
              : { promotionId: a.promotionId },
          );
        }
      }
      await conn.execute(
        `insert into "promotion_usages"
           ("id", "promotion_id", "coupon_id", "order_id", "customer_account_id",
            "organization_id", "customer_group_id", "sales_channel_id",
            "discount_amount", "currency", "created_at")
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict ("order_id", "promotion_id") do nothing`,
        [
          randomUUID(),
          a.promotionId,
          a.couponId ?? null,
          input.orderId,
          input.ctx.customerAccountId ?? null,
          input.ctx.organizationId ?? null,
          input.ctx.customerGroupId ?? null,
          input.ctx.salesChannelId,
          roundHalfUp(a.amount),
          input.currency,
          new Date(),
        ],
        'run',
        trx,
      );
    }
  }
}
