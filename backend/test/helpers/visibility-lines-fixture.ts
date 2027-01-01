import { randomUUID } from 'node:crypto';
import type { BasePricesForCurrency } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { BackendServerHandle } from './test-server.js';
import { Product, ProductVariant } from './package-entities.js';
import { systemDefaultSalesChannelId } from './sales-channel-fixtures.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from './seed-catalog.js';
import {
  call,
  clearConfiguration,
  clearFlags,
  flagsOf,
  forgetTestRoles,
  roleWith,
  settleFlags,
  type TestRole,
} from '../integration/product_visibility_rules/fixtures.js';

/**
 * Spec 202 Phase 9a-1 — the order and quote line checks (T080, T083, T088): one restricted
 * administrator and a catalogue where a product outside the category is still orderable.
 *
 * The category is "EUR > 0" while orders and quotes are priced in PLN:
 *
 *  - in the category: `101`, `103` (EUR base prices) and the configurable product's red variant;
 *  - outside it: `102` (no EUR price) and the configurable product's blue variant — the parent is
 *    visible through its red variant, so the blue one is refused only when it is named (FR-005).
 *
 * The seeded products and the configurable one are not stock-managed while the file runs, so stock
 * never decides an answer here.
 */
export interface VisibilityLinesFixture {
  readonly channelId: string;
  /** Holds `rfqs:handle`, `orders:read`, `orders:write` and `catalog:read`; mapped to the category. */
  readonly restricted: TestRole;
  readonly categoryName: string;
  readonly cfg: { readonly id: string; readonly red: string; readonly blue: string };
  /** Replace one currency's base prices of a product, as a system worker would. */
  setBase(productId: string, currency: string, prices: BasePricesForCurrency): Promise<void>;
  /** Put back what the fixture changed on the seeded products, and clear the module's rows and roles. */
  teardown(): Promise<void>;
}

export const tier = (amount: string) => [{ minQuantity: 1, maxQuantity: null, amount }];

const SEEDED = [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID] as const;

export async function setupVisibilityLinesFixture(h: BackendServerHandle): Promise<VisibilityLinesFixture> {
  const em = h.em();
  const sql = <T>(query: string, params: unknown[] = []) => em.getConnection().execute<T[]>(query, params);
  const books = () =>
    (h.container as unknown as { resolve<T>(n: string): T }).resolve<{
      handle: {
        priceBookService: {
          setBasePrices(productId: string, write: { byCurrency: Record<string, BasePricesForCurrency> }): Promise<unknown>;
        };
      };
    }>('priceLists').handle.priceBookService;
  const setBase = async (productId: string, currency: string, prices: BasePricesForCurrency) => {
    await withSystemScope('spec 202 9a-1 line fixture: base prices', () => books().setBasePrices(productId, { byCurrency: { [currency]: prices } }));
  };

  const channelId = await systemDefaultSalesChannelId(em);
  await clearConfiguration(h);
  await clearFlags(h);
  const stockManaged = await sql<{ id: string; manage_stock: boolean }>(
    `select "id", "manage_stock" from "products" where "id" = any(?::uuid[])`,
    [`{${SEEDED.join(',')}}`],
  );
  await em.nativeUpdate(Product, { id: { $in: [...SEEDED] } }, { manageStock: false });

  const stamp = randomUUID().slice(0, 8);
  const product = em.create(Product, {
    sku: `VLF-${stamp}`,
    slug: `vlf-${stamp}`,
    type: 'configurable',
    status: 'active',
    name: `Visibility configurable ${stamp}`,
    description: 'Spec 202 9a-1',
    visibility: 'public',
    attributeValues: {},
  });
  await em.persist(product).flush();
  const red = em.create(ProductVariant, { parentProductId: product.id, sku: `VLF-R-${stamp}`, variantAttributeValues: { color: 'red' } });
  const blue = em.create(ProductVariant, { parentProductId: product.id, sku: `VLF-B-${stamp}`, variantAttributeValues: { color: 'blue' } });
  await em.persist([red, blue]).flush();
  await em.nativeUpdate(Product, { id: product.id }, { manageStock: false });
  await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?) on conflict do nothing`, [channelId, product.id]);
  const cfg = { id: product.id, red: red.id, blue: blue.id };

  await setBase(cfg.id, 'PLN', { product: tier('40'), variants: {} });
  await setBase(cfg.id, 'EUR', { product: [], variants: { [cfg.red]: { type: 'fixed', tiers: tier('5') }, [cfg.blue]: null } });
  await setBase(SEED_PRODUCT_101_ID, 'EUR', { product: tier('5'), variants: {} });
  await setBase(SEED_PRODUCT_103_ID, 'EUR', { product: tier('7'), variants: {} });

  const categoryName = `EUR>0 ${stamp}`;
  const category = await call(h, 'POST', '/categories', {
    payload: { name: categoryName, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
  });
  if (category.status >= 300) throw new Error(`visibility lines fixture: category answered ${category.status}: ${JSON.stringify(category.body)}`);
  const restricted = await roleWith(h, ['rfqs:handle', 'orders:read', 'orders:write', 'catalog:read'], 'vlf');
  const mapped = await call(h, 'PUT', `/role-mappings/${restricted.roleId}`, {
    payload: { target: { kind: 'category', categoryId: category.body.data.id } },
  });
  if (mapped.status !== 200) throw new Error(`visibility lines fixture: mapping answered ${mapped.status}: ${JSON.stringify(mapped.body)}`);
  await flagsOf(h).requestRebuild(['EUR', 'PLN']);
  await settleFlags(h);

  return {
    channelId,
    restricted,
    categoryName,
    cfg,
    setBase,
    async teardown() {
      for (const row of stockManaged) await em.nativeUpdate(Product, { id: row.id }, { manageStock: row.manage_stock });
      await setBase(SEED_PRODUCT_101_ID, 'EUR', { product: [], variants: {} });
      await setBase(SEED_PRODUCT_103_ID, 'EUR', { product: [], variants: {} });
      await clearConfiguration(h);
      await clearFlags(h);
      forgetTestRoles();
    },
  };
}
