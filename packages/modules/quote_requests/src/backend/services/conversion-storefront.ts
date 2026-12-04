import { ERROR_CODES, pickLocalized } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * `specs/199-quote-request-parties/` checkpoint A, decision D1 (FR-024) — the origin a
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
 * buyer's quote detail (`salesChannelName`). Channel names are per language (checkpoint B CR-6):
 * the name in `language` — the one the reply and its refusal sentence are answered in,
 * `request.responseLanguage()` — by exact tag or primary language; else in the channel's default
 * language; else its first one. Blank names are skipped. No channel, or no non-blank name, is
 * `null` — the D3 `unnamed` case.
 */
export function quoteChannelName(
  channel: { name: Record<string, string>; defaultLanguage: string } | null | undefined,
  language?: string | null,
): string | null {
  if (!channel) return null;
  const names = Object.fromEntries(Object.entries(channel.name).filter(([, value]) => value.trim() !== ''));
  const name = pickLocalized(names, language && hasLanguage(names, language) ? language : channel.defaultLanguage);
  return name.trim() ? name : null;
}

/** Whether `names` holds `language`, by exact tag or primary language (as `pickLocalized` matches). */
function hasLanguage(names: Readonly<Record<string, string>>, language: string): boolean {
  const primary = language.split('-', 1)[0]!.toLowerCase();
  return Object.keys(names).some((key) => {
    const lowered = key.toLowerCase();
    return key === language || lowered === primary || lowered.startsWith(`${primary}-`);
  });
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
