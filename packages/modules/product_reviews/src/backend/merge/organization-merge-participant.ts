import type { EntityManager } from '@mikro-orm/core';
import type { MergeParticipant, MergeParticipantPreview, MergePreviewInput, MergeStepInput } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeReviewMergeReassignCommand } from '../commands/review-merge-reassign.command.js';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

/**
 * `product_reviews` in an Organization merge (`specs/215-product-reviews/` research R-23): the
 * reviews, the reports and the review requests attributed to the loser are re-pointed to the survivor. The runner calls it
 * inside the merge's own system scope and never while the module is off. No cache of this module is
 * keyed by Organization, so a batch has nothing to refresh.
 */
export interface ReviewMergeParticipantDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
}

export class ReviewOrganizationMergeParticipant implements MergeParticipant<'organization'> {
  readonly host = 'organization' as const;

  constructor(private readonly deps: ReviewMergeParticipantDeps) {}

  async preview(input: MergePreviewInput): Promise<MergeParticipantPreview> {
    const em = this.deps.emFactory().fork({ clear: true });
    const loser = { organizationId: input.loserId };
    return {
      counts: {
        'ProductReview.organizationId': await em.count(ProductReview, loser),
        'ProductReviewReport.organizationId': await em.count(ProductReviewReport, loser),
        'ProductReviewRequest.organizationId': await em.count(ProductReviewRequest, loser),
      },
      conflicts: [],
      warnings: [],
      refusals: [],
    };
  }

  async applyBatch(input: MergeStepInput): Promise<{ moved: number }> {
    const { moved } = await this.deps.commandBus.run(makeReviewMergeReassignCommand(input));
    return { moved };
  }
}
