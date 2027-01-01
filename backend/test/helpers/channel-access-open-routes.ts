/**
 * The routes reachable whatever the sales-channel access rule decides
 * (`specs/154-sales-channel-access/` research R-4, `contracts/channel-access-rule.md`
 * §4; FR-006).
 *
 * A route joins by declaring `config: { salesChannelAccess: 'open' }` in its
 * owning module **and** by an entry here with the reason, so every addition is
 * a reviewed decision. `backend/test/contract/sales_channels/channel-access-open-routes.test.ts`
 * holds the two against the composed server in both directions: a route that
 * answers on a closed channel without an entry fails, and so does an entry for
 * a route that no longer does.
 *
 * Only `/api/v1/*` routes outside `/api/v1/admin/` are in question — the access
 * step skips the admin prefix, and `/api/v1/_health` is not resolved at all.
 * The keys are the route patterns as Fastify registered them.
 */
export interface OpenRouteEntry {
  /** The module (or `platform`) that owns the route and declares the option. */
  readonly owner: string;
  readonly reason: string;
  /**
   * What the route answers an anonymous caller once the channel step has let
   * it through, when that is not 200 — a route open to every channel can still
   * be gated on who asks.
   */
  readonly anonymousStatus?: number;
}

const SIGN_IN = 'Signing in is how a visitor of a store closed to anonymous visitors gets in.';
const ADMIN_SIGN_IN =
  'An operator signs in to the Admin UI anonymously; a closed default channel must not stop it.';
const MFA = 'The second factor and its set-up ticket complete a sign-in before any session exists.';
const OAUTH_START = 'Federated sign-in starts before any session exists.';
const OAUTH_CALLBACK =
  "The identity provider's redirect carries no storefront channel signal and completes a sign-in.";
const OAUTH_EXCHANGE =
  'The storefront redeems a federated sign-in hand-off before any session exists; the hand-off itself names the channel it may be redeemed on.';
const OAUTH_PROVIDERS =
  'The sign-in page lists the federated providers before anybody is signed in.';
const ACCOUNT = 'Account recovery and verification happen before the buyer can sign in.';
const EMAIL_LINK =
  'Opened from an e-mail with no storefront channel signal; the token is the authorisation.';

