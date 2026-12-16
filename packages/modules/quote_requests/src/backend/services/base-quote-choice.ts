import { OPEN_QUOTE_REQUEST_STATUSES, type BaseQuoteOnShare, type RfqStatus } from '@endora-commerce/contracts';

/**
 * `specs/213-quote-base-document/` (FR-052, research R-11) — the choice preselected for a quote
 * based on one whose status is `baseStatus`: an open base is closed when the new quote is shared;
 * a closed base offers no choice (`null`). **The one place this is decided**: the derivation draft
 * answers it to the screen, and the create Command stores it when the body names none. There is
 * no setting for it.
 */
export function defaultBaseQuoteOnShare(baseStatus: RfqStatus): BaseQuoteOnShare | null {
  return isOpen(baseStatus) ? 'close' : null;
}

/**
 * What the create stores as `base_quote_on_share` (contracts/admin-api.md §2): the choice sent,
 * else the default, for an open base; `null` for a closed base, whatever was sent.
 */
export function storedBaseQuoteOnShare(baseStatus: RfqStatus, sent: BaseQuoteOnShare | undefined): BaseQuoteOnShare | null {
  if (!isOpen(baseStatus)) return null;
  return sent ?? defaultBaseQuoteOnShare(baseStatus);
}

function isOpen(status: RfqStatus): boolean {
  return (OPEN_QUOTE_REQUEST_STATUSES as readonly string[]).includes(status);
}
