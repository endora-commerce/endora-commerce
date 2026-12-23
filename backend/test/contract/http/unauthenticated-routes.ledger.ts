/**
 * The routes a caller with no session and no API key gets past the gate of,
 * held by `unauthenticated-routes.test.ts` (`specs/203-request-scope-anonymous/`).
 *
 * Two-way: a reachable route missing here fails that test, and so does an
 * entry here that is no longer reachable. Adding a route that admits such a
 * caller is therefore an edit to this file, which is the point — each one is a
 * route the scope for unauthenticated requests has to account for.
 *
 * "Gets past the gate" is what is measured, not "is served": a route whose
 * guard admits a guest and whose handler then decides it has nothing for one
 * is on the list too, because its handler runs for such a caller, in that
 * caller's tenant context.
 * Sorted, one route per line, `<METHOD> <pattern>`.
 */
export const UNAUTHENTICATED_ROUTES: readonly string[] = [
  'DELETE /api/v1/cart/coupon',
  'DELETE /api/v1/cart/items/:itemId',
  'DELETE /api/v1/comparisons/me',
  'DELETE /api/v1/comparisons/me/products/:productId',
  'DELETE /api/v1/returns/guest/sessions/current',
  'DELETE /api/v1/storefront/pwa/subscriptions',
  'GET /api/v1/_health',
  'GET /api/v1/auth/admin/oauth/:provider/callback',
  'GET /api/v1/auth/admin/oauth/:provider/start',
  'GET /api/v1/auth/admin/oauth/providers',
  'GET /api/v1/auth/customer/oauth/:provider/callback',
  'GET /api/v1/auth/customer/oauth/:provider/start',
  'GET /api/v1/auth/customer/oauth/providers',
  'GET /api/v1/blog/by-channel',
  'GET /api/v1/blog/by-slug',
  'GET /api/v1/blog/posts',
  'GET /api/v1/blog/routing',
  'GET /api/v1/blog/tag-by-code',
  'GET /api/v1/cart',
  'GET /api/v1/cart/upsells',
  'GET /api/v1/catalog/categories',
  'GET /api/v1/catalog/categories/:id/content',
  'GET /api/v1/catalog/categories/resolve/:key',
  'GET /api/v1/catalog/filters',
  'GET /api/v1/catalog/product-count',
  'GET /api/v1/catalog/products',
  'GET /api/v1/catalog/products/:idOrSlug',
  'GET /api/v1/catalog/products/:idOrSlug/links',
  'GET /api/v1/catalog/products/resolve/:key',
  'GET /api/v1/catalog/sitemap.xml',
  'GET /api/v1/cms/blocks/by-code',
  'GET /api/v1/cms/hooks/by-code',
  'GET /api/v1/cms/pages/by-channel',
  'GET /api/v1/cms/pages/by-slug',
  'GET /api/v1/comparisons/me',
  'GET /api/v1/comparisons/me/pdf',
  'GET /api/v1/comparisons/share/:token',
  'GET /api/v1/custom-fields/input-surfaces/:surface',
  'GET /api/v1/delivery-methods',
  'GET /api/v1/dictionary',
  'GET /api/v1/dictionary/by-code',
  'GET /api/v1/i18n/config',
  'GET /api/v1/i18n/storefront-overrides',
  'GET /api/v1/megamenu/by-channel',
  'GET /api/v1/newsletter/click',
  'GET /api/v1/newsletter/confirm',
  'GET /api/v1/newsletter/consents',
  'GET /api/v1/newsletter/open.gif',
  'GET /api/v1/newsletter/status',
  'GET /api/v1/newsletter/unsubscribe',
  'GET /api/v1/organizations/registration-options',
  'GET /api/v1/payment-methods',
  'GET /api/v1/product-reviews/products/:productId',
  'GET /api/v1/product-reviews/summaries',
  'GET /api/v1/public/product-feeds/:token',
  'GET /api/v1/related-payers/invitations/:token',
  'GET /api/v1/returns/guest/availability',
  'GET /api/v1/returns/guest/form-config',
  'GET /api/v1/returns/track',
  'GET /api/v1/returns/track/attachments/:attachmentId/file',
  'GET /api/v1/search/suggest',
  'GET /api/v1/storefront/cms/brand-tokens',
  'GET /api/v1/storefront/filter-landing-pages/categories/:categoryId',
  'GET /api/v1/storefront/filter-landing-pages/resolve',
  'GET /api/v1/storefront/forms/:formId',
  'GET /api/v1/storefront/google-analytics/config',
  'GET /api/v1/storefront/google-tag-manager/config',
  'GET /api/v1/storefront/homepage',
  'GET /api/v1/storefront/inventory/display-mode',
  'GET /api/v1/storefront/inventory/stock/:id',
  'GET /api/v1/storefront/linkedin-ads/config',
  'GET /api/v1/storefront/meta-ads/config',
  'GET /api/v1/storefront/module-presence',
  'GET /api/v1/storefront/pricing/display-mode/:productId',
  'GET /api/v1/storefront/products/:id/resolved-price',
  'GET /api/v1/storefront/pwa/config',
  'GET /api/v1/storefront/pwa/icons/:spec',
  'GET /api/v1/storefront/sales-channel',
  'GET /api/v1/storefront/sales-channel/access',
  'GET /api/v1/storefront/seo/crawler-files',
  'GET /api/v1/storefront/seo/meta/:entityType/:entityId',
  'GET /api/v1/storefront/seo/robots-policy',
  'GET /api/v1/storefront/seo/sitemap',
  'GET /api/v1/storefront/seo/sitemap/files/:name',
  'GET /api/v1/storefront/seo/sitemap/pages',
  'GET /api/v1/storefront/settings/customer-registration',
  'GET /api/v1/storefront/settings/product-card-buttons',
  'GET /api/v1/storefront/settings/quote-requests',
  'GET /api/v1/storefront/shop-info',
  'GET /api/v1/storefront/speculation-rules',
  // The request channel's public redirect map (`specs/213-url-redirects/contracts/storefront-map.md`
  // §1): the storefront middleware reads it before any session exists. It holds only rules whose
  // outcome an anonymous visitor may see; a channel closed to anonymous visitors answers the empty
  // map. Read-only, from the compiled copy.
  'GET /api/v1/storefront/url-redirects/map',
  'GET /assets/file/:assetId',
  'GET /assets/file/*',
  'PATCH /api/v1/cart/items/:itemId',
  'PATCH /api/v1/comparisons/me',
  'POST /api/v1/analytics/events',
  'POST /api/v1/auth/admin/login',
  'POST /api/v1/auth/admin/logout',
  'POST /api/v1/auth/admin/mfa/setup-ticket/begin',
  'POST /api/v1/auth/admin/mfa/setup-ticket/complete',
  'POST /api/v1/auth/admin/mfa/verify',
  'POST /api/v1/auth/customer/login',
  'POST /api/v1/auth/customer/logout',
  'POST /api/v1/auth/customer/mfa/setup-ticket/begin',
  'POST /api/v1/auth/customer/mfa/setup-ticket/complete',
  'POST /api/v1/auth/customer/mfa/verify',
  'POST /api/v1/auth/customer/oauth/exchange',
  'POST /api/v1/auth/email-verification/verify',
  'POST /api/v1/auth/password-reset/confirm',
  'POST /api/v1/auth/password-reset/request',
  'POST /api/v1/cart/coupon',
  'POST /api/v1/cart/items',
  'POST /api/v1/cart/submit-for-approval',
  'POST /api/v1/cart/touch',
  'POST /api/v1/catalog/products/:idOrSlug/bundle-configuration/validate',
  'POST /api/v1/comparisons/me/products',
  'POST /api/v1/customers/register',
  'POST /api/v1/newsletter/subscribe',
  'POST /api/v1/newsletter/unsubscribe',
  'POST /api/v1/organizations/invitations/:token/accept',
  'POST /api/v1/organizations/invitations/accept',
  'POST /api/v1/organizations/register',
  'POST /api/v1/organizations/registry-lookup',
  'POST /api/v1/returns/guest/cases',
  'POST /api/v1/returns/guest/sessions',
  'POST /api/v1/returns/guest/uploads',
  'POST /api/v1/returns/guest/verifications',
  'POST /api/v1/returns/track/attachments',
  'POST /api/v1/returns/track/comments',
  'POST /api/v1/search/record',
  'POST /api/v1/storefront/cms/contact-form',
  'POST /api/v1/storefront/forms/:formId/entries',
  'POST /api/v1/storefront/google-analytics/collect',
  'POST /api/v1/storefront/google-tag-manager/collect',
  'POST /api/v1/storefront/inventory/notify-when-available',
  'POST /api/v1/storefront/pwa/subscriptions',
  // The lazy redirect tier (storefront-map.md §7). Ordinary channel access, so a closed channel
  // refuses this caller before the handler; on an open one the handler answers `none` to a caller
  // with no customer session without reading anything. Behind it: a 4 KB body cap, a per-session
  // and per-forwarded-address rate limit, one answer shape and a response-time floor.
  'POST /api/v1/storefront/url-redirects/resolve',
  // The storefront's redirect hits and not-found paths (storefront-map.md §5), flushed with no
  // session; the channel is the request's, never the body's. Behind it: a per-address rate limit
  // (`URL_REDIRECT_TELEMETRY_RATE_LIMIT`), a body cap (`URL_REDIRECT_TELEMETRY_BODY_LIMIT`), the
  // trusted-peer check that tells the storefront from a direct caller (`telemetryCallerOf`), and
  // per-window quotas that count a direct caller under a hash of its address.
  'POST /api/v1/storefront/url-redirects/telemetry',
];

/**
 * Routes whose answer to such a caller says neither "reached" nor "refused",
 * with that answer. Pinned so a route leaving this state is noticed.
 */
export const UNAUTHENTICATED_ROUTES_INCONCLUSIVE: Readonly<Record<string, string>> = {};
