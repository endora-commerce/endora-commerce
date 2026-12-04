import { checkoutTarget, storefrontOrigins } from './checkout-url';
import { QUOTE_REQUEST_ERRORS } from './quote-request-errors';

/**
 * The quote detail's *Place order* (`convert-to-order`), apart from the page so it can be tested:
 * the page's server action hands it the request and its navigation functions.
 *
 * `specs/199-quote-request-parties/` T049 (FR-024): the reply's `checkoutUrl` goes through
 * {@link checkoutTarget}. A path of this storefront is localised as before; an absolute address is
 * followed only as the rebuilt one, through a plain redirect (never through the localiser, which
 * would treat it as a path); anything else is refused. By then the basket exists, so the refusal
 * says so — and the raw value and the reason are logged on the server, never put in the URL.
 */
export interface ConvertDeps {
  convert: (rfqId: string) => Promise<{ checkoutUrl: unknown }>;
  /** The storefront addresses of the buyer's channels (`sales-channel/access`); `null` when unreadable. */
  storefrontAddresses: () => Promise<readonly (string | null)[] | null>;
  /** This storefront's own public address(es) from configuration. */
  ownAddresses: readonly (string | null | undefined)[];
  allowHttp: boolean;
  /** A path of this storefront, localised. */
  localeRedirect: (path: string) => Promise<never>;
  /** A complete, already validated address. */
  redirect: (url: string) => never;
}

export async function convertQuoteToOrder(rfqId: string, deps: ConvertDeps): Promise<never> {
  let checkoutUrl: unknown;
  try {
    ({ checkoutUrl } = await deps.convert(rfqId));
  } catch (err) {
    // Issue #745 — a code travels, never the API's sentence.
    return await deps.localeRedirect(`/quote-requests/${rfqId}?error=${QUOTE_REQUEST_ERRORS.failureCode(err, 'CONVERT_FAILED')}`);
  }

  // Only an absolute reply needs the allowlist: a relative one never reads it.
  const isRelative = checkoutTarget(checkoutUrl, { allowedOrigins: [], allowHttp: deps.allowHttp });
  if (isRelative.kind === 'relative') return await deps.localeRedirect(isRelative.path);

  let channelAddresses: readonly (string | null)[] | null = null;
  try {
    channelAddresses = await deps.storefrontAddresses();
  } catch (error) {
    console.error('[quote-requests] storefront addresses could not be read for a checkout redirect', { rfqId, error });
  }
  // Fails closed: with no list, no absolute address is followed.
  const allowedOrigins = storefrontOrigins([...(channelAddresses ?? []), ...deps.ownAddresses], deps.allowHttp);
  const target = checkoutTarget(checkoutUrl, { allowedOrigins, allowHttp: deps.allowHttp, quoteRequestId: rfqId });
  if (target.kind === 'absolute') return deps.redirect(target.url);
  if (target.kind === 'relative') return await deps.localeRedirect(target.path);

  console.error('[quote-requests] refused the checkout address of a converted quote', {
    rfqId,
    reason: target.reason,
    checkoutUrl,
    allowedOrigins,
    channelAddressesRead: channelAddresses !== null,
  });
  return await deps.localeRedirect(`/quote-requests/${rfqId}?error=CHECKOUT_ADDRESS_REFUSED`);
}
