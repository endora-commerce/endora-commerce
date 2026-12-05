import type { LinkedPayer, RelatedPayerLinkReadPort } from '@endora-commerce/contracts';
import type { RelatedPayerPolicyService } from './related-payer-policy.js';

export interface RelatedPayerLinkReadDeps {
  /** The one place a link's usability is judged — the same as placement's. */
  readonly policy: Pick<RelatedPayerPolicyService, 'usableLinks'>;
  /** `related_payers.enabled` on the channel (FR-002). */
  readonly channelEnabled: (salesChannelId: string) => Promise<boolean>;
  /** The system-default sales channel's id. */
  readonly defaultChannelId: () => Promise<string>;
}

/**
 * `relatedPayerLinkReadPort` (`specs/199-quote-request-parties/` research R-02,
 * contracts/payer-candidates.md §1) — a buyer's payer links usable on a channel at an
 * instant, read for `quote_requests`' payer candidates. No person's permission is asked:
 * an operator-created quote has no acting buyer (hole 1). A quote with no recorded channel
 * is judged on the default channel.
 */
export class RelatedPayerLinkReadService implements RelatedPayerLinkReadPort {
  constructor(private readonly deps: RelatedPayerLinkReadDeps) {}

  async linkedPayers(
    buyerOrganizationId: string,
    opts: { salesChannelId: string | null; at: Date },
  ): Promise<readonly LinkedPayer[]> {
    const salesChannelId = opts.salesChannelId ?? (await this.deps.defaultChannelId());
    if (!(await this.deps.channelEnabled(salesChannelId))) return [];
    return this.deps.policy.usableLinks(buyerOrganizationId, opts.at);
  }
}
