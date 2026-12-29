import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The code a printed QR code of an asset holds (`specs/225-asset-qr-codes/`).
 *
 * At most one per asset, made on request and never changed. The foreign key removes it with the
 * asset when that is purged; a soft-deleted asset keeps its code, so a restored one works again.
 */
@GlobalEntity()
@Entity({ tableName: 'asset_qr_codes' })
export class AssetQrCode {
  @PrimaryKey({ type: 'uuid' })
  assetId!: string;

  @Property({ type: 'string', length: 16 })
  @Unique()
  code!: string;

  @Property({ type: 'datetime' })
  createdAt!: Date;
}
