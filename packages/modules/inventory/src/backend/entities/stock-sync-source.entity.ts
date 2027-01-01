import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * StockSyncSource — a source system that has completed a full stock synchronisation of a
 * warehouse (issue #3841). One row per `(sourceSystem, warehouseId)`, written by the completion of
 * a run that names its source system, and kept when retention deletes the run itself.
 *
 * It answers one question: is an allocation in this warehouse, of an order this system confirmed,
 * left to the system's next run rather than taken off the stock when the order is sent
 * (`services/stock-run-ownership.ts`)? Global, as the warehouses and the runs are.
 */
@GlobalEntity()
@Entity({ tableName: 'stock_sync_sources' })
export class StockSyncSource {
  @PrimaryKey({ type: 'text' })
  sourceSystem!: string;

  @PrimaryKey({ type: 'uuid' })
  warehouseId!: string;

  @Property({ type: 'datetime' })
  firstCompletedAt!: Date;

  @Property({ type: 'datetime' })
  lastCompletedAt!: Date;
}
