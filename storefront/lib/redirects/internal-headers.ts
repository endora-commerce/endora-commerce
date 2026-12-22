/**
 * The request headers the middleware stamps for URL redirects
 * (`specs/213-url-redirects/contracts/storefront-map.md` §4.2). The middleware removes both from
 * every incoming request before anything else, whatever their value, so a visitor can never set
 * them; only the middleware's own stamp reaches the render.
 */

/** `1` on the request a `gone` decision rewrites to `/gone`; read by `app/gone/page.tsx`. */
export const GONE_REQUEST_HEADER = 'x-endora-gone';

/** `1` when the channel's map says not-found addresses are logged; read by the not-found reporter. */
export const NOT_FOUND_LOG_REQUEST_HEADER = 'x-endora-not-found-log';

/** Remove both from `headers`. */
export function stripRedirectRequestHeaders(headers: Headers): void {
  headers.delete(GONE_REQUEST_HEADER);
  headers.delete(NOT_FOUND_LOG_REQUEST_HEADER);
}
