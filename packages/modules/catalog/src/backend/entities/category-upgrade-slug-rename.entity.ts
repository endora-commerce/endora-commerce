import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { CategoryUpgradeRenameReason } from '@endora-commerce/contracts';
import type { RevertRecord } from '@endora-commerce/platform/commands';

/**
 * CategoryUpgradeSlugRename — feature 214 (`specs/214-category-url-keys/data-model.md` §5a; ruling
 * OQ-1, review B1/S1/S2).
 *
 * One row per slug the feature-214 upgrade migration changed: a duplicate live slug renamed, or a
 * slug outside the key grammar respelled. **Rows are created only by that migration and never
 * deleted**: they are the audit substitute of the migration's write outside the Command Bus
 * (plan.md § *Complexity Tracking*), read back by the admin url-keys read (`upgradeRenames`), the
 * storefront resolve's legacy step (PR-2) and the upgrade note's queries.
 *
 * After the migration only two writers touch a row, each its own columns:
 * - the upgrade announce job (`announcingAt`, `announcedAt`; research R-22);
 * - the `category.former_spelling.disable` Command and its undo (`legacyRedirect`,
 *   `legacyRedirectDisabledAt`, `legacyRedirectRevert`; research R-21 point 3).
 *
 * `categoryId` and `tieCategoryId` have no foreign key: the record outlives a later delete of either
 * category. Platform-global, like `categories`.
 */
@GlobalEntity()
@Entity({ tableName: 'category_upgrade_slug_renames' })
export class CategoryUpgradeSlugRename {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid' })
  categoryId!: string;

  /** The stored slug before the upgrade, exactly as it was (case and all). */
  @Property({ type: 'string', length: 160 })
  oldSlug!: string;

  /** The slug the upgrade gave the category. */
  @Property({ type: 'string', length: 160 })
  newSlug!: string;

  @Property({ type: 'string', length: 24 })
  reason!: CategoryUpgradeRenameReason;

  /** The storefront's order between this category and another holder was undefined (review S1). */
  @Property({ type: 'boolean' })
  tie!: boolean;

  /**
   * The other category of the tie, which the category panel's warning names (coordinator ruling
   * Q1, 2026-12-21; US3 scenario 4); `null` when `tie` is false. No foreign key, as `categoryId`:
   * the record outlives a later delete of that category.
   */
  @Property({ type: 'uuid', nullable: true })
  tieCategoryId: string | null = null;

  /**
   * `oldSlug` is outside the key grammar and the storefront served this category there: the
   * resolve answers it with a 308 to the category's effective address (research R-21, ruling OQ-5).
   */
  @Property({ type: 'boolean' })
  legacyRedirect!: boolean;

  /** When an operator switched the 308 off; the row itself is never deleted. */
  @Property({ type: 'datetime', nullable: true })
  legacyRedirectDisabledAt: Date | null = null;

  /**
   * The disable's revert record, kept until its undo spends it (`specs/conventions/audit-state.md`
   * §4: a reversible Command keeps its pre-state in its own operation row, never in the audit
   * entry). `null` when the row was never disabled, or the disable was undone.
   */
  @Property({ type: 'json', nullable: true })
  legacyRedirectRevert: RevertRecord | null = null;

  /** The migration's `now()`. */
  @Property({ type: 'datetime' })
  renamedAt!: Date;

  /** The announce job's claim on the row, a 10-minute lease (research R-22). */
  @Property({ type: 'datetime', nullable: true })
  announcingAt: Date | null = null;

  /** Set by the announce job after the row's events were emitted (at-least-once). */
  @Property({ type: 'datetime', nullable: true })
  announcedAt: Date | null = null;
}
