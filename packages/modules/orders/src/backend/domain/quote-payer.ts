import type { QuotePayerRefusal, QuoteRequestRecord } from '@endora-commerce/contracts';

/**
 * Who pays for an order placed from a quote (issue #3309): the payer the quote
 * names, and nobody else. The quote was agreed with that payer, so the checkout
 * keeps it and placement holds the order to it.
 *
 * `payerOrganizationId: null` is the buyer itself, spelled as an order spells it.
 * `null` altogether is *no rule*: the basket is no quote's order (the source
 * judgement did not accept it), or the quote names no payer — one written before
 * quotes had a payer, or with several payers and none picked. The buyer then
 * chooses as on any order.
 */
export interface QuotePayer {
  readonly payerOrganizationId: string | null;
}

export function quotePayerOf(source: {
  readonly sourceQuoteRequestId: string | null;
  readonly quoteRequest: Pick<QuoteRequestRecord, 'organizationId' | 'payerOrganizationId'> | null;
}): QuotePayer | null {
  const { quoteRequest } = source;
  if (source.sourceQuoteRequestId === null || !quoteRequest?.payerOrganizationId) return null;
  const { organizationId, payerOrganizationId } = quoteRequest;
  return { payerOrganizationId: payerOrganizationId === organizationId ? null : payerOrganizationId };
}

/** Whether the order names the quote's payer; always, where the quote sets no rule. */
export function namesQuotePayer(quotePayer: QuotePayer | null, requested: string | null | undefined): boolean {
  return quotePayer === null || quotePayer.payerOrganizationId === (requested ?? null);
}

/** What a refusal of the payer, by `related_payers` or by the cart's own context, means for the quote. */
const REFUSAL_BY_REASON: Readonly<Record<string, QuotePayerRefusal>> = {
  no_permission: 'not_permitted',
  payer_terms_need_cart: 'choose_in_cart',
  payer_terms_changed: 'choose_in_cart',
  cart_bought_for_payer: 'choose_in_cart',
};

export function quotePayerRefusalFor(reason: unknown): QuotePayerRefusal {
  return (typeof reason === 'string' ? REFUSAL_BY_REASON[reason] : undefined) ?? 'not_usable';
}
