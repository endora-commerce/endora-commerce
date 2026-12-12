import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The override revision — spec 206 WP-3 (`data-model.md`). One row (`id = 1`),
 * bumped inside every override Command's transaction, so it commits with the
 * rows it counts; its value is the override revision in the admin bundle's
 * ETag. Platform-global, like the overrides it counts.
 */
@GlobalEntity()
@Entity({ tableName: 'translation_override_revision' })
export class TranslationOverrideRevision {
  @PrimaryKey({ type: 'smallint' })
  id!: number;

  @Property({ type: 'bigint', default: 0 })
  value!: string;
}
