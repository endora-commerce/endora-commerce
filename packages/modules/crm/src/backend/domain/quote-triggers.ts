import type { BUILT_IN_QUOTE_TRIGGERS } from '@endora-commerce/contracts';

/** One of the triggers CRM derives itself (contracts/events-and-ports.md §8), `BUILT_IN_QUOTE_TRIGGERS`. */
export type BuiltInQuoteTrigger = (typeof BUILT_IN_QUOTE_TRIGGERS)[number];

/**
 * Which quote triggers a quote event fires (`specs/209-quote-led-crm/` research R-06, R-07) —
 * pure. The table:
 *
 * | trigger           | fires on                                                                 |
 * |-------------------|--------------------------------------------------------------------------|
 * | `shared`          | `rfq.shared.v1`; or the first `rfq.modified.v1` / `rfq.approved.v1` of a  |
 * |                   | quote that started shared (a customer request, a resubmit, a clone)       |
 * | `accepted`        | `rfq.approved.v1` (customer accept and operator approve are one trigger)  |
 * | `converted`       | an order placed from the quote joins its Opportunity (CRM's own branch)   |
 * | `rejected`        | `rfq.canceled.v1`, cancelled by the customer                              |
 * | `canceled`        | `rfq.canceled.v1`, cancelled by an operator, the quote with the customer  |
 * | `draft_discarded` | `rfq.canceled.v1`, cancelled by an operator, never shared                 |
 * | `expired`         | `rfq.expired.v1`                                                          |
 * | `superseded`      | `rfq.superseded.v1`: the share of a quote derived from it closed it       |
 * |                   | (`specs/219-quote-base-document/` research R-09)                          |
 *
 * `shared` fires once: the caller claims `shared_trigger_at` in the transition's Command. An
 * operator draft's edits never fire it — its `shared` comes only from `rfq.shared.v1`.
 */
export type QuoteEventKind = 'shared' | 'modified' | 'approved' | 'canceled' | 'expired' | 'converted' | 'superseded';

/** What the derivation reads of the quote, from its record — never from an event payload. */
export interface TriggerQuoteFacts {
  readonly sharedWithCustomer: boolean;
  /** When an operator shared it; `null` for a quote that started shared, or a draft. */
  readonly sharedAt: Date | string | null;
  readonly canceledBy: 'customer' | 'admin' | null;
  /** The quote's cancellation text, typed by whoever cancelled it. */
  readonly cancellationReason: string | null;
}

export interface TriggerPairFacts {
  /** Set once `shared` has fired for the pair. */
  readonly sharedTriggerAt: Date | string | null;
}

/** A quote that was with its customer from the start: a customer request, a resubmit, a clone. */
export function startedShared(quote: Pick<TriggerQuoteFacts, 'sharedWithCustomer' | 'sharedAt'>): boolean {
  return quote.sharedWithCustomer && quote.sharedAt === null;
}

/** The triggers of one event, in the order they apply. */
export function triggersOf(event: QuoteEventKind, quote: TriggerQuoteFacts, pair: TriggerPairFacts): BuiltInQuoteTrigger[] {
  const firstResponse = startedShared(quote) && pair.sharedTriggerAt === null;
  switch (event) {
    case 'shared':
      return pair.sharedTriggerAt === null ? ['shared'] : [];
    case 'modified':
      return firstResponse ? ['shared'] : [];
    case 'approved':
      // An operator approving an unanswered customer request is its first response too.
      return firstResponse ? ['shared', 'accepted'] : ['accepted'];
    case 'canceled':
      return [canceledTrigger(quote)];
    case 'expired':
      return ['expired'];
    case 'converted':
      return ['converted'];
    case 'superseded':
      return ['superseded'];
  }
}

/** H-8 (AQ-2 = A): an unanswered customer request an operator cancels is `canceled`. */
function canceledTrigger(quote: TriggerQuoteFacts): BuiltInQuoteTrigger {
  if (quote.canceledBy === 'customer') return 'rejected';
  return quote.sharedWithCustomer ? 'canceled' : 'draft_discarded';
}

/**
 * The trigger a quote's **record** owes, for the sweep's catch-up (research R-07): its status
 * and facts read now. Several may be owed (a shared quote that was then accepted). A first
 * response is seen as `payerFixedAt` set on a quote that started shared.
 *
 * `specs/219-quote-base-document/` (research R-09) — a *Superseded* quote owes `shared` when it was
 * shared or answered, `accepted` when it had been accepted (`approvedAt`), then `superseded`: an
 * accepted quote lands in its accepted stage first and stays there, since that stage closes the
 * Opportunity.
 */
export function triggersOwedBy(
  quote: TriggerQuoteFacts & {
    readonly status: string;
    readonly payerFixedAt: Date | string | null;
    /** Read for a *Superseded* quote only. */
    readonly approvedAt?: Date | string | null;
  },
): BuiltInQuoteTrigger[] {
  const owed: BuiltInQuoteTrigger[] = [];
  const responded = quote.sharedAt !== null || (startedShared(quote) && quote.payerFixedAt !== null);
  if (responded) owed.push('shared');
  switch (quote.status) {
    case 'Approved':
      owed.push('accepted');
      break;
    case 'Completed':
      owed.push('converted');
      break;
    case 'Canceled':
      owed.push(canceledTrigger(quote));
      break;
    case 'Expired':
      owed.push('expired');
      break;
    case 'Superseded':
      if ((quote.approvedAt ?? null) !== null) owed.push('accepted');
      owed.push('superseded');
      break;
    default:
      break;
  }
  return owed;
}

/** What a trigger's move says about its reason (SEC-1 = A, FR-044). */
export type TriggerReasonKind = 'customer_rejection' | 'operator_cancellation' | 'trigger';

export interface TriggerReason {
  /** Stored on the history row: the quote's text when there is one, else the trigger's sentence. */
  readonly stored: string | null;
  /**
   * `stored` is the trigger's own sentence, not text somebody wrote: the history then words it
   * in its reader's language (`quoteLed.trigger.<code>.reason`), keeping `stored` as the fallback.
   */
  readonly storedSentence: boolean;
  /** What the v1 and v2 events may carry: never the customer's own words. */
  readonly published: string | null;
  readonly kind: TriggerReasonKind;
}

/**
 * The reason of a trigger move (FR-044): the quote's cancellation text when non-empty, else the
 * trigger's sentence (`sentence`, resolved by the caller in the platform default language). The
 * customer's rejection text stays in CRM: no event carries it (SEC-1 = A). A cancellation whose
 * canceller is unknown (`canceledBy` null) is read as customer-caused: only an operator's own
 * cancellation text is ever published.
 */
export function triggerReason(trigger: string, quote: TriggerQuoteFacts, sentence: string | null): TriggerReason {
  const typed = quote.cancellationReason?.trim() ? quote.cancellationReason.trim() : null;
  const cancellation = trigger === 'canceled' || trigger === 'draft_discarded';
  if (trigger === 'rejected' || (cancellation && quote.canceledBy !== 'admin')) {
    return {
      stored: typed ?? sentence,
      storedSentence: typed === null && sentence !== null,
      published: null,
      kind: 'customer_rejection',
    };
  }
  if (cancellation && typed !== null) {
    return { stored: typed, storedSentence: false, published: typed, kind: 'operator_cancellation' };
  }
  return { stored: sentence, storedSentence: sentence !== null, published: sentence, kind: 'trigger' };
}
