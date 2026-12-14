import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The stored copy of the storefront's key catalogue, one row per translation
 * language — spec 206 WP-7 (`data-model.md`). Pulled from the running
 * storefront and kept for when it is unreachable. Platform-global (Principle
 * XI): instance configuration with no organization axis.
 *
 * Read and written by `storefront-catalogue.ts` in SQL; the class is what the
 * ORM's schema knowledge and the tenant classification check read.
 */
@GlobalEntity()
@Entity({ tableName: 'translation_catalogue_snapshots' })
export class TranslationCatalogueSnapshot {
  /** Only `storefront` today. */
  @PrimaryKey({ type: 'string', length: 16 })
  surface!: string;

  /** A translation language (`en-US` → `en`). */
  @PrimaryKey({ type: 'string', length: 12 })
  language!: string;

  /** Flat `key → text`, plural groups as suffixed keys. */
  @Property({ type: 'json', columnType: 'jsonb' })
  entries!: Record<string, string>;

  /** The storefront's content hash, sent back as `If-None-Match`. */
  @Property({ type: 'string', columnType: 'char(64)', length: 64 })
  hash!: string;

  @Property({ type: 'Date', columnType: 'timestamptz' })
  fetchedAt!: Date;
}
