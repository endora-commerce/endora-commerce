import { randomUUID } from 'node:crypto';
import type { BackendServerHandle } from './test-server.js';
import { Product } from './package-entities.js';
import { createMinimumProduct, createMinimumVariant } from './order-minimum-fixture.js';
import { systemDefaultSalesChannelId } from './sales-channel-fixtures.js';
import { attachRuleBySql, clearWebsiteRules } from '../integration/product_visibility_rules/website-rule-fixtures.js';

/**
 * `specs/202-product-visibility-rules/` Phase 9b (FR-090, FR-091) — products absent from the
 * system-default channel (the stub buyer's, and the channel an operator names for that buyer)
 * **only** because a website rule leaves them out, and products absent for another reason too.
 *
 * Every product starts as a member, priced and not stock-managed, so a quote can be raised and
 * accepted on it and an order placed with it; {@link RuleExcludedFixture.exclude} then attaches a
 * rule no product meets to the channel and removes the product's bridge row by SQL — what the
 * rule's evaluation would do, without running its jobs (the shared test server runs no worker).
 * The other reasons are written straight in the tables, after the fact, as an operator's later
 * change would leave them.
 */
export interface RuleExcludedFixture {
  readonly channelId: string;
  readonly run: string;
  /** A priced, live member of the channel, not stock-managed. */
  product(label: string): Promise<{ id: string; sku: string; slug: string }>;
  /** A configurable product with two variants, otherwise as {@link product}. */
  configurable(label: string): Promise<{ id: string; sku: string; slug: string; variantA: string; variantB: string }>;
  /** The rule governs the channel (once) and the products are no longer its members. */
  exclude(...productIds: string[]): Promise<void>;
  /** Detach every rule: the channel is governed by none (FR-058). */
  detach(): Promise<void>;
  /** Attach the rule again after {@link detach}. */
  reattach(): Promise<void>;
  /** The stored channel status (scope level `channel`) on the channel (owner N1). */
  channelStatus(productId: string, status: 'active' | 'inactive'): Promise<void>;
  /** Inactive in every language of the channel, the channel cell left as it is (H2 A, FR-093). */
  inactiveInEveryLanguage(productId: string): Promise<void>;
  outsideWindow(productId: string): Promise<void>;
  /** Restricted to an organisation that is not the buyer's. */
  otherAudience(productId: string): Promise<void>;
  inactive(productId: string): Promise<void>;
  archive(productId: string): Promise<void>;
  softDelete(productId: string): Promise<void>;
  teardown(): Promise<void>;
}

export async function setupRuleExcludedFixture(h: BackendServerHandle): Promise<RuleExcludedFixture> {
  const em = h.em();
  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) => em.getConnection().execute<T[]>(statement, params);
  const channelId = await systemDefaultSalesChannelId(em);
  const run = randomUUID().slice(0, 8);
  const definition = { match: 'all', conditions: [{ kind: 'attribute_boolean', attributeKey: `pvr9b_never_${run}`, value: true }] };
  let attached = false;
  const attach = async () => {
    await attachRuleBySql(h, [channelId], `Sales-team allowance ${run}`, definition);
    attached = true;
  };
  await clearWebsiteRules(h);

  return {
    channelId,
    run,
    async product(label) {
      const sku = `PVR9B-${label}-${run}`.toUpperCase();
      const created = await createMinimumProduct(em, { sku, nameEn: `${label} ${run}`, namePl: `${label} ${run}`, channelIds: [channelId] });
      await em.nativeUpdate(Product, { id: created.id }, { manageStock: false });
      return { id: created.id, sku, slug: sku.toLowerCase() };
    },
    async configurable(label) {
      const sku = `PVR9B-${label}-${run}`.toUpperCase();
      const created = await createMinimumProduct(em, {
        sku,
        nameEn: `${label} ${run}`,
        namePl: `${label} ${run}`,
        type: 'configurable',
        channelIds: [channelId],
      });
      await em.nativeUpdate(Product, { id: created.id }, { manageStock: false });
      const variantA = await createMinimumVariant(em, created.id, `${sku}-A`);
      const variantB = await createMinimumVariant(em, created.id, `${sku}-B`);
      return { id: created.id, sku, slug: sku.toLowerCase(), variantA, variantB };
    },
    async exclude(...productIds) {
      if (!attached) await attach();
      for (const id of productIds) {
        await sql(`delete from "sales_channel_products" where "sales_channel_id" = ? and "product_id" = ?`, [channelId, id]);
      }
    },
    async detach() {
      await clearWebsiteRules(h);
      attached = false;
    },
    async reattach() {
      if (!attached) await attach();
    },
    async channelStatus(productId, status) {
      await sql(
        `insert into "product_channel_scopes" ("product_id", "sales_channel_id", "status", "created_at", "updated_at")
         values (?, ?, ?, now(), now())
         on conflict ("product_id", "sales_channel_id") do update set "status" = excluded."status"`,
        [productId, channelId, status],
      );
    },
    async inactiveInEveryLanguage(productId) {
      const [channel] = await sql<{ languages: string[] }>(`select "languages" from "sales_channels" where "id" = ?`, [channelId]);
      for (const languageCode of channel!.languages) {
        await sql(
          `insert into "product_channel_language_scopes" ("product_id", "sales_channel_id", "language_code", "status", "created_at", "updated_at")
           values (?, ?, ?, 'inactive', now(), now())
           on conflict ("product_id", "sales_channel_id", "language_code") do update set "status" = 'inactive'`,
          [productId, channelId, languageCode],
        );
      }
    },
    async outsideWindow(productId) {
      await sql(`update "products" set "publish_until" = now() - interval '1 day' where "id" = ?`, [productId]);
    },
    async otherAudience(productId) {
      await sql(`update "products" set "visibility" = 'organization_restricted', "allowed_organization_ids" = ?::jsonb where "id" = ?`, [
        JSON.stringify([randomUUID()]),
        productId,
      ]);
    },
    async inactive(productId) {
      await sql(`update "products" set "status" = 'inactive' where "id" = ?`, [productId]);
    },
    async archive(productId) {
      await sql(`update "products" set "archived_at" = now() where "id" = ?`, [productId]);
    },
    async softDelete(productId) {
      await sql(`update "products" set "deleted_at" = now() where "id" = ?`, [productId]);
    },
    async teardown() {
      await clearWebsiteRules(h);
    },
  };
}
