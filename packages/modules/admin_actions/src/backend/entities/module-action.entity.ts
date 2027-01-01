import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { KnownIconName } from '@endora-commerce/contracts';

/**
 * Module Action — feature 020 / data-model.md.
 *
 * One row per `(module_id, action_id)`. Written by the lifecycle install
 * hook from each module's manifest `actions` array; never edited by
 * hand. The `version` column defaults to `nextval(module_actions_version_seq)`
 * so every UPSERT bumps the vector — useful for cache diagnostics.
 *
 * No FK on `module_id` for the same reason as `translation_bundles`
 * (feature 019): modules are filesystem-driven and lifecycle ordering
 * already owns cleanup on hard-uninstall.
 */
@GlobalEntity()
@Entity({ tableName: 'module_actions' })
@Index({
  properties: ['weight', 'labelKey'],
  name: 'idx_module_actions_weight_label_key',
})
export class ModuleAction {
  [OptionalProps]?:
    | 'descriptionKey'
    | 'keywordsKey'
    | 'whenSetting'
    | 'audience'
    | 'requiredPermissions'
    | 'keywords'
    | 'weight'
    | 'version'
    | 'installedAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'string', length: 64 })
  moduleId!: string;

  @PrimaryKey({ type: 'string', length: 64 })
  actionId!: string;

  @Property({ type: 'string', length: 255 })
  labelKey!: string;

  @Property({ type: 'string', length: 255, nullable: true })
  descriptionKey: string | null = null;

  @Property({ type: 'string', length: 64 })
  icon!: KnownIconName;

  @Property({ type: 'string', length: 255 })
  targetRoute!: string;

  /**
   * Issue #3451 — the codes the action is offered to, any one of them; always a
   * list (one code is a one-element list). `null` is the only ungated value: a
   * stored value the palette cannot read as a non-empty list of codes hides the
   * action rather than reading as no gate.
   */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  requiredPermissions: string[] | null = null;

  @Property({ type: 'json', columnType: 'jsonb' })
  keywords: string[] = [];

  /**
   * Issue #560 — the bundle key whose value lists this action's search words
   * in the requested language; `null` for an action that declares none.
   */
  @Property({ type: 'string', length: 255, nullable: true })
  keywordsKey: string | null = null;

  /**
   * `specs/209-quote-led-crm/` T057 — the manifest action's `whenSetting`, `{ code, equals }`;
   * `null` for an unconditioned action. Judged per request against the surface flags.
   */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  whenSetting: { code: string; equals: boolean } | null = null;

  /**
   * Issue #3964 — the manifest action's `audience`: `'all-customers'` for an action offered only
   * to an administrator who sees every customer, `null` for one offered by permission alone. Kept
   * as text, not a database enum, so a value a newer release writes reads as unknown (the action
   * is hidden) rather than failing the read. Judged per request against the reach.
   */
  @Property({ type: 'string', length: 32, nullable: true })
  audience: string | null = null;

  @Property({ type: 'integer' })
  weight: number = 100;

  @Property({
    type: 'bigint',
    columnType: 'bigint',
    defaultRaw: "nextval('module_actions_version_seq')",
  })
  version!: number;

  @Property({ type: 'Date' })
  installedAt: Date = new Date();

  @Property({ type: 'Date', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
