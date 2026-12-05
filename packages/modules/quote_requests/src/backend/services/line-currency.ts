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
 * **A request on no channel, or on one that no longer exists**
 * (`sales_channel_id` is nullable, see the module's *Data model*), takes the
 * system-default channel's currency — the fallback the parties migration
 * (`20261202T082402`) backfills `quote_requests.currency` with, so a create and
 * the backfill can never answer the same request differently (follow-up to
 * #2291). **`PLN` is the legacy answer, not a default**: what every line was
 * stored with before this rule, left only for a platform with no system-default
 * channel either.
 */
export const LEGACY_LINE_CURRENCY = 'PLN';

/**
 * The default currency of `salesChannelId`; else the system-default channel's;
 * else {@link LEGACY_LINE_CURRENCY} — the migration's chain, after the lines it
 * reads first, which a create does not have yet.
 */
export async function channelCurrency(
  em: EntityManager,
  salesChannelId: string | null | undefined,
): Promise<string> {
  if (salesChannelId) {
    const channel = await em.findOne(SalesChannel, { id: salesChannelId }, { fields: ['id', 'defaultCurrency'] });
    if (channel) return channel.defaultCurrency;
  }
  const systemDefault = await em.findOne(SalesChannel, { systemDefault: true }, { fields: ['id', 'defaultCurrency'] });
  return systemDefault?.defaultCurrency ?? LEGACY_LINE_CURRENCY;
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
