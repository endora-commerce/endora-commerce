import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * StockSyncItem — one staged line of an open {@link StockSync}
 * (`specs/219-erp-stock-sync/` FR-003): written by a batch, read by the
 * completion, deleted when the session ends (FR-025).
 *
 * `(sync_id, sku)` is unique, which is what refuses one SKU in two batches
 * (FR-010). `product_id` is the product the SKU resolved to when the batch
 * arrived, `null` for an unknown SKU (FR-012). `quantity` is already clamped
 * at 0 (FR-013).
 *
 * Written and read set-based, in SQL, by `StockSyncService`; the class exists
 * so the table has an owner the platform can classify.
 */
@GlobalEntity()
@Entity({ tableName: 'stock_sync_items' })
@Unique({ name: 'stock_sync_items_sync_sku_unique', properties: ['syncId', 'sku'] })
@Index({ name: 'stock_sync_items_sync_batch_index', properties: ['syncId', 'batchNumber'] })
@Index({ name: 'stock_sync_items_sync_product_index', properties: ['syncId', 'productId'] })
export class StockSyncItem {
  [OptionalProps]?: 'id' | 'productId' | 'variantId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  syncId!: string;

  @Property({ type: 'integer' })
  batchNumber!: number;

  @Property({ type: 'text' })
  sku!: string;

  @Property({ type: 'integer' })
  quantity!: number;

  @Property({ type: 'uuid', nullable: true })
  productId?: string | null = null;

  /** The variant the SKU is of; `null` for a product's own SKU (issue #3558). */
  @Property({ type: 'uuid', nullable: true })
  variantId?: string | null = null;
}
