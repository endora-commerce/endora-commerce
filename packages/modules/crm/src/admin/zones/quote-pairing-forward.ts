import type { AdminZoneProps } from '@endora-commerce/contracts';
import { readPairedOpportunityId } from './quote-pairing.js';

/**
 * The `recordTabForward` resolver (RT17): the quote page draws the tabs other modules add to an
 * Opportunity (Tasks, …) for the quote's own Opportunity, and none when it has none.
 */
export default async function quoteOpportunityProps(
  props: AdminZoneProps<'quote_request.detail.tabs'>,
  signal: AbortSignal,
): Promise<AdminZoneProps<'opportunity.detail.tabs'> | null> {
  const opportunityId = await readPairedOpportunityId(props.quoteRequestId, signal);
  return opportunityId === null ? null : { opportunityId };
}
