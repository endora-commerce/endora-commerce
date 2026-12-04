import type { EntityManager } from '@mikro-orm/postgresql';
import { SalesChannel } from '@endora-commerce/platform/kernel';

/**
 * The currency of a quote request's lines (issue #303, architect ruling 7 of
 * 2026-11-07).
 *
 * **Decided once, at create.** The customer's create and the operator's
 * `createOnBehalf` stamp the default currency of the channel the request is
 * raised on, as the request's document currency (`quote_requests.currency`,
 * `specs/199-quote-request-parties/` FR-020). Every later line write — the
 * buyer's draft edit, the operator's `modify`, a resubmit — copies that stored
 * currency, never one derived from the lines or the channel, so one request
 * never mixes currencies, even if the channel's default currency changes in
 * between or the request has no line ({@link assertLineCurrencies}).
 *
 * **`PLN` is the legacy answer, not a default.** It is what every line was
 * stored with before this rule, and it is left only for a request recorded on
 * no channel (`sales_channel_id` is nullable, see the module's *Data model*)
 * or on a channel that no longer exists. Existing rows are not backfilled.
 */
export const LEGACY_LINE_CURRENCY = 'PLN';

/** The default currency of `salesChannelId`; {@link LEGACY_LINE_CURRENCY} for none. */
export async function channelCurrency(
  em: EntityManager,
  salesChannelId: string | null | undefined,
): Promise<string> {
  if (!salesChannelId) return LEGACY_LINE_CURRENCY;
  const channel = await em.findOne(SalesChannel, { id: salesChannelId }, { fields: ['id', 'defaultCurrency'] });
  return channel?.defaultCurrency ?? LEGACY_LINE_CURRENCY;
}

/**
 * The guard of `specs/199-quote-request-parties/` data-model I-1: every line a write stores
 * carries the quote's document currency (`quote_requests.currency`). Every line writer copies
 * that currency, so this must never fire; it throws a plain `Error` (a `500`, logged in full)
 * rather than a refusal, because no caller can cause it — only a defect in a writer can.
 */
export function assertLineCurrencies(
  documentCurrency: string,
  lines: ReadonlyArray<{ lineCurrency: string }>,
): void {
  const stray = lines.find((line) => line.lineCurrency !== documentCurrency);
  if (stray !== undefined) {
    throw new Error(
      `quote_requests: a line in ${stray.lineCurrency} on a quote request in ${documentCurrency} (data-model I-1).`,
    );
  }
}
