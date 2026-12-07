/**
 * The content policies every storefront response carries (`next.config.js`).
 *
 * ## Two headers, and why the full one is report-only
 *
 * A content policy that restricts scripts without `'unsafe-inline'` needs a
 * per-request nonce on every inline script Next writes. A nonce is per
 * request, so every page would render on demand: no static generation, no
 * incremental regeneration, and no HTML a CDN can cache. That gives up what
 * Principle VII keeps for catalogue pages, so this storefront does not do it.
 *
 * What it sends instead:
 *
 *  - `Content-Security-Policy`, **enforced**, holding only directives that need
 *    no nonce: the page is never shown inside another site's frame, a `<base>`
 *    element cannot point relative URLs elsewhere, and no plugin content loads.
 *  - `Content-Security-Policy-Report-Only`, the **full** policy. Browsers do not
 *    apply it; they report what it would have refused, in the developer console
 *    and, once you add a `report-to` or `report-uri` directive, to your endpoint.
 *    Read it before enforcing anything stricter.
 *
 * ## This file is yours
 *
 * Under D-195 a client's storefront is a repository they own, and the third
 * parties a shop loads are the shop's own choice. Add a host your storefront
 * loads — an analytics tag, a CDN, a payment widget, a font service — to the
 * matching list in {@link THIRD_PARTY_SOURCES}. It reaches the report-only
 * policy at the next build.
 *
 * `.mjs` for the same reason `./env.mjs` is: `next.config.js` imports it, and
 * Node loads that file without a TypeScript compiler.
 */

/**
 * Hosts this storefront's own integrations load, per directive. The analytics
 * entries are the Google tag, the Meta pixel and the LinkedIn Insight tag the
 * storefront ships (`components/analytics/`, `lib/analytics/`); the fonts are
 * `app/globals.css`'.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const THIRD_PARTY_SOURCES = {
  'script-src': ['https://www.googletagmanager.com', 'https://connect.facebook.net', 'https://snap.licdn.com'],
  'style-src': ['https://fonts.googleapis.com'],
  'font-src': ['https://fonts.gstatic.com'],
  'connect-src': [
    'https://*.google-analytics.com',
    'https://*.analytics.google.com',
    'https://*.googletagmanager.com',
    'https://www.facebook.com',
    'https://px.ads.linkedin.com',
  ],
};

/** The policy that is enforced: directives that need no per-request nonce. */
export const ENFORCED_CONTENT_POLICY = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'";

/**
 * The origin of an absolute URL, or `null` for anything else.
 *
 * @param {string | undefined} value
 * @returns {string | null}
 */
function originOf(value) {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * The full policy, sent report-only.
 *
 * `apiBaseUrls` are the backend addresses the browser bundle was built
 * against; their origins are where it fetches from and where its files are
 * served. `development` admits `eval`, which Next's development server uses
 * for fast refresh and a production build does not.
 *
 * @param {{ apiBaseUrls: readonly (string | undefined)[], development: boolean }} options
 * @returns {string}
 */
export function reportOnlyContentPolicy({ apiBaseUrls, development }) {
  const api = [...new Set(apiBaseUrls.map(originOf).filter((origin) => origin !== null))];
  const extra = (directive) => THIRD_PARTY_SOURCES[directive] ?? [];
  /** @type {ReadonlyArray<readonly [string, readonly string[]]>} */
  const directives = [
    ['default-src', ["'self'"]],
    // Next writes inline scripts into every page; without a nonce they need 'unsafe-inline'.
    ['script-src', ["'self'", "'unsafe-inline'", ...(development ? ["'unsafe-eval'"] : []), ...extra('script-src')]],
    ['style-src', ["'self'", "'unsafe-inline'", ...extra('style-src')]],
    ['font-src', ["'self'", 'data:', ...extra('font-src')]],
    // Product and page images come from the API, a storage bucket or a CDN.
    ['img-src', ["'self'", 'data:', 'blob:', 'https:', ...api]],
    ['media-src', ["'self'", 'blob:', 'https:', ...api]],
    ['connect-src', ["'self'", ...api, ...extra('connect-src')]],
    // Page-builder blocks embed videos, maps and forms from any HTTPS origin.
    ['frame-src', ["'self'", 'https:']],
    ['worker-src', ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'", ...api]],
    ['frame-ancestors', ["'none'"]],
  ];
  return directives.map(([directive, sources]) => `${directive} ${[...new Set(sources)].join(' ')}`).join('; ');
}
