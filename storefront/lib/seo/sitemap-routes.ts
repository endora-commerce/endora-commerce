/**
 * What this storefront advertises in its sitemap (`specs/098-storefront-ssr-seo-a11y-suite/`,
 * FR-011; `specs/217-sitemap-index/`).
 *
 * Since feature 217 the backend renders every sitemap file. The storefront serves `/sitemap.xml`
 * as an index (`app/sitemap.xml/route.ts`) and contributes only the list of its own fixed pages,
 * which the backend filters and renders as `sitemap-pages.xml` (`app/seo-sitemaps/[file]/route.ts`
 * sends {@link SITEMAP_STATIC_ROUTES} as its `path`s).
 *
 * ## It is also the check's independent second author, and that is deliberate
 *
 * `check:storefront-indexability` derives the indexable route set from the route files' own
 * declarations and reconciles it against the two arrays below. An indexable route these arrays
 * do not advertise is a finding; an entry here matching no route file is a finding. Deriving the
 * population from the route files and then checking the route files against it would be one
 * author twice.
 *
 * The two arrays are therefore written **by hand**, as a statement about what the shop
 * advertises, and must not be computed from the route tree — the moment they are, the
 * reconciliation becomes a mirror.
 *
 * ## Static and dynamic
 *
 * `SITEMAP_STATIC_ROUTES` are the URLs of `sitemap-pages.xml`. `SITEMAP_DYNAMIC_ROUTES` names the
 * **route patterns** whose URLs the backend lists from its sources. The *URLs* of the dynamic half
 * are data — a product key is a row, not a route — and are outside the reconciliation; the
 * *patterns* are not, because several indexable route types have no static URL at all.
 *
 * `/search` is in neither: search pages are never listed (owner ruling OQ-13), and the search page
 * declares itself `noindex`. The blog index is not a static URL either: the backend lists it under
 * the channel's blog prefix, so it is covered by `/blog/[[...slug]]`.
 */
export const SITEMAP_STATIC_ROUTES: readonly string[] = [
  '/',
  '/catalog',
  '/kontakt',
];

/**
 * Route patterns whose URLs the backend's sitemap files list. Spelled as the route pattern the
 * file tree produces, so the reconciliation compares like with like.
 */
export const SITEMAP_DYNAMIC_ROUTES: readonly string[] = [
  '/p/[slug]',
  '/c/[slug]',
  '/c/[slug]/[landing]',
  '/[...slug]',
  '/blog/[[...slug]]',
];
