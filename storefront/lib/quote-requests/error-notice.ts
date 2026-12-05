import { tForLocale } from '../i18n/messages';
import { format } from '../i18n/format';
import { QUOTE_REQUEST_ERRORS } from './quote-request-errors';

/**
 * The sentence `/quote-requests/:id?error=<code>` says, or `null` when there is no error.
 *
 * Only `error` is read from the URL, and only as a code (issue #745, `lib/url-errors.ts`).
 * `specs/199-quote-request-parties/` FR-024: a conversion refused because the quote's store has no
 * online shop names that store, from the buyer's own quote detail (`salesChannelName`, the name
 * `409 RFQ_CHANNEL_MISMATCH` gives), never from the URL. With no name there (no channel, a channel
 * with no name, an older backend) it says the sentence without one; the `unnamed` token keeps its
 * own sentence.
 */
export function quoteRequestErrorText(
  searchParams: Readonly<Record<string, unknown>>,
  rfq: { salesChannelName?: string | null | undefined },
  locale: string,
): string | null {
  const t = tForLocale(locale);
  const code = typeof searchParams['error'] === 'string' ? searchParams['error'] : undefined;
  const key = QUOTE_REQUEST_ERRORS.errorKey(code);
  if (key === null) return null;
  const name = rfq.salesChannelName?.trim();
  if (code === 'RFQ_CHANNEL_MISMATCH' && name) {
    return format(t('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH.named'), { channel: name });
  }
  return t(key);
}
