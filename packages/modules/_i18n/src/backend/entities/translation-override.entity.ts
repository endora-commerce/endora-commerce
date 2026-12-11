import { randomUUID } from 'node:crypto';
import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** Which catalogue an override belongs to (`data-model.md`). */
export type TranslationOverrideSurface = 'platform' | 'storefront';
/** A plain message (`{ other }`) or a plural group (one form per CLDR category). */
export type TranslationOverrideShape = 'message' | 'plural';
/** Re-derived after every change of what the override inherits (`research.md` § R6). */
export type TranslationOverrideStatus = 'current' | 'base_changed' | 'incompatible' | 'orphaned';

/**
 * An operator's wording of one key in one language — spec 206, `data-model.md`.
 *
 * Platform-global (Principle XI): it is instance configuration with no
 * organization axis, and `salesChannelId` is a reference to a platform-global
 * record, not a tenant. `null` is the instance scope.
 *
 * Every write is a Command (WP-3); `status` is re-derived by
 * `OverrideStatusDeriver` and never written by a client.
 */
@GlobalEntity()
@Entity({ tableName: 'translation_overrides' })
@Unique({
  name: 'translation_overrides_identity_unique',
  properties: ['surface', 'namespace', 'key', 'language', 'salesChannelId'],
})
@Index({
  name: 'idx_translation_overrides_surface_language_channel',
  properties: ['surface', 'language', 'salesChannelId'],
})
export class TranslationOverride {
  [OptionalProps]?:
    | 'id'
    | 'status'
    | 'revision'
    | 'createdAt'
    | 'updatedAt'
    | 'updatedBy'
    | 'salesChannelId'
    | 'baseFormsAtSave';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 16 })
  surface!: TranslationOverrideSurface;

  /** The module id as `translation_bundles` stores it (`_i18n`, never `core`), or `storefront`. */
  @Property({ type: 'string', length: 64 })
  namespace!: string;

  /** The base key; a plural group is stored without its category suffix. */
  @Property({ type: 'string', length: 255 })
  key!: string;

  /** A translation language: a lower-case primary subtag. */
  @Property({ type: 'string', length: 12 })
  language!: string;

  @Property({ type: 'uuid', nullable: true })
  salesChannelId: string | null = null;

  @Property({ type: 'string', length: 8 })
  shape!: TranslationOverrideShape;

  @Property({ type: 'json', columnType: 'jsonb' })
  forms!: Record<string, string>;

  /** sha256 of the inherited text at save time (`baseHashOf`). */
  @Property({ type: 'string', columnType: 'char(64)', length: 64 })
  baseHash!: string;

  /**
   * The inherited text `baseHash` was taken from, `{ other }` for a message
   * (WP-3). Served as the editor's `previousBase` for a `base_changed`
   * override; `null` for a row saved before it was recorded.
   */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  baseFormsAtSave: Record<string, string> | null = null;

  @Property({ type: 'string', length: 16, default: 'current' })
  status: TranslationOverrideStatus = 'current';

  @Property({ type: 'integer', default: 1 })
  revision: number = 1;

  @Property({ type: 'Date' })
  createdAt: Date = new Date();

  @Property({ type: 'Date', onUpdate: () => new Date() })
  updatedAt: Date = new Date();

  @Property({ type: 'uuid', nullable: true })
  updatedBy: string | null = null;
}
