import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { InventoryThreshold } from '../entities/inventory-threshold.entity.js';

/**
 * `low_stock_threshold.update` (issue #1973, Principle XIII) — this module's
 * own half of a threshold patch: the global display-band row and the
 * per-product rows in `inventory_thresholds`, written and audited as one
 * Command, so the change and its entry commit together and command hooks see
 * the write.
 *
 * Feature 024 — one summary entry per request rather than one per row, so the
 * dashboard isn't flooded (FR-011, SC-010). The entry keeps the shape the
 * hand-written `auditLog.record` it replaces wrote: `objectId` `global`,
 * `stateBefore` null, `stateAfter` `{ global?, perProductCount? }`. The rows
 * are a `@GlobalEntity` setting, so the global triple's values may be recorded
 * (`specs/conventions/audit-state.md` §5).
 *
 * The per-category half is `catalog`'s write and audit
 * (`category.inventory_thresholds.set`) and is not part of this Command.
 */
export type ThresholdTriplePatch = {
  high?: number | null | undefined;
  medium?: number | null | undefined;
  low?: number | null | undefined;
};

export interface LowStockThresholdUpdateInput {
  readonly global?: ThresholdTriplePatch;
  readonly perProduct?: ReadonlyArray<{ productId: string } & ThresholdTriplePatch>;
}

export const LOW_STOCK_THRESHOLD_UPDATE_ACTION = 'low_stock_threshold.update';

export function makeLowStockThresholdUpdateCommand(
  input: LowStockThresholdUpdateInput,
): Command<void> {
  return {
    action: LOW_STOCK_THRESHOLD_UPDATE_ACTION,
    objectType: 'low_stock_threshold',
    objectId: 'global',
    run: async ({ em }) => {
      if (input.global) {
        await applyTriple(em, 'global', null, input.global);
      }
      for (const p of input.perProduct ?? []) {
        await applyTriple(em, 'product', p.productId, p);
      }
      await em.flush();

      const touched: Record<string, unknown> = {};
      if (input.global) touched['global'] = input.global;
      if (input.perProduct) touched['perProductCount'] = input.perProduct.length;
      return { result: undefined, before: null, after: touched };
    },
  };
}

async function applyTriple(
  em: EntityManager,
  scopeKind: 'global' | 'product',
  scopeId: string | null,
  patch: ThresholdTriplePatch,
): Promise<void> {
  let row = await em.findOne(InventoryThreshold, { scopeKind, scopeId });
  if (!row) {
    row = em.create(InventoryThreshold, { scopeKind, scopeId });
    em.persist(row);
  }
  if (patch.high !== undefined) row.thresholdHigh = patch.high;
  if (patch.medium !== undefined) row.thresholdMedium = patch.medium;
  if (patch.low !== undefined) row.thresholdLow = patch.low;
}
