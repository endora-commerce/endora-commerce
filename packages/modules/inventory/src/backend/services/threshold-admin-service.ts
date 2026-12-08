import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogCategoryCommandPort,
  CatalogCategoryReadPort,
  CatalogProductReadPort,
  VisibilityPredicate,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { InventoryThreshold } from '../entities/inventory-threshold.entity.js';
import { makeLowStockThresholdUpdateCommand } from '../commands/low-stock-threshold-update.command.js';
import { productClause } from './admin-product-visibility.js';

export interface ThresholdTriple {
  high: number | null;
  medium: number | null;
  low: number | null;
}

export type ThresholdTriplePartial = {
  high?: number | null | undefined;
  medium?: number | null | undefined;
  low?: number | null | undefined;
};

export interface ThresholdsView {
  global: ThresholdTriple;
  perCategory: Array<ThresholdTriple & { categoryId: string }>;
  perProduct: Array<ThresholdTriple & { productId: string }>;
}

export interface ThresholdsPatch {
  global?: ThresholdTriplePartial;
  perCategory?: Array<{ categoryId: string } & ThresholdTriplePartial>;
  perProduct?: Array<{ productId: string } & ThresholdTriplePartial>;
}

/**
 * ThresholdAdminService (US5 / FR-017).
 *
 * Reads + writes the inventory display-band thresholds. Storage:
 *   - global → singleton row in `inventory_thresholds` (scopeKind='global')
 *   - perCategory → `categories.inventory_threshold_*` columns
 *   - perProduct → `inventory_thresholds` rows with scopeKind='product'
 *
 * The split exists for read-path performance: category thresholds inline
 * with the category row keep the storefront resolver one query light.
 */
export class ThresholdAdminService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `catalogCategoryReadPort`, owned by `catalog` (feature 075, Phase C). */
    private readonly catalogCategories: CatalogCategoryReadPort,
    /**
     * `catalogCategoryCommandPort`, owned by `catalog` (`specs/186-aggregate-ports/`
     * US8). The per-category half of these thresholds lives in three columns on
     * `catalog`'s `categories` row, so the write — and its audit entry,
     * `category.inventory_thresholds.set` — belongs to `catalog`, and this module
     * hands it the patch.
     */
    private readonly catalogCategoryCommands: CatalogCategoryCommandPort,
    /** `catalogProductReadPort`, owned by `catalog` — the per-product existence check. */
    private readonly catalogProducts: CatalogProductReadPort,
    /**
     * Issue #1973 — the global and per-product half runs as the
     * `low_stock_threshold.update` Command, so the write and its one audit
     * entry commit together (Principle XIII).
     */
    private readonly commandBus: CommandBus,
  ) {}

  /**
   * Spec 202 (FR-083) — `perProduct` lists the products `visible` lets through only (a predicate
   * over `"t"."scope_id"`; `none` for a caller that narrows nothing, `deny` for none at all). The
   * global and per-category thresholds are no product's.
   */
  async read(visible: VisibilityPredicate): Promise<ThresholdsView> {
    const em = this.emFactory();

    const globalRow = await em.findOne(InventoryThreshold, {
      scopeKind: 'global',
      scopeId: null,
    });
    const global: ThresholdTriple = {
      high: globalRow?.thresholdHigh ?? 100,
      medium: globalRow?.thresholdMedium ?? 20,
      low: globalRow?.thresholdLow ?? 1,
    };

    const perCategoryRows = await this.catalogCategories.listWithInventoryThresholds();
    const perCategory = perCategoryRows.map((c) => ({
      categoryId: c.id,
      high: c.inventoryThresholdHigh,
      medium: c.inventoryThresholdMedium,
      low: c.inventoryThresholdLow,
    }));

    const clause = productClause(visible);
    const visibleIds =
      clause === null || clause === false
        ? null
        : new Set(
            (
              await em.execute<Array<{ id: string }>>(
                `select "t"."scope_id" as "id" from "inventory_thresholds" "t" where "t"."scope_kind" = 'product' and ${clause.sql}`,
                [...clause.params],
              )
            ).map((r) => r.id),
          );
    const perProductRows =
      clause === false ? [] : await em.find(InventoryThreshold, { scopeKind: 'product' });
    const perProduct = perProductRows.filter((r) => visibleIds === null || visibleIds.has(r.scopeId!)).map((r) => ({
      productId: r.scopeId!,
      high: r.thresholdHigh ?? null,
      medium: r.thresholdMedium ?? null,
      low: r.thresholdLow ?? null,
    }));

    return { global, perCategory, perProduct };
  }

  /** The answer is {@link read} for the caller's `visible` products. */
  async patch(input: ThresholdsPatch, visible: VisibilityPredicate): Promise<ThresholdsView> {
    // Validate every scope before applying any of it (feature 075, Phase C).
    // The category half is `catalog`'s write now, so it no longer shares this
    // module's flush: an unknown product id used to roll the whole patch back
    // because nothing had been flushed yet, and it still applies nothing —
    // because nothing has been *written* yet.
    if (input.perCategory) {
      for (const c of input.perCategory) {
        const category = await this.catalogCategories.findById(c.categoryId);
        if (!category) {
          throw new HttpError(404, 'NOT_FOUND', `Category ${c.categoryId} not found`);
        }
      }
    }
    if (input.perProduct) {
      for (const p of input.perProduct) {
        const product = await this.catalogProducts.findById(p.productId);
        if (!product) {
          throw new HttpError(404, 'PRODUCT_NOT_FOUND', `Product ${p.productId} not found`);
        }
      }
    }

    // `specs/186-aggregate-ports/` US8 (research R-20.3) — the Command covers
    // this module's own settings only. Each category's thresholds are audited
    // by `catalog`, the columns' owner, as `category.inventory_thresholds.set`,
    // so counting them here too would record one change twice; a patch that
    // touches nothing but categories runs no Command and records no entry.
    if (input.global || input.perProduct) {
      await this.commandBus.run(
        makeLowStockThresholdUpdateCommand({
          ...(input.global ? { global: input.global } : {}),
          ...(input.perProduct ? { perProduct: input.perProduct } : {}),
        }),
      );
    }
    if (input.perCategory) {
      for (const c of input.perCategory) {
        await this.catalogCategoryCommands.setInventoryThresholds(c.categoryId, {
          ...(c.high !== undefined ? { high: c.high } : {}),
          ...(c.medium !== undefined ? { medium: c.medium } : {}),
          ...(c.low !== undefined ? { low: c.low } : {}),
        });
      }
    }
    return this.read(visible);
  }
}
