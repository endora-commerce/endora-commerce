/**
 * The top-level path segments this storefront serves itself
 * (`specs/105-cms-root-page-urls/` FR-034;
 * `contracts/cms-page-url.md` §5.3.1).
 *
 * ## Why a storefront publishes this
 *
 * A CMS page is served at the site root, `/{slug}`, so a page slugged `cart`
 * saves, publishes and is **never shown**: a root catch-all is Next's
 * lowest-priority match and `/cart` wins, with nothing configured and nothing
 * built (`research.md` D-9). The `cms` module refuses such a slug at save time,
 * and it refuses it against a **Setting the deployment owns** — because the set
 * is a fact about a *storefront's route table*, a headless backend serves
 * storefronts it did not build, and a list held inside `cms` would be a derived
 * fact about a consumer written into the owner.
 *
 * That leaves the deployment copying its Setting value from somewhere. This
 * array is that somewhere: a published, reconciled source rather than somebody's
 * memory of what the route tree holds.
 *
 * ## It is hand-written, and that is the point
 *
 * `check:storefront-indexability` reconciles it against the route tree in both
 * directions — a segment the tree serves and this array does not name is a
 * finding, and an entry naming no segment is a finding. Computing it from the
 * route tree would make the reconciliation a mirror, which is the same argument
 * `SITEMAP_STATIC_ROUTES` and `SITEMAP_DYNAMIC_ROUTES` are written by hand for.
 *
 * The two directions fail differently, and the asymmetry is why the check lives
 * on this side of the boundary: a segment that has *left* the storefront and is
 * still reserved refuses a slug that is actually free — annoying, one settings
 * edit, fail-**safe**; a segment *added* here and never reserved is the original
 * defect returning, fail-**open**. The instrument sits where segments are added.
 *
 * ## What it covers
 *
 * Every first path segment produced by a `page.tsx` or a `route.ts` under
 * `app/`, excluding dynamic segments — `[...slug]` is the CMS catch-all itself
 * and is what a page slug *is*.
 *
 * `robots.txt` is here because `app/robots.txt/route.ts` serves it, and a
 * directory under `app/` is a segment of the route tree like any other. It was
 * absent while the file came from `app/robots.ts`, a file at the app root.
 * `llms.txt` is here on the same terms, for `app/llms.txt/route.ts`
 * (`specs/144-seo-search-engine-robots/`, FR-028).
 *
 * `sitemap.xml` is here on the same terms since `specs/217-sitemap-index/`, for
 * `app/sitemap.xml/route.ts`, and so is `seo-sitemaps`, the route the sitemap's
 * files are rewritten to. A CMS slug cannot contain a `.` (`cmsSlugRe`), so
 * `robots.txt`, `llms.txt` and `sitemap.xml` are reachable by no slug an operator
 * can save; their entries are this array being complete rather than a refusal
 * anyone will meet.
 */
export const RESERVED_TOP_LEVEL_SEGMENTS: readonly string[] = [
  'account',
  'addresses',
  'api',
  'auth',
  'blog',
  'c',
  'cart',
  'catalog',
  'checkout',
  'compare',
  // Spec 215 — `app/consent/withdraw/`, the pages behind the withdrawal link of an e-mail.
  'consent',
  // Feature 169 — `app/forms/contact/route.ts`, the contact form's handler; feature 170 —
  // `app/forms/submit/route.ts`, the `forms.Form` block's handler.
  'forms',
  // Spec 213 — `app/gone/page.tsx`, the page a URL redirect rule answering 410 renders.
  'gone',
  'invitations',
  'kontakt',
  'llms.txt',
  'login',
  'manifest.webmanifest',
  'newsletter',
  'offline',
  'orders',
  'organization',
  'p',
  'paid-orders',
  'password-reset',
  'payers',
  'preferences',
  'pwa',
  // Spec 225 — `/q/<code>`, what a printed QR code of a file holds.
  'q',
  'quick-order',
  'quote-request',
  'quote-requests',
  'register',
  'register-customer',
  'returns',
  'robots.txt',
  'search',
  'seo-sitemaps',
  'service-unavailable',
  'session-expired',
  'shopping-lists',
  'sitemap.xml',
  'verify',
  // Issue #905 — `app/(account)/withdraw/page.tsx`, the footer's way to withdraw from a contract.
  'withdraw',
];

/**
 * The top-level segments that are **language-neutral** (`specs/167-storefront-locale-path/`
 * `contracts/url-shape.md` §4, OR-8): never prefixed with a language, never redirected
 * for one, and given no language headers by the middleware. Every entry is a reserved
 * segment (a unit test holds it).
 *
 * - `api` — route handlers (cache revalidation and the like), not pages;
 * - `pwa` — the service worker's files;
 * - `offline` — the static offline page, precached at one address;
 * - `service-unavailable` — the outage rewrite target, never linked;
 * - `gone` — the rewrite target of a URL redirect rule answering 410 (spec 213), never linked;
 * - the files served at the root (`robots.txt`, `llms.txt`, `sitemap.xml`, `manifest.webmanifest`);
 * - `seo-sitemaps` — the rewrite target of the sitemap's files (spec 217), never linked;
 * - `q` — a printed QR code of a file (spec 225): one address, whatever the languages of the shop.
 *
 * Route handlers in the page namespace (`/newsletter/subscribe`, `/session-expired`)
 * are deliberately **not** here: they are reached from a page and keep its prefix.
 */
export const LANGUAGE_NEUTRAL_SEGMENTS: readonly string[] = [
  'api',
  'gone',
  'pwa',
  'q',
  'offline',
  'service-unavailable',
  'robots.txt',
  'llms.txt',
  'sitemap.xml',
  'seo-sitemaps',
  'manifest.webmanifest',
];