export const CHANNEL_ACCESS_OPEN_ROUTES: Readonly<Record<string, OpenRouteEntry>> = {
  // auth surfaces — `admin_users`
  'POST /api/v1/auth/admin/login': { owner: 'admin_users', reason: ADMIN_SIGN_IN },
  'POST /api/v1/auth/admin/logout': {
    owner: 'admin_users',
    reason: 'Signing out is always possible.',
  },
  'POST /api/v1/auth/impersonation/exchange': {
    owner: 'admin_users',
    reason:
      'The storefront redeems a support session\'s one-time hand-off before any session exists on its host; the hand-off names the channel it may be redeemed on.',
  },

  // second factor and federated sign-in — `mfa`, both surfaces
  'POST /api/v1/auth/admin/mfa/verify': { owner: 'mfa', reason: MFA },
  'POST /api/v1/auth/admin/mfa/setup-ticket/begin': { owner: 'mfa', reason: MFA },
  'POST /api/v1/auth/admin/mfa/setup-ticket/complete': { owner: 'mfa', reason: MFA },
  'POST /api/v1/auth/customer/mfa/verify': { owner: 'mfa', reason: MFA },
  'POST /api/v1/auth/customer/mfa/setup-ticket/begin': { owner: 'mfa', reason: MFA },
  'POST /api/v1/auth/customer/mfa/setup-ticket/complete': { owner: 'mfa', reason: MFA },
  'GET /api/v1/auth/admin/oauth/providers': { owner: 'mfa', reason: OAUTH_PROVIDERS },
  'GET /api/v1/auth/admin/oauth/:provider/start': { owner: 'mfa', reason: OAUTH_START },
  'GET /api/v1/auth/admin/oauth/:provider/callback': { owner: 'mfa', reason: OAUTH_CALLBACK },
  'GET /api/v1/auth/customer/oauth/providers': { owner: 'mfa', reason: OAUTH_PROVIDERS },
  'GET /api/v1/auth/customer/oauth/:provider/start': { owner: 'mfa', reason: OAUTH_START },
  'GET /api/v1/auth/customer/oauth/:provider/callback': { owner: 'mfa', reason: OAUTH_CALLBACK },
  'POST /api/v1/auth/customer/oauth/exchange': { owner: 'mfa', reason: OAUTH_EXCHANGE },

  // customer sign-in, recovery, registration, invitations — `organizations`
  'POST /api/v1/auth/customer/login': { owner: 'organizations', reason: SIGN_IN },
  'POST /api/v1/auth/customer/logout': {
    owner: 'organizations',
    reason: 'A customer may always sign out, on any store (FR-011).',
  },
  'POST /api/v1/auth/password-reset/request': { owner: 'organizations', reason: ACCOUNT },
  'POST /api/v1/auth/password-reset/confirm': { owner: 'organizations', reason: ACCOUNT },
  'POST /api/v1/auth/email-verification/verify': { owner: 'organizations', reason: ACCOUNT },
  'POST /api/v1/organizations/register': {
    owner: 'organizations',
    reason:
      'A business may apply on a store closed to anonymous visitors; moderation decides (FR-016, Q2).',
  },
  // Feature 173 (`specs/173-registration-registry-lookup/contracts/public-api.md`):
  // the business registration form's two reads, open for the reason registration is.
  'GET /api/v1/organizations/registration-options': {
    owner: 'organizations',
    reason:
      'The business registration form reads whether the registry lookup is offered, also on a closed store (feature 173).',
  },
  'POST /api/v1/organizations/registry-lookup': {
    owner: 'organizations',
    reason:
      'The business registration form prefills from public registries before anybody can sign in; per-IP rate-limited, no channel-scoped data (feature 173, OD-2).',
  },
  // the fields a buyer fills in on registration — `custom_fields` (feature 175)
  'GET /api/v1/custom-fields/input-surfaces/:surface': {
    owner: 'custom_fields',
    reason:
      'The registration form reads which extra fields it shows, and registration is open on a closed store.',
  },
  'POST /api/v1/organizations/invitations/accept': {
    owner: 'organizations',
    reason: 'An invited person joins an Organization before they can sign in.',
  },
  'POST /api/v1/organizations/invitations/inspect': {
    owner: 'organizations',
    reason:
      'The invitation page asks whether its link can still be redeemed before anybody can sign in; per-IP rate-limited, answers only usable or not (issue #3411).',
  },
  'POST /api/v1/organizations/invitations/:token/accept': {
    owner: 'organizations',
    reason:
      'The path form of the invitation accept, kept for a storefront not yet upgraded; an invited person joins before they can sign in.',
  },

  // what a storefront and the sign-in pages read before anybody is signed in
  'GET /api/v1/storefront/sales-channel': {
    owner: 'sales_channels',
    reason: "The channel's identity says whether a visitor has to sign in (FR-001).",
  },
  'GET /api/v1/storefront/sales-channel/access': {
    owner: 'sales_channels',
    reason: 'Reports the access decision to the viewer instead of enforcing it (FR-012).',
  },
  'GET /api/v1/i18n/config': {
    owner: 'languages',
    reason: 'Both sign-in pages read the active languages before anybody is signed in.',
  },
  'GET /api/v1/i18n/storefront-overrides': {
    owner: '_i18n',
    reason:
      "Every storefront page, the sign-in page included, reads the channel's interface wording through the storefront's shared, anonymous data cache (spec 206 WP-7, ruling on #2449); the channel is still the resolved one.",
  },
  'GET /api/v1/storefront/module-presence': {
    owner: 'platform',
    reason: 'Both sign-in pages read which capabilities to offer before anybody is signed in.',
  },
  'GET /api/v1/dictionary': {
    owner: 'dictionaries',
    reason: 'The business registration form reads its lists anonymously, also on a closed store.',
  },
  'GET /api/v1/dictionary/by-code': {
    owner: 'dictionaries',
    reason: 'The business registration form reads its lists anonymously, also on a closed store.',
  },
  'GET /api/v1/storefront/cms/brand-tokens': {
    owner: 'cms',
    reason:
      "A closed store's sign-in pages are styled with its brand; brand tokens are presentation, not data (feature 163).",
  },
  'GET /api/v1/blog/routing': {
    owner: 'blog',
    reason:
      "The storefront middleware maps the blog's address before it knows who asks; the answer names address prefixes and no content (#3146).",
  },
  'GET /api/v1/storefront/pwa/config': {
    owner: 'pwa',
    reason:
      "A browser reads the web app manifest without a session; the answer is the app's name, colours, icons and switches, presentation like the brand tokens (#3146).",
  },
  'GET /api/v1/storefront/pwa/icons/:spec': {
    owner: 'pwa',
    reason: 'The icons the web app manifest names, fetched without a session (#3146).',
  },
  'GET /api/v1/storefront/speculation-rules': {
    owner: 'settings',
    reason: 'Every storefront page reads whether links are prefetched; the answer is one switch and its strength (#3146).',
  },
  'GET /api/v1/storefront/seo/robots-policy': {
    owner: 'seo',
    reason: "A closed store's crawler policy is still served.",
  },
  'GET /api/v1/storefront/seo/crawler-files': {
    owner: 'seo',
    reason:
      "A closed store still serves robots.txt and llms.txt, built for a store with nothing public.",
  },
  'GET /api/v1/storefront/seo/sitemap': {
    owner: 'seo',
    reason:
      'A crawler has no session. A closed store answers that it advertises no sitemap, which the storefront turns into a 404 (specs/217-sitemap-index/contracts/storefront-sitemap-api.md §1).',
  },
  'GET /api/v1/storefront/seo/sitemap/files/:name': {
    owner: 'seo',
    reason: 'A crawler has no session. A closed store has no sitemap file, so the answer is a 404 and not a sign-in.',
  },
  'GET /api/v1/storefront/seo/sitemap/pages': {
    owner: 'seo',
    reason: 'A crawler has no session. A closed store lists no fixed page, so the answer is a 404 and not a sign-in.',
  },
  'GET /api/v1/catalog/sitemap.xml': {
    owner: 'seo',
    reason: 'The older address of the sitemap index, read by crawlers through a storefront proxy; a 404 on a closed store.',
  },
  'GET /api/v1/storefront/url-redirects/map': {
    owner: 'url_redirects',
    reason:
      "The storefront middleware reads the map before any session exists; a closed store's public map is empty, because every one of its rules is in the lazy set (specs/213-url-redirects/contracts/storefront-map.md §1).",
  },
  'POST /api/v1/storefront/url-redirects/telemetry': {
    owner: 'url_redirects',
    reason:
      "The storefront flushes rule hits and not-found paths with no session, a closed store's included; rate-limited per address, body-capped and quota-bound, with the storefront told from a direct caller by the trusted-peer check (storefront-map.md §5).",
  },

  // links and downloads that name no storefront
  'GET /api/v1/public/product-feeds/:token': {
    owner: 'product_feeds',
    reason: 'A feed consumer downloads by token and names no storefront channel.',
  },
  'GET /api/v1/storefront/asset-codes/:code': {
    owner: 'assets_library',
    reason: 'A printed QR code leads to a public file, whose own link opens without signing in on any channel.',
    anonymousStatus: 404,
  },
  'GET /api/v1/newsletter/confirm': { owner: 'newsletter', reason: EMAIL_LINK },
  'GET /api/v1/newsletter/unsubscribe': { owner: 'newsletter', reason: EMAIL_LINK },
  'POST /api/v1/communication-consents/withdraw': { owner: 'customer_accounts', reason: EMAIL_LINK },
  'POST /api/v1/communication-consents/withdraw/check': { owner: 'customer_accounts', reason: EMAIL_LINK },
  'POST /api/v1/newsletter/unsubscribe': { owner: 'newsletter', reason: EMAIL_LINK },
  'GET /api/v1/newsletter/open.gif': { owner: 'newsletter', reason: EMAIL_LINK },
  'GET /api/v1/newsletter/click': { owner: 'newsletter', reason: EMAIL_LINK },
};

/**
 * Declared open and absent from the OpenAPI document, which does not describe
 * itself — asked of the server separately.
 *
 * Open here means the **channel** rule does not apply: the API description
 * names no store, and a closed default channel must not take it from an
 * integration. Who may read it is a separate gate — an administrator holding
 * `platform.api_description.read` or an API key with that scope
 * (`packages/platform/src/http/api-description.ts`) — so an anonymous caller is
 * answered 401 by that gate, never by the channel step.
 */
const API_DESCRIPTION =
  'The API description names no store; reading it is gated on platform.api_description.read.';

export const CHANNEL_ACCESS_OPEN_UNDOCUMENTED_ROUTES: Readonly<Record<string, OpenRouteEntry>> = {
  'GET /api/v1/_openapi.json': { owner: 'platform', reason: API_DESCRIPTION, anonymousStatus: 401 },
  'GET /api/v1/_docs': { owner: 'platform', reason: API_DESCRIPTION, anonymousStatus: 401 },
};
