import { CLOSED_SECTION_QUOTE_REQUEST_STATUSES } from '@endora-commerce/contracts';
import type { RfqSection, RfqStatus } from '../api/rfq';

/** The address of each section of the account quote list (`specs/225-quote-decline-reasons/`, FR-038). */
export const RFQ_SECTION_HREF: Readonly<Record<RfqSection, string>> = {
  current: '/quote-requests',
  closed: '/quote-requests/closed',
};

/** The section that lists a quote of this status, so that a way back leads to the list it is on. */
export function rfqSectionHref(status: RfqStatus): string {
  return RFQ_SECTION_HREF[CLOSED_SECTION_QUOTE_REQUEST_STATUSES.includes(status) ? 'closed' : 'current'];
}
