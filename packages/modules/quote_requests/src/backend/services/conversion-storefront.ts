import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * `specs/194-quote-request-parties/` checkpoint A, decision D1 (FR-024) — the origin a
 * cross-channel conversion's `checkoutUrl` may point at, from the quote channel's own
 * `sales_channels.storefront_url` (no `STOREFRONT_BASE_URL` fallback: that names no channel).
 *
 * The answer reaches the storefront, which redirects the buyer to it, so the backend vouches for
 * it here: an absolute `https:` URL (`http:` only when `allowHttp`, i.e. outside production), no
 * userinfo, and nothing after the host and port but one optional `/` — no path, query or
 * fragment. Anything else, blank included, is `null`: no address, and the conversion is refused.
 */
export function conversionStorefrontOrigin(raw: string | null, options: { allowHttp: boolean }): string | null {
  const value = raw?.trim() ?? '';
  if (value === '') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const schemeAllowed = url.protocol === 'https:' || (options.allowHttp && url.protocol === 'http:');
  if (!schemeAllowed) return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  // `new URL` drops an empty `?` or `#`; the raw text must not carry one either.
  if (/[?#]/.test(value)) return null;
  return url.origin;
}

/**
 * FR-024 — the name the buyer is given for the quote's store, by the refusal below and by the
 * buyer's quote detail (`salesChannelName`): its name in the channel's default language, else its
 * first one. No channel, or no or a blank name, is `null` — the D3 `unnamed` case.
 */
export function quoteChannelName(
  channel: { name: Record<string, string>; defaultLanguage: string } | null | undefined,
): string | null {
  if (!channel) return null;
  const name = channel.name[channel.defaultLanguage] ?? Object.values(channel.name)[0] ?? null;
  return name?.trim() ? name : null;
}

/**
 * Decision D3 — `409 RFQ_CHANNEL_MISMATCH` for a cross-channel conversion with no address to send
 * the buyer to. It names the quote's store; a channel with no readable name answers the token
 * `unnamed`, whose sentence leaves the name out. Both ask the buyer to have the sales
 * representative place the order.
 */
export function channelMismatchError(salesChannelId: string, salesChannelName: string | null): HttpError {
  const name = salesChannelName?.trim() ? salesChannelName : null;
  return new HttpError(
    409,
    ERROR_CODES.RFQ_CHANNEL_MISMATCH,
    'This quote is ordered in the store it was agreed in, and that store has no address to check out at. Ask your sales representative to place the order.',
    name === null ? { code: 'unnamed', salesChannelId, salesChannelName: null } : { salesChannelId, salesChannelName: name },
  );
}
