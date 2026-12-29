import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * A line of a placed order.
 *
 * Classified `@TransitivelyScoped('Order', 'orderId')` (issue #2537): a line
 * has no tenant column and belongs to exactly one `@OrgScoped` order. The
 * classification attaches no query filter, so every request-driven read loads
 * the order through its scoped read first (`OrderService.getById` for a buyer,
 * the tenant-filtered `Order` load of the admin routes, `findById` for a port
 * caller) and reads lines by that order's id only. The one read that does not is
 * `catalog`'s product-deletion guard, which counts lines naming a product
 * across every tenant by design: a product is global, and the guard answers
 * only whether any line names it.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'order_items' })
@Index({ name: 'order_items_product_id_order_id_index', properties: ['productId', 'orderId'] })
export class OrderItem {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'variantId'
    | 'variantSnapshot'
    | 'packagingUnitSnapshot'
    | 'productNames'
    | 'returnableAtPurchase'
    | 'groupId'
    | 'position'
    | 'priceSource'
    | 'discountAmount'
    | 'discountNet';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  @Property({ type: 'uuid' })
  productId!: string;

  @Property({ type: 'json' })
  productSnapshot!: {
    sku: string;
    name: string;
    primaryAssetUrl: string | null;
  };

  /**
   * Issue #2556 — the product's name in every language of the order's channel, by language tag, as
   * it stood at placement; written once. The name a buyer of that language saw, so a language with
   * no translation holds the name shown in its place. Without the packaging unit's name that
   * `productSnapshot.name` carries. `null` on a line placed before the column existed.
   */
  @Property({ type: 'json', nullable: true })
  productNames?: Record<string, string> | null;

  @Property({ type: 'uuid', nullable: true })
  variantId?: string | null;

  /**
   * Issue #3558 — the variant's own SKU and its label as they stood at placement, written once:
   * `label` in the language the order was placed in, `labels` in every language of its channel, by
   * language tag. `productSnapshot.sku` stays the product's. `null` on a line without a variant,
   * and on a line placed before the two were recorded.
   */
  @Property({ type: 'json', nullable: true })
  variantSnapshot?: { sku: string; label: string; labels?: Record<string, string> } | null;

  /**
   * Feature 043 — set when the line was ordered as a packaging unit. The unit
   * name is also appended to `productSnapshot.name`, so all order-derived
   * documents (detail, invoice, CSV, email) show the suffix automatically.
   */
  @Property({ type: 'json', nullable: true })
  packagingUnitSnapshot?: {
    name: string;
    /** Issue #2556 — its name in every language of the channel; absent on older lines. */
    names?: Record<string, string>;
    baseQuantity: number;
  } | null;

  /**
   * Feature 155 (FR-016a) — whether the product was returnable when the line
   * was placed, written once at placement and never updated. `null` only on
   * lines placed before the column existed, which `returns` treats as
   * returnable (FR-017).
   */
  @Property({ type: 'boolean', nullable: true })
  returnableAtPurchase?: boolean | null;

  @Property({ type: 'integer' })
  quantity!: number;

  /**
   * The net unit price, copied from the cart line at four places, unrounded
   * (owner ruling of 2026-10-25); the line's net is `unitPrice × quantity`
   * rounded to two, once.
   */
  @Property({ type: 'decimal', precision: 14, scale: 4 })
  unitPrice!: string;

  /**
   * Feature 160 (D-287 P1, FR-030) — the price source of the cart line this
   * line was placed from, copied at placement. `null` on a line placed before
   * the feature.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  priceSource?: 'agreed' | 'base' | 'catalogue' | 'buyer' | 'sale' | null = null;

  @Property({ type: 'decimal', precision: 5, scale: 4 })
  taxRate!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  lineTotal!: string;

  /**
   * Issue #926 — what the order's discount took off this line, gross and net,
   * written once at placement: `unitPrice`, `lineTotal` and the line's net are
   * before it, and every document the order produces reads the two. `0` where
   * the line carries none, and on every line of an order placed before the
   * discount carried VAT.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2, default: '0' })
  discountAmount: string = '0';

  @Property({ type: 'decimal', precision: 14, scale: 2, default: '0' })
  discountNet: string = '0';

  /**
   * Feature 159 — the line's group (`order_item_groups`, same order), `null` =
   * ungrouped. Written at placement, never changed (on delete set null).
   */
  @Property({ type: 'uuid', nullable: true })
  groupId?: string | null = null;

  /**
   * Feature 159 — 0-based order within the line's section. Lines placed before
   * the feature read `0`; readers break ties by `(createdAt, id)`.
   */
  @Property({ type: 'integer', default: 0 })
  position: number = 0;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
