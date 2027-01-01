import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type {
  CustomFieldAdminAccess,
  CustomFieldAudience,
  CustomFieldInputSurface,
  CustomFieldValueType,
  SupportedEntityType,
} from '@endora-commerce/contracts';

/**
 * CustomFieldDefinition — an operator-defined field for one host entity type
 * (feature 055, FR-001/FR-002).
 *
 * Entity-agnostic by construction (FR-006): it carries a `key`, a per-locale
 * `label` + `labelDefault`, a `valueType`, a `required` flag, ordering, and an
 * opaque `config` JSONB for host-capability opt-in that the generic core stores
 * but never interprets. It deliberately omits the catalog-only capability flags
 * that made the product-attribute registry un-reusable — those stay behind host
 * extension points. Platform-global (`@GlobalEntity`), like the product-attribute
 * registry; the VALUES live on the host row's JSONB column and inherit that
 * host's tenant scope.
 *
 * Unique on `(entity_type, key)` so a key is a clean identifier within an
 * entity type. Options for `select` / `multiselect` live on
 * `custom_field_options` (FK ON DELETE CASCADE).
 */
@GlobalEntity()
@Entity({ tableName: 'custom_field_definitions' })
@Unique({ properties: ['entityType', 'key'] })
export class CustomFieldDefinition {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'required'
    | 'audience'
    | 'sortOrder'
    | 'label'
    | 'config'
    | 'listFilter'
    | 'webAddress'
    | 'carryTo'
    | 'customerInput'
    | 'adminAccess';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 32 })
  @Index()
  entityType!: SupportedEntityType;

  @Property({ type: 'string', length: 64 })
  key!: string;

  /** Per-locale label map (BCP-47-keyed). Empty `{}` is allowed when only `labelDefault` is filled. */
  @Property({ type: 'json' })
  label: Record<string, string> = {};

  /** Fallback label used when the active locale is missing from `label` (US1 scenario 4). */
  @Property({ type: 'string', length: 200 })
  labelDefault!: string;

  @Property({ type: 'string', length: 16 })
  valueType!: CustomFieldValueType;

  @Property({ type: 'boolean' })
  required: boolean = false;

  /**
   * Who the field's stored values are answered to. A new definition is
   * `internal` (administrators only) unless its author says otherwise; the
   * rows that predate the column were migrated to `customer`, which is how
   * their values were already being answered.
   */
  @Property({ type: 'string', length: 16 })
  audience: CustomFieldAudience = 'internal';

  @Property({ type: 'integer' })
  sortOrder: number = 0;

  /** Opaque host-capability flags (FR-006). The core stores but never reads this for meaning. */
  @Property({ type: 'json' })
  config: Record<string, unknown> = {};

  /**
   * Whether the admin list of the entity type offers the field as a filter
   * (`specs/157-custom-fields-list-filters/`). Settable only where the
   * registry entry carries the `listFilter` marker.
   */
  @Property({ type: 'boolean' })
  listFilter: boolean = false;

  /**
   * Whether a value of this text field is a web address, drawn as a link in
   * the admin panel (`specs/223-project-value-and-parties/` FR-044). `true`
   * only with the `text` value type, held by the apply functions; marking or
   * unmarking never touches a stored value.
   */
  @Property({ type: 'boolean' })
  webAddress: boolean = false;

  /**
   * The entity types this definition's values carry to
   * (`specs/162-custom-fields-value-carry/`). Settable only to the registry
   * entry's `carryTargets`, each judged compatible when it is turned on; an
   * entry whose owner module is off is kept, and not served.
   */
  @Property({ type: 'json' })
  carryTo: SupportedEntityType[] = [];

  /**
   * The buyer input surfaces this field's value may be supplied on
   * (`specs/175-buyer-input-custom-fields/`). Only surfaces the registry entry
   * offers; non-empty only with the `customer` audience and never for
   * `page_builder`. Stored deduplicated and sorted.
   */
  @Property({ type: 'json' })
  customerInput: CustomFieldInputSurface[] = [];

  /**
   * How the admin custom-field panel offers the field: `edit`, `read` or
   * `hidden` (feature 175). A panel convenience, not access control — no API
   * endpoint reads it. A `required` field is always `edit`.
   */
  @Property({ type: 'string', length: 16 })
  adminAccess: CustomFieldAdminAccess = 'edit';

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
