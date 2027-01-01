/**
 * Where a sales channel's storefront is, as two pure helpers (`specs/213-url-redirects/` T102a,
 * research R-9).
 *
 * `seo`'s storefront address service and crawler-file preview, and the redirect tester of
 * `url_redirects`, apply one rule: three rungs tried in order — the channel's own
 * `sales_channels.storefront_url` (`setting`), the instance-wide `STOREFRONT_BASE_URL` (`env`),
 * and an address nobody configured (`fallback`) — and only the **origin** of a configured address
 * is ever called, never one carrying credentials.
 *
 * `configuredStorefrontOrigin` combines the two into the origin a channel's pages and its sitemap
 * both name (the storefront's `metadataBase`, `seo`'s sitemap). `configuredStorefrontAddress` is the
 * rule for a **link** to the shop, in an e-mail, a feed or a document: it keeps a path.
 *
 * The file is bundled into the admin and the storefront, so it stays pure (review 17): the caller
 * reads the setting and the environment variable and passes the values in. Nothing here reads a
 * setting, the environment or the network.
 */

/**
 * WHATWG `URL`, which every runtime this file runs in provides (Node, the browser, the edge). The
 * package's program declares neither runtime's globals, so only the part read here is declared;
 * the parse is the runtime's own, which is what keeps `seo`'s answers as they were.
 */
declare const URL: new (input: string) => {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly origin: string;
  readonly pathname: string;
};

/** Which rung an address came from. */
export type StorefrontAddressSource = 'setting' | 'env' | 'fallback';

export interface StorefrontAddress {
  /** As configured, trimmed of surrounding whitespace and otherwise untouched. */
  readonly url: string;
  readonly source: StorefrontAddressSource;
}

/** The last rung when the caller names none: the local development storefront. */
export const LOCAL_DEVELOPMENT_STOREFRONT = 'http://localhost:3000';

/** A configured value: a string with something besides whitespace in it. */
function configured(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The storefront address from the values given: the setting's value, else the environment
 * value, else `fallback` (default {@link LOCAL_DEVELOPMENT_STOREFRONT}), with the rung named.
 */
export function pickStorefrontAddress(input: {
  readonly setting: string | null | undefined;
  readonly env: string | null | undefined;
  readonly fallback?: string;
}): StorefrontAddress {
  const fromSetting = configured(input.setting);
  if (fromSetting !== null) return { url: fromSetting, source: 'setting' };
  const fromEnv = configured(input.env);
  if (fromEnv !== null) return { url: fromEnv, source: 'env' };
  return { url: input.fallback ?? LOCAL_DEVELOPMENT_STOREFRONT, source: 'fallback' };
}

/**
 * The origin of an address — scheme, host and port, without its path, query or fragment — or
 * `null` when it is not an `http(s)` address with a host, or carries a user name or a password.
 */
export function storefrontOriginOf(address: string): string | null {
  let url: InstanceType<typeof URL>;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.hostname === '') return null;
  return url.origin;
}

/**
 * The origin a channel's storefront is configured at: the setting's, else the environment
 * value's, through {@link pickStorefrontAddress} and {@link storefrontOriginOf}. Any path, query or
 * fragment of the configured value is dropped. `null` when neither is configured, never the local
 * development fallback, and `null` when the rung that answered is not a usable origin (credentials,
 * another scheme, not an address): a broken setting is not passed over for the environment value.
 *
 * The one rule for "the origin a channel's pages and sitemap name": `seo`'s sitemap stamps it on
 * every listed address and advertises no sitemap when it is `null`, and `sales_channels` serves it
 * to the storefront as `PublicSalesChannel.storefrontOrigin`, the base of the page's canonical.
 */
export function configuredStorefrontOrigin(input: {
  readonly setting: string | null | undefined;
  readonly env: string | null | undefined;
}): string | null {
  const address = pickStorefrontAddress(input);
  return address.source === 'fallback' ? null : storefrontOriginOf(address.url);
}

/**
 * An address a link can be built on: `http(s)`, without credentials, its path kept and its trailing
 * slash, query and fragment dropped, so a root-relative path can follow it. `null` when it is none.
 */
export function storefrontLinkBaseOf(address: string | null | undefined): string | null {
  const value = configured(address);
  const origin = value === null ? null : storefrontOriginOf(value);
  return origin === null ? null : `${origin}${new URL(value!).pathname}`.replace(/\/+$/, '');
}

/**
 * The address links to a channel's shop start with (issue #3206): the setting's, else the
 * environment value's, each only when {@link storefrontLinkBaseOf} can use it. `null` when neither
 * can be used: there is no shop to link to, and the local development storefront is nobody's.
 *
 * Unlike {@link configuredStorefrontOrigin}, a setting that cannot be used counts as not set. A page
 * without a canonical address is still a page; a password reset without a link is of no use.
 */
export function configuredStorefrontAddress(input: {
  readonly setting: string | null | undefined;
  readonly env: string | null | undefined;
}): string | null {
  return storefrontLinkBaseOf(input.setting) ?? storefrontLinkBaseOf(input.env);
}
