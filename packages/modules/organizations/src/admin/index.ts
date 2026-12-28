/**
 * `organizations`' admin surface — two routes and one sidebar entry (feature
 * 091, Phase 4 batch 14).
 *
 * **This module is a zone *host*, and the busiest one in the feature.**
 * `OrganizationDetail.tsx` renders `organization.detail.after`, the member P7b
 * published for it, and modules contribute there: `price_lists`' display-mode
 * override at 200, `quick_order`'s ordering defaults at 300 and `carts`'
 * approval policy at 400. `sales_channels`' channel membership at 100 left in
 * feature 154: the Organization's sales channels are this module's own panel
 * now, behind the customer permissions. It also renders
 * `organization.detail.sales`, the body of its Sales tab, where `crm` and
 * `projects` contribute (issue #1452, UX audit DS-20), and
 * `organization.detail.overview`, under the Overview tab's moderation panel
 * while the organization awaits verification and first on the tab after, which hands its panels the organization's status as well (issue #2550).
 * The publication is what freed this directory to move —
 * `check:admin-registrations` counts routes and nav entries and a zone is
 * neither, so a host may move whether or not its contributors have.
 *
 * **What it drains: nothing, and the zero is measured rather than assumed.**
 * Before anything moved on this branch, this module owned no
 * `backend/scripts/ledgers/cross-module-imports/` shard, was named as a target
 * by none, had no key in `admin-surface.ts` (which is empty) and none in
 * `foreign-module-ids.ts` — its one key there, `CartApprovalPolicyPanel.tsx`'s
 * `module-namespace:carts`, retired in P7b, which is what the four
 * contributions above cost that merge request instead of costing this one.
 * `check:module-boundary` reads `cross-module reaches=7 ledger-size=7 shards=4`
 * on both sides of the move, and that agreement is the measurement rather than
 * a silence.
 *
 * **This entry exports data and nothing else** (R2); every component is a
 * dynamic-import factory (R6).
 */
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';

/**
 * The codes that open the two screens, **any-of** because the route is any-of.
 *
 * `packages/modules/organizations/src/backend/routes.admin.ts:169` builds one
 * `requireAdminAny(['customers:read', 'customers:manage'])` gate and reads
 * every organization endpoint through it; the sixteen writes below it enforce
 * `customers:manage` alone. Naming only the read code — as the sidebar row did
 * until 2026-08-29 — hid the screen from a role holding just
 * `customers:manage`, which is why `AdminNavDeclaration.requiredPermission`
 * takes a `PermissionRequirement` and not a bare string.
 *
 * Both codes are this module's own declaration (`manifest.ts`, D-173), so an
 * operator switching `customers` off does not make them ungrantable while these
 * screens — owned by a module that cannot be switched off — go on answering.
 */
const READ_PERMISSION: readonly [string, string] = ['customers:read', 'customers:manage'];

/**
 * The code that opens *New organization* (feature 154). The screen's only
 * purpose is `POST /api/v1/admin/organizations`, which enforces
 * `customers:manage`, so the route asks for the code the write demands — the
 * split `sales_channels`' `/sales-channels/new` ships. This module's own
 * `new-organization` palette action declares the same code, which is what
 * `check:action-route-permissions` holds the pair to.
 */
const CREATE_PERMISSION = 'customers:manage';

/**
 * `specs/191-membership-join-requests/` (`contracts/admin-api.md` §1) — the code
 * that reads the join-request queue; its API enforces the same.
 */
const JOIN_REQUESTS_READ_PERMISSION = 'organizations:read-join-requests';

/** The module's landing route: the organization roster. */
const ROUTE_PATH = '/organizations';

