/**
 * `specs/199-quote-request-parties/` T049 (FR-024, contracts/admin-api.md §7; checkpoint A security
 * review) — where the storefront may send a buyer after a quote is converted.
 *
 * The convert reply's `checkoutUrl` is relative when the quote's channel is this request's channel,
 * and absolute — on that channel's own storefront — when it is not. An absolute address is a
 * redirect target the API chose, so it is followed only when every part of it is one this
 * storefront would have built itself: an allowed storefront origin (never taken from the reply),
 * the checkout path, and exactly the two ids, `fromRfq` naming the quote converted. The target is then **rebuilt** from those parts, so
 * nothing else the reply carried survives into the navigation. Anything else is refused and the
 * buyer is told; nothing is followed half-checked.
 *
 * Pure, so every case is a unit test (the storefront harness is SSR-only).
 */

/** Where to go: a path of this storefront (then localised as any path is), or a rebuilt address. */
export type CheckoutTarget =
  | { kind: 'relative'; path: string }
  | { kind: 'absolute'; url: string }
  | { kind: 'refused'; reason: CheckoutRefusal };

export type CheckoutRefusal =
  | 'not_a_string'
  | 'control_characters'
  | 'unparsable'
  | 'scheme'
  | 'userinfo'
  | 'origin'
  | 'path'
  | 'query'
  | 'quote'
  | 'fragment';

/** `/` then anything but a second `/` or a `\` — a path of this site, never `//host` or `/\host`. */
const RELATIVE = /^\/(?![/\\])/;
/** C0 controls, DEL and C1 controls: never part of an address this storefront would build. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** `/checkout`, optionally behind a language prefix (`/pl/checkout`, `/en-GB/checkout`). */
const CHECKOUT_PATH = /^\/[a-z]{2}(-[A-Z]{2})?\/checkout$|^\/checkout$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARAMS = ['cartId', 'fromRfq'] as const;

export interface CheckoutUrlPolicy {
  /** Origins (`scheme://host[:port]`) the buyer may be sent to; empty = no absolute address is followed. */
  allowedOrigins: readonly string[];
  /** `http:` accepted besides `https:` — development only. */
  allowHttp: boolean;
  /** The quote being converted: when given, `fromRfq` must name it (checkpoint B QA nit). */
  quoteRequestId?: string;
}

export function checkoutTarget(raw: unknown, policy: CheckoutUrlPolicy): CheckoutTarget {
  if (typeof raw !== 'string') return { kind: 'refused', reason: 'not_a_string' };
  // Checked on the raw string: `new URL()` silently drops tabs and newlines and folds `\` into `/`.
  if (CONTROL.test(raw)) return { kind: 'refused', reason: 'control_characters' };
  if (RELATIVE.test(raw) && !raw.includes('\\')) return { kind: 'relative', path: raw };

  if (raw.includes('\\')) return { kind: 'refused', reason: 'unparsable' };
  // A trailing `#` leaves `url.hash` empty, so a fragment is refused on the raw string.
  if (raw.includes('#')) return { kind: 'refused', reason: 'fragment' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'refused', reason: 'unparsable' };
  }
  if (!(url.protocol === 'https:' || (policy.allowHttp && url.protocol === 'http:'))) {
    return { kind: 'refused', reason: 'scheme' };
  }
  if (url.username !== '' || url.password !== '') return { kind: 'refused', reason: 'userinfo' };
  if (!policy.allowedOrigins.includes(url.origin)) return { kind: 'refused', reason: 'origin' };
  if (!CHECKOUT_PATH.test(url.pathname)) return { kind: 'refused', reason: 'path' };

  const keys = [...url.searchParams.keys()];
  if (keys.length !== PARAMS.length || !PARAMS.every((key) => url.searchParams.getAll(key).length === 1)) {
    return { kind: 'refused', reason: 'query' };
  }
  const cartId = url.searchParams.get('cartId') ?? '';
  const fromRfq = url.searchParams.get('fromRfq') ?? '';
  if (!UUID.test(cartId) || !UUID.test(fromRfq)) return { kind: 'refused', reason: 'query' };
  if (policy.quoteRequestId !== undefined && fromRfq.toLowerCase() !== policy.quoteRequestId.toLowerCase()) {
    return { kind: 'refused', reason: 'quote' };
  }

  const rebuilt = new URL(url.pathname, url.origin);
  rebuilt.searchParams.set('cartId', cartId);
  rebuilt.searchParams.set('fromRfq', fromRfq);
  return { kind: 'absolute', url: rebuilt.toString() };
}

/**
 * The origins a converted quote may send the buyer to: each storefront address the platform lists
 * for the buyer's channels, and this storefront's own public address. Each is reduced to its
 * origin; one that does not parse, carries userinfo or is not `https:` (outside development) is
 * left out. Nothing here comes from the convert reply.
 */
export function storefrontOrigins(addresses: readonly (string | null | undefined)[], allowHttp: boolean): string[] {
  const origins = new Set<string>();
  for (const address of addresses) {
    if (typeof address !== 'string' || address.trim() === '') continue;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      continue;
    }
    if (url.username !== '' || url.password !== '') continue;
    if (!(url.protocol === 'https:' || (allowHttp && url.protocol === 'http:'))) continue;
    origins.add(url.origin);
  }
  return [...origins];
}
