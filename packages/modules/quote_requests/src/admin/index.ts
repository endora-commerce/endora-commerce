/**
 * `quote_requests`' admin surface — three routes, one sidebar entry and two
 * zone contributions, declared by the module that owns them (feature 091,
 * Phase 4, batch 12;
 * `specs/091-module-owned-admin-surfaces/contracts/admin-contribution.md`).
 * The two zones are feature 146's price-negotiation lock, one on each of the
 * organization and customer detail screens (US4, FR-020).
 *
 * **Its drain is zero, re-derived on this branch before anything moved.** No
 * shard in `backend/scripts/ledgers/cross-module-imports/`, no key in
 * `admin-surface.ts`, none in `foreign-module-ids.ts`, and nothing outside
 * `App.tsx` reached into the directory. The plan recorded its remaining debt as
 * one `Section` reach into `orders`' admin directory, and P8 did not repair it —
 * it made it stop existing: `Section` is `@endora-commerce/admin-kit/ui`'s now,
 * so the reach is a bare specifier into a published `exports` map.
 *
 * **The hand-written `PALETTE_ITEMS` row is deleted and nothing replaces it**,
 * because the manifest already declares `open-rfq-inbox` with the same
 * destination, the same code and the same keywords. A hand-written palette row
 * is a copy the server was never asked about — for a module an operator really
 * can withdraw, it goes on advertising the screen after the withdrawal — and
 * this one was a duplicate of a declaration that has been there all along.
 *
 * **This entry exports data and nothing else** (R2); every component is a
 * dynamic-import factory (R6).
 */
import {
  zoneComponent,
  type AdminContributions,
} from '@endora-commerce/admin-kit/contributions';

/** The module's landing route: the quote desk. */
const ROUTE_PATH = '/quote-requests';

/**
 * The code every write of this module's admin API enforces, and the one the
 * create screen asks for: that screen's only purpose is a write.
 */
const HANDLE_PERMISSION = 'rfqs:handle';

/**
 * Issue #3238 — what opens the list and a quote: `routes.admin.ts` gates every
 * reading `GET` with `requireAdminAny(['rfqs:read', 'rfqs:handle'])`, so a
 * read-only role reads them, and each screen hides its writes from a role
 * without {@link HANDLE_PERMISSION}.
 */
const READ_PERMISSION: readonly [string, string] = ['rfqs:read', 'rfqs:handle'];

/**
 * The code the two negotiation panels are contributed under (feature 146,
 * FR-027; coordinator decision D-3J, plan I3).
 *
 * The panels' `GET` routes accept `customers:read` or `customers:manage`, the
 * `PUT` routes `customers:manage` only. The contribution carries the **read**
 * code, and each panel disables its control without `customers:manage`, so a
 * read-only operator sees the value rather than nothing. The cost, documented
 * on the module page: a role holding `customers:manage` without
 * `customers:read` sees no panel.
 */
const NEGOTIATION_READ_PERMISSION = 'customers:read';

export const contributions: AdminContributions = {
  routes: [
    {
      path: ROUTE_PATH,
      component: () => import('./pages/RfqList.js'),
      requiredPermission: [...READ_PERMISSION],
      index: true,
    },
    {
      path: `${ROUTE_PATH}/new`,
      component: () => import('./pages/RfqCreatePage.js'),
      requiredPermission: HANDLE_PERMISSION,
    },
    {
      // Declared after `/new`, as `App.tsx` declared it: `/quote-requests/:id`
      // matches `/quote-requests/new` too. `<Routes>` ranks by specificity, so
      // the static segment wins whatever the order; the ordering is kept so a
      // reader does not have to know that.
      path: `${ROUTE_PATH}/:id`,
      component: () => import('./pages/RfqDetail.js'),
      requiredPermission: [...READ_PERMISSION],
    },
  ],
  nav: [
    {
      to: ROUTE_PATH,
      // Module-relative (R8), out of this module's own `i18n/` bundle. It was
      // `appShell.nav.quoteRequests` in the shared `_i18n` one.
      labelKey: 'nav.quoteRequests.label',
      // The glyph `AppShell.tsx` rendered by hand, and the one `open-rfq-inbox`
      // names is `Inbox`. The sidebar's is kept: this row is the sidebar's row.
      icon: 'FileText',
      section: 'sales',
      // First of the three module rows this batch contributes to *Sales* —
      // `invoices` 500, `ksef` 600 — which is the order the hand-written table
      // had.
      weight: 400,
      requiredPermission: [...READ_PERMISSION],
    },
  ],
  // `specs/153-quote-request-pdf-template/` — the quote document blocks' canvas
  // renderers in the document-template editor (`contracts/quote-request-document.md` §2).
  blocks: [
    { name: 'quote_requests.QuoteHeader', context: 'document', component: () => import('./document-blocks/QuoteHeader.js') },
    { name: 'quote_requests.QuoteParties', context: 'document', component: () => import('./document-blocks/QuoteParties.js') },
    { name: 'quote_requests.QuoteNotes', context: 'document', component: () => import('./document-blocks/QuoteNotes.js') },
    { name: 'quote_requests.QuoteDetails', context: 'document', component: () => import('./document-blocks/QuoteDetails.js') },
  ],
  zones: [
    // The quote an order was placed from, on the order's own screen: before `returns` (500) and
    // `crm` (600), because it is where the agreed prices come from.
    zoneComponent('order.detail.sidebar', () => import('./zones/OrderQuote.js'), {
      weight: 400,
      requiredPermission: [...READ_PERMISSION],
    }),
    // Weight 500: after the organization detail's four earlier contributors
    // (`sales_channels` 100, `price_lists` 200, `quick_order` 300, `carts`
    // 400). No `match` — one host, one mount (Z13).
    zoneComponent(
      'organization.detail.after',
      () => import('./zones/OrganizationPriceNegotiation.js'),
      { weight: 500, requiredPermission: NEGOTIATION_READ_PERMISSION },
    ),
    // Weight 200: after `quick_order`'s ordering defaults (100).
    zoneComponent('customer.detail.after', () => import('./zones/CustomerPriceNegotiation.js'), {
      weight: 200,
      requiredPermission: NEGOTIATION_READ_PERMISSION,
    }),
    // `specs/207-new-quote-entry-points/` US2 — *New quote request* on the
    // Organization's Sales tab. Weight 500: before `crm`'s Opportunities (600)
    // and `projects`' Projects (650), the most frequent starting point first
    // (research R-07). Gated on the code the create screen asks for, so the
    // kit applies it and both presence axes before the chunk is fetched.
    zoneComponent('organization.detail.sales', () => import('./zones/OrganizationNewQuoteRequest.js'), {
      weight: 500,
      requiredPermission: HANDLE_PERMISSION,
    }),
  ],
};
