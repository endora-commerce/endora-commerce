import { PrimaryKeyProp } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** Opened through its QR code, or by its direct link. */
export type AssetAccessKind = 'qr' | 'direct';

/**
 * How many times an asset was opened on a day (`specs/225-asset-qr-codes/` FR-010): a number, and
 * nothing about who opened it. `day` is a day of the reporting time zone at the time of counting.
 * Written by `AssetAccessCounter` alone, and removed with the asset by the foreign key.
 */
@GlobalEntity()
@Entity({ tableName: 'asset_access_days' })
export class AssetAccessDay {
  [PrimaryKeyProp]?: ['assetId', 'day', 'kind'];

  @PrimaryKey({ type: 'uuid' })
  assetId!: string;

  @PrimaryKey({ type: 'date' })
  day!: string;

  @PrimaryKey({ type: 'string', length: 8 })
  kind!: AssetAccessKind;

  @Property({ type: 'bigint' })
  count!: string;
}
