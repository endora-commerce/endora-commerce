import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { StockSyncStatus, StockSyncVariantStock } from '@endora-commerce/contracts';
import { randomUUID } from 'crypto';

/**
 * StockSync — one full stock synchronisation an ERP pushes into one warehouse
 * (`specs/219-erp-stock-sync/`): started, filled with numbered batches of
 * staged items (`stock_sync_items`), and completed, which is the only step
 * that changes stock.
 *
 * Global, like the stock levels it sets: a warehouse is no organization's.
 *
 * While `open` the counts are derived from the staged items; when the session
 * ends — completed, superseded or expired — they are written here and the
 * staged items are deleted, so this row is the whole record of what the run
 * did (FR-021, FR-025). At most one `open` session per warehouse, held by a
 * partial unique index (`stock_syncs_one_open_per_warehouse`).
 */
@GlobalEntity()
@Entity({ tableName: 'stock_syncs' })
@Index({ name: 'stock_syncs_warehouse_status_index', properties: ['warehouseId', 'status'] })
export class StockSync {
  [OptionalProps]?:
    | 'id'
    | 'sourceSystem'
    | 'apiKeyId'
    | 'finishedAt'
    | 'completedAt'
    | 'batchCount'
    | 'receivedBatches'
    | 'receivedCount'
    | 'recognisedCount'
    | 'unknownCount'
    | 'changedCount'
    | 'zeroedCount'
    | 'releasedAllocationsCount'
    | 'unknownSkus'
    | 'variantStock';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  warehouseId!: string;

  @Property({ type: 'text' })
  status!: StockSyncStatus;

  /** When the ERP read the stock (FR-016). */
  @Property({ type: 'datetime' })
  snapshotAt!: Date;

  /** The system key FR-016 matches order references against; `null` releases nothing (FR-019). */
  @Property({ type: 'text', nullable: true })
  sourceSystem?: string | null = null;

  /** The API key that started it, when one did. */
  @Property({ type: 'uuid', nullable: true })
  apiKeyId?: string | null = null;

  @Property({ type: 'datetime' })
  startedAt!: Date;

  @Property({ type: 'datetime' })
  expiresAt!: Date;

  /** When the session left `open`, whichever way; the retention clock (FR-025). */
  @Property({ type: 'datetime', nullable: true })
  finishedAt?: Date | null = null;

  @Property({ type: 'datetime', nullable: true })
  completedAt?: Date | null = null;

  @Property({ type: 'integer', nullable: true })
  batchCount?: number | null = null;

  /** Written when the session ends; derived from the staged items while it is open. */
  @Property({ type: 'json' })
  receivedBatches: number[] = [];

  @Property({ type: 'integer' })
  receivedCount: number = 0;

  @Property({ type: 'integer' })
  recognisedCount: number = 0;

  @Property({ type: 'integer' })
  unknownCount: number = 0;

  @Property({ type: 'integer' })
  changedCount: number = 0;

  @Property({ type: 'integer' })
  zeroedCount: number = 0;

  @Property({ type: 'integer' })
  releasedAllocationsCount: number = 0;

  /** At most `STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX`, ascending. */
  @Property({ type: 'json' })
  unknownSkus: string[] = [];

  /** What the completion did with products that have variants (issue #3558). */
  @Property({ type: 'json', nullable: true })
  variantStock?: StockSyncVariantStock | null = null;
}