export const contributions: AdminContributions = {
  routes: [
    {
      path: ROUTE_PATH,
      component: () => import('./pages/OrganizationsList.js'),
      requiredPermission: [...READ_PERMISSION],
      index: true,
    },
    {
      // Declared ahead of `/:id`; `<Routes>` ranks the static segment first
      // whatever the order, and the order says so without that knowledge.
      path: `${ROUTE_PATH}/new`,
      component: () => import('./pages/OrganizationCreate.js'),
      requiredPermission: CREATE_PERMISSION,
    },
    {
      // `specs/177-tax-id-scope/` (`contracts/admin-surfaces.md` §3) — the
      // installation's tax-ID scope; static, so ahead of `/:id`.
      path: `${ROUTE_PATH}/tax-id-scope`,
      component: () => import('./pages/TaxIdScopePage.js'),
      requiredPermission: 'organizations:manage-tax-id-scope',
    },
    {
      // `specs/177-tax-id-scope/` (`contracts/admin-surfaces.md` §3, §4.3) — the
      // ⌘K action's screen; static, so ahead of `/:id`.
      path: `${ROUTE_PATH}/convert-to-company`,
      component: () => import('./pages/ConvertToCompanyPage.js'),
      requiredPermission: 'organizations:convert-to-company',
    },
    {
      // Issue #1040 — the ⌘K action's screen for a tax-ID correction; static,
      // so ahead of `/:id`.
      path: `${ROUTE_PATH}/change-tax-id`,
      component: () => import('./pages/ChangeTaxIdPage.js'),
      requiredPermission: 'organizations:change-tax-id',
    },
    {
      // `specs/188-policy-points/` FR-042 — the moderation queue: the roster
      // filtered to pending, saying why each one waits. A path of its own
      // because a palette action's target is a plain path (no query string,
      // `admin-actions.ts`); static, so ahead of `/:id`, under the roster's code.
      path: `${ROUTE_PATH}/moderation`,
      component: () => import('./pages/OrganizationModerationQueuePage.js'),
      requiredPermission: [...READ_PERMISSION],
    },
    {
      // `specs/192-organization-merge/` (`contracts/organization-merge.md` §5) —
      // the ⌘K action's screen: choose the organization to keep, then the
      // merge flow. Static, so ahead of `/:id`; under the code its preview and
      // start enforce.
      path: `${ROUTE_PATH}/merge`,
      component: () => import('./pages/MergeOrganizationsPage.js'),
      requiredPermission: 'organizations:merge',
    },
    {
      // `specs/191-membership-join-requests/` (`contracts/admin-api.md` §3) —
      // the operator's join-request queue, under the code its list enforces.
      // A path of its own because a palette action's target is a plain path;
      // static, so ahead of `/:id`.
      path: `${ROUTE_PATH}/join-requests`,
      component: () => import('./pages/OrganizationJoinRequestsPage.js'),
      requiredPermission: JOIN_REQUESTS_READ_PERMISSION,
    },
    {
      // The merges, *needs attention* first (FR-081), under the code
      // `GET /api/v1/admin/organization-merges` enforces.
      path: `${ROUTE_PATH}/merges`,
      component: () => import('./pages/OrganizationMergesPage.js'),
      requiredPermission: 'organizations:merge',
    },
    {
      // One merge's progress, read under the Organization screens' own codes,
      // as `GET /api/v1/admin/organization-merges/:mergeId` is; resume and
      // cancel are shown only to `organizations:merge`.
      path: `${ROUTE_PATH}/merges/:mergeId`,
      component: () => import('./pages/OrganizationMergePage.js'),
      requiredPermission: [...READ_PERMISSION],
    },
    {
      path: `${ROUTE_PATH}/:id`,
      component: () => import('./pages/OrganizationDetail.js'),
      requiredPermission: [...READ_PERMISSION],
    },
  ],
  // One row for the roster's screens, and the detail without one is deliberate:
  // `/organizations/:id` is a detail reached from the roster. A route is what
  // `App.tsx` used to hold; a row in a table is not a route.
  nav: [
    {
      to: ROUTE_PATH,
      // Module-relative (R8), resolved in this module's own namespace out of
      // `packages/modules/organizations/i18n/`. It was
      // `appShell.nav.organizations` in the shared `_i18n` bundle, one of the
      // four shared files a module author had to edit — and this module's
      // bundle held nothing but error sentences until now.
      labelKey: 'nav.organizations.label',
      // The glyph `AppShell.tsx` rendered by hand, and already on
      // `KnownIconNameSchema` — the palette action this batch declares names
      // the same one.
      icon: 'Building2',
      section: 'customers',
      // Third in *Customers*, which is where the hand-written table put it:
      // after `customers`' two rows (100 and 200, declared in this same batch)
      // and before `customer_accounts`' and `credit_limits`' 400 and
      // `comparisons`' 600.
      weight: 300,
      requiredPermission: [...READ_PERMISSION],
    },
    {
      // `specs/191-membership-join-requests/` — the queue, right after the
      // roster it belongs to, for whoever may read it.
      to: `${ROUTE_PATH}/join-requests`,
      labelKey: 'nav.joinRequests.label',
      icon: 'UserPlus',
      section: 'customers',
      weight: 310,
      requiredPermission: JOIN_REQUESTS_READ_PERMISSION,
    },
  ],
  // Feature 173 (`specs/173-registration-registry-lookup/contracts/admin-surfaces.md`
  // §2a) — beside this module's own Polish-sources setting on the Settings
  // screen `settings` owns: a warning while `gus` is chosen with no GUS
  // credential selected. Narrowed with `match`, so its chunk loads only where
  // that row is shown; it vanishes with the module through the renderer's
  // presence filter (the `seo` shape).
  zones: [
    zoneComponent('settings.setting.after', () => import('./zones/PlSourcesWarning.js'), {
      match: { settingCode: 'organizations.registration.registry_lookup_pl_sources' },
      requiredPermission: 'settings:read',
    }),
  ],
};
