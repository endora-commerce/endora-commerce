import { Entity, Index, PrimaryKey } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** Issue #377 — an image of the product's gallery that shows one of its variants. */
@GlobalEntity()
@Entity({ tableName: 'product_variant_gallery_items' })
export class VariantGalleryItem {
  @PrimaryKey({ type: 'uuid' })
  variantId!: string;

  @PrimaryKey({ type: 'uuid' })
  @Index()
  galleryItemId!: string;
}
