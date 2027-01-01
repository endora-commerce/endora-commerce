import type { EntityManager } from '@mikro-orm/postgresql';
import {
  lineCheckScope,
  type MergeParticipant,
  type MergeParticipantPreview,
  type MergePreviewInput,
  type MergeStepInput,
  type MergeViewer,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { makeProductMergeReassignCommand, productMergeCounts } from '../commands/product-merge-reassign.command.js';
import {
  isNarrowed,
  predicateClause,
  requireVisibility,
  SYSTEM_PRODUCT_SCOPE,
  type AdminProductReadScope,
  type CatalogAdminProductVisibility,
} from '../services/admin-product-visibility.js';

/**
 * The `catalog` participant of an Organization merge (`specs/192-organization-merge/`
 * T064, `contracts/merge-participant.md`): in every product audience
 * allow-list — global and per channel — the loser is replaced by the survivor
 * (union), in the `configuration` phase, through `catalog.product.merge_reassign`.
 *
 * After each committed batch it refreshes what it owns (FR-055, R-17): the
 * changed products' storefront pages, and their search documents, which carry
 * the allow-list as a facet. Both refreshes are best-effort and after commit:
 * the batch is the truth, and a refresh that fails is caught up by the next
 * write of that product or a reindex. No event is published (R-13).
 *
 * No permission and no presence check of its own: the runner never calls it
 * while `catalog` is off.
 *
 * Issue #2071 (spec 202) — a preview asked for a viewer counts the products
 * that administrator sees, and says so with `narrowed: true` whenever their
 * scope narrows; without a viewer (the runner's re-count, a port caller) it
 * counts every product. A merge record read by a viewer whose scope narrows
 * names this step without its moved count (`countsNarrowedFor`). The batch is
 * never narrowed: the merge moves every row.
 */
export interface CatalogMergeParticipantDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** The changed products' search documents, re-read; absent or a no-op while `search` is off. */
  readonly reindexProducts?: (productIds: readonly string[]) => Promise<void>;
  /** The changed products' storefront pages. */
  readonly revalidateProducts?: (productIds: readonly string[]) => void;
  readonly warn?: (message: string, error: unknown) => void;
  /** `product_visibility_rules`' admin scope (degrades-without): narrows a viewer's preview. */
  readonly visibility?: CatalogAdminProductVisibility;
}

export const CATALOG_MERGE_PARTICIPATION_KEY = 'organization-audiences';

export class CatalogMergeParticipant implements MergeParticipant<'organization'> {
  readonly host = 'organization' as const;

  constructor(private readonly deps: CatalogMergeParticipantDeps) {}

  async preview(input: MergePreviewInput): Promise<MergeParticipantPreview> {
    const scope = input.viewer === undefined ? SYSTEM_PRODUCT_SCOPE : await this.#scopeOf(input.viewer);
    const narrowing = requireVisibility(this.deps.visibility, scope);
    const em = this.deps.emFactory().fork({ clear: true });
    if (narrowing === null) {
      return { counts: await productMergeCounts(em, input.loserId), conflicts: [], warnings: [], refusals: [] };
    }
    const counts = await productMergeCounts(em, input.loserId, (productId) =>
      predicateClause(narrowing.productPredicate(scope, { productId })),
    );
    return { counts, conflicts: [], warnings: [], refusals: [], narrowed: true };
  }

  async countsNarrowedFor(viewer: MergeViewer): Promise<boolean> {
    return isNarrowed(await this.#scopeOf(viewer));
  }

  async applyBatch(input: MergeStepInput): Promise<{ moved: number }> {
    const { moved, productIds } = await this.deps.commandBus.run(makeProductMergeReassignCommand(input));
    if (productIds.length > 0) {
      try {
        this.deps.revalidateProducts?.(productIds);
        await this.deps.reindexProducts?.(productIds);
      } catch (error) {
        // `search` switched off between the probe and the call: say so, do not swallow it.
        rethrowIfModuleDisabled(error);
        this.deps.warn?.('catalog: products not refreshed after an organization merge batch', error);
      }
    }
    return { moved };
  }

  /** The viewer's scope; with no visibility wiring, the system's (nothing to narrow by). */
  #scopeOf(viewer: MergeViewer): Promise<AdminProductReadScope> {
    if (this.deps.visibility === undefined) return Promise.resolve(SYSTEM_PRODUCT_SCOPE);
    return lineCheckScope(this.deps.visibility, { kind: 'admin', adminUserId: viewer.adminUserId });
  }
}
