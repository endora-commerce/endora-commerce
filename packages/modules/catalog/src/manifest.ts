import {
  CATALOG_HOOKABLE_ACTIONS,
  PRODUCT_FIELD_SET,
  PRODUCT_FORMS,
  PRODUCT_HOOKABLE_ACTIONS,
  defineModuleManifest,
  defineModuleRecentActivity,
  toHookableActionDeclaration,
  type CustomFieldWriteDeclaration,
  type ModuleDemoManifest,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The demo data this module owns (feature 113, T224 — contract §1.3).
 *
 * A typed `const` rather than an inline object literal: declared inline the
 * parameter infers from the schema and is `never`, so the author loses
 * `context.ctx: ModuleContext`.
 *
 * Both bodies are reached by a **relative `await import()`** (§1.4), in
 * `cliCommands.run`'s shape and for `cliCommands`' reason: a manifest is loaded
 * by every process that composes the platform and by the check scripts that
 * import the generated index, so a demo body imported at the top of this file
 * would be a service graph pulled into all of them. It needs no `exports`
 * subpath and no `files` entry (§1.5).
 *
 * **The catalogue is generated, not shipped.** 200 products, their descriptions
 * and their images are built in process, so this module ships no non-`.ts` demo
 * asset at all — which is what the Phase 3 budget assumes.
 *
 * **What is not here.** The attributes (a `custom_fields` definition paired to
 * one of this module's extension rows), the placeholder images and the sample
 * attachments (each mints an `assets_library` asset), and every join table a
 * product hangs off. All of them write two modules' rows in one statement, so
 * all of them are composition steps (§5.1).
 */
const demo: ModuleDemoManifest<ModuleContext> = {
  summary: 'A three-level category tree, 200 generated products and three composites.',
  seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
  reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
};

/**
 * Feature 175 (`specs/175-buyer-input-custom-fields/` research R-11) — the
 * admin writes of this module's two custom-field hosts, for
 * `check:custom-field-writes`: the category create and update, and the
 * `product` exemption — a product's values are catalog attribute values, which
 * the catalog's attribute surfaces write, not a custom-field bag on the product
 * create or update. Read as a literal by the check: keep every entry a literal
 * object.
 */
export const customFieldWrites = [
  {
    entityType: 'category',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/catalog/categories',
    body: 'createCategoryRequestSchema',
  },
  {
    entityType: 'category',
    kind: 'update',
    method: 'PATCH',
    path: '/api/v1/admin/catalog/categories/:id',
    body: 'updateCategoryRequestSchema',
  },
  {
    entityType: 'product',
    kind: 'create',
    exempt: 'host-managed: values are catalog attribute values written by the catalog\'s attribute surfaces',
  },
  {
    entityType: 'product',
    kind: 'update',
    exempt: 'host-managed: values are catalog attribute values written by the catalog\'s attribute surfaces',
  },
] satisfies CustomFieldWriteDeclaration[];

/**
 * Catalog module — feature 002 (and predecessors).
 *
 * Owns products, product variants, categories, attributes, attribute
 * sets, gallery items, attachments, product links, grouped products,
 * and bundle slots. The module pre-dates the lifecycle system; this
 * manifest is a backfill landed alongside feature 020 so the module can
 * declare command-palette actions.
 *
 * NOTE: hard-uninstall via `module:uninstall --hard` is intentionally
 * unsupported for legacy modules — the migrations under
 * `migrations/` are foundational to the entire B2B schema and reverting
 * them in production would devastate the database. The lifecycle
 * orchestrator's revert path is gated by an explicit operator-supplied
 * `--hard` flag; reviewers are responsible for not invoking it on this
 * module until a future feature adds proper teardown semantics.
 */
export const manifest = defineModuleManifest({
  id: 'catalog',
  name: 'Catalog',
  description:
    'Products, variants, categories, attributes, attribute sets, gallery, attachments, links, and bundles.',
  version: '1.6.0',
  /**
   * What this module needs from the environment (`specs/117-instance-bring-up/`
   * FR-002). Only what it **owns**: its reads of platform-owned names are
   * satisfied by `packages/platform/src/env/index.ts`.
   *
   * Why each of these is not a Setting is its entry in
   * `backend/scripts/ledgers/module-environment-inputs/catalog.ts`.
   */
  env: [
    {
      name: 'CATALOG_SEARCH_BACKEND',
      describes: {
        en: 'Which engine answers the product listing; `meilisearch` sends every listing to the search module, `postgres` sends every listing to the database.',
        pl: 'Który silnik obsługuje listę produktów; wartość `meilisearch` kieruje każdą listę do modułu wyszukiwania, a `postgres` — każdą do bazy danych.',
      },
      requirement: {
        kind: 'optional',
        without: {
          en: 'A search phrase is answered by the search module while it is switched on, which forgives misspellings; a listing without a phrase is answered from the database.',
          pl: 'Szukaną frazę obsługuje moduł wyszukiwania, o ile jest włączony, dzięki czemu literówki są wybaczane; lista bez frazy odpowiada z bazy danych.',
        },
      },
      secret: false,
      generable: false,
      owner: { kind: 'module', moduleId: 'catalog' },
      consumers: ['backend'],
      addressOf: null,
    },
    {
      name: 'CATALOG_MAX_RESOLVE_IDS',
      describes: {
        en: 'The largest number of products one admin select-all may resolve at once.',
        pl: 'Największa liczba produktów, jaką jedno zaznaczenie wszystkiego w panelu może rozwinąć naraz.',
      },
      requirement: {
        kind: 'optional',
        without: {
          en: 'A select-all over a large catalogue is bounded by the platform rather than by a figure chosen for this shop.',
          pl: 'Zaznaczenie wszystkiego w dużym katalogu jest ograniczone przez platformę, a nie przez wartość dobraną do tego sklepu.',
        },
      },
      secret: false,
      generable: false,
      owner: { kind: 'module', moduleId: 'catalog' },
      consumers: ['backend'],
      addressOf: null,
    },
  ],
  // Feature 061 (FR-020) — product attributes are catalog extensions of
  // product-host Custom Field definitions; the lifecycle must install
  // custom_fields first and must not hard-uninstall it under a live catalog.
  // Feature 072 (T142) — `email` was reached through an option a root passed
  // down, so it did not appear here: a finished bulk operation mails. The bell
  // arrived in the same task and has moved to `nonBindingDependencies` below
  // (D-179.3), which is what this module's own recorder has said since D-60.
  //
  // `price_lists` is deliberately absent and recorded in
  // `acknowledgedDependencies` below instead. The external catalog namespace
  // prices through the pricing engine, but `price_lists` declares *this* module
  // — a price list is a list of prices for products — so the edge is mutual and
  // declaring it back closes a cycle. Catalog installs first.
  // `audit_logs` owns `auditReferenceRegistry`, the registry this module pushes
  // its own "what is this audit row called, and where does the admin app show
  // it?" resolver into (feature 075, D-87). The registry is ungated and its
  // owner is non-deactivatable, so the declaration buys install and migration
  // order rather than a flip-time refusal.
  dependencies: [
    // `_i18n` owns `adminI18nService`, through which global search's Product
    // provider labels a status in the admin's language
    // (`specs/150-admin-global-search/`), and from which the bulk-operation
    // e-mail is written in its requester's admin language (issue #2580).
    '_i18n',
    'audit_logs',
    // `admin_roles` owns `permissionService`, which a queued bulk operation asks at
    // worker start whether its requester may still write the catalogue (feature 163,
    // checkpoint F, S-3). `admin_roles` depends on nothing, so the edge closes no cycle,
    // and it declares `activation.nonDeactivatable`, so the edge costs no operator an
    // activation control and has no absent state to degrade through — the shape
    // `prompt_actions` and `admin_actions` use for the same port. Were the port ever
    // unresolvable, `lazyPort` throws at worker start and the operation fails closed.
    'admin_roles',
    'admin_users',
    'assets_library',
    'custom_fields',
    'email',
    'sales_channels',
    // Issue #852 — the public listing and product page answer each product's
    // VAT rate for the buyer through `taxService`, as the cart does. `taxes` is
    // `nonDeactivatable` and depends on neither this module nor anything that
    // reaches it, so the edge closes no cycle.
    'taxes',
  ],
  // Feature 075 — `organizations` is resolved, not imported, since the cut
  // replaced `em.findOne(Organization, …)` in the external namespace's price
  // decorator with `organizationDetailsPort`. It is acknowledged rather than
  // declared for the reason `price_lists` is, one line down: `organizations`
  // declares this module (the org-scoped catalogue restriction is a list of
  // products), so declaring it back closes a cycle and `module-graph.test.ts`
  // fails the build on one. The module is non-deactivatable, so the acknowledgement
  // binds nothing an operator can flip.
  // Feature 073, Amendment A1 — with its operator clause deleted rather than
  // updated (issue #216). That clause distinguished this pair from the
  // `organizations` one by naming a `price_lists` activation control and
  // reasoning that the pricing engine could therefore be switched off
  // underneath a live resolver. Feature 074 withdrew that control: it was one
  // of the nineteen that never accepted a deactivation, and the pricing module
  // is locked on both axes today. So the clause contradicted the manifests, in
  // the file a reviewer opens to understand the edge, and the distinction it
  // drew no longer exists. Per D-100 a reason states the ground a human had to
  // decide, not a fact `lib/switchable-modules.ts` re-derives on every run —
  // the ground here is the cycle, and the entry below says so.
  acknowledgedDependencies: [
    {
      moduleId: 'organizations',
      port: 'organizationDetailsPort',
      reason:
        'Feature 075. The external catalog namespace decorates a bound caller’s prices with ' +
        'their organisation’s effective tiers, and read the `Organization` entity directly to ' +
        'do it. Over the port now — but `organizations` declares this module, so declaring it ' +
        'back closes a cycle. Acknowledged rather than declared, and the module is ' +
        'non-deactivatable, so nothing an operator can flip depends on the difference.',
    },
    {
      moduleId: 'organizations',
      port: 'organizationTaxProfilePort',
      reason:
        'Issue #852. The public listing and product page answer each product’s VAT rate for the ' +
        'buyer, which depends on their organisation’s VAT status and registered country — the ' +
        'rule the cart applies, through the same port. `organizations` declares this module, so ' +
        'declaring it back closes a cycle. With `organizations` absent the seam fails closed: a ' +
        'caller naming an organisation is refused rather than quoted a rate nobody resolved, and ' +
        'an anonymous caller asks the port nothing.',
    },
    {
      moduleId: 'price_lists',
      port: 'pricingService',
      reason:
        'Mutual by nature, and the mirror of `organizations:addressService`. ' +
        '`price_lists` declares this module — a price list is a list of prices for ' +
        'products, and it must install after them — while the external catalog ' +
        'namespace prices its responses through the pricing engine. Declaring the ' +
        'second direction closes the cycle, and `module-graph.test.ts` fails the ' +
        'build on it, which is how this was found.',
    },
  ],
  // D-44 — five edges that are real to the container and bind no operator.
  nonBindingDependencies: [
    // The catalogue offers three of its events to outbound webhooks by pushing
    // their names into `webhooks`' registry from a contribution-only boot hook.
    // A push, and nothing read back: with `webhooks` off or absent nothing is
    // delivered and nothing in this module changes, so there is no
    // `whenAbsent` to state.
    {
      moduleId: 'webhooks',
      name: 'webhookEventRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module\'s contribution-only boot hook, of the three event names it ' +
        'offers for outbound delivery — `product.created.v1`, `product.updated.v1` and ' +
        '`product.archived.v1`. Nothing is read back: the registry is a plain registration that ' +
        'leaves out every event type whose owner is not present when it is read, and `webhooks` ' +
        'bridges and delivers through its own gated subscription. Not `dependencies`: this ' +
        'module is `nonDeactivatable`, so the edge would make `webhooks.enabled` a dead switch.',
    },
    {
      moduleId: 'admin_notifications',
      name: 'adminNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent:
        'bulk edits and search reindexes still run and still report on the Bulk actions page; ' +
        'only the bell entry is missing — the completion e-mail to the admin still goes out',
      reason:
        'D-179.3. This module reaches the bell once, from the bulk-operation completion ' +
        'notice, and it has decided the owner’s absence in front of the gate since D-60: ' +
        '`presenceAwareBulkRecorder` probes the effective state and hands the bulk-operation ' +
        'service `not-present` in the return type, so nothing here fails closed. The ' +
        '`dependencies` entry therefore contradicted this module’s own implementation. It ' +
        'bought no schema order either — neither `admin_notification` table is referenced ' +
        'from anything this module owns — only the flip-time refusal, which is what made ' +
        '`admin_notifications.enabled` a control an operator could move with nothing ' +
        'happening. Feature 072 (T142) declared it when the recorder arrived through a root ' +
        'option; the recorder is the whole answer.',
    },
    {
      // Feature 214, ruling OQ-4a (research R-19) — the redirect-shadow check of a category key write.
      moduleId: 'url_redirects',
      name: 'urlRedirectRuleReadPort',
      kind: 'degrades-without',
      whenAbsent: 'Category URL key saves no longer warn about redirect rules at the same address; nothing else changes.',
      reason:
        'Feature 214 (`specs/214-category-url-keys/` research R-19). A category key save asks, before ' +
        'its Command, which URL redirects rules already start at the addresses it makes live: the ' +
        'admin editor asks the operator to confirm, the command port and the categories file report ' +
        'a warning. A warning, never a reason to refuse a save, so the absent owner degrades to ' +
        'asking nothing — presence is decided in front of the resolution and the call has no ' +
        '`catch`. Not `dependencies`: this module is `nonDeactivatable`, so the edge would make ' +
        '`url_redirects.enabled` a dead switch, and `url_redirects` gains no edge back to catalog.',
    },
    {
      moduleId: 'inventory',
      // `inventoryAvailabilityPort`, which this module resolves itself since
      // `specs/117-instance-bring-up/` Phase 6. The entry named
      // `catalogExternalAvailability` while a composition root registered the
      // closure on `inventory`'s behalf; that closure was
      // `effectiveState.isPresent('inventory')` plus this port, which is the
      // shape a module writes for itself, and nothing defaulted the name — so
      // every composition that was neither root resolved it to nothing.
      name: 'inventoryAvailabilityPort',
      kind: 'degrades-without',
      whenAbsent:
        'product listings and the external catalog namespace stop carrying an availability band',
      reason:
        'D-61. Availability is an indication on a catalog read, never a reason to fail ' +
        'one: the decorator has always had an absent-contribution path answering the ' +
        'empty map, so `inventory` being off has a defined behaviour and 503-ing the ' +
        'product list would be the wrong one. What was missing is that the contribution ' +
        'said so — the behaviour was written in a `catch` at the call site, which also ' +
        'swallowed genuine inventory failures. Declared here, probed in front of the ' +
        'resolution, and the `catch` is gone.',
    },
    {
      moduleId: 'inventory',
      name: 'inventoryProductThresholdWritePort',
      kind: 'degrades-without',
      whenAbsent:
        'a duplicated product does not inherit the source’s per-warehouse low-stock thresholds',
      reason:
        'Issue #185. Product duplication copied the source’s alerting profile with an ' +
        '`insert … select` into `product_warehouse_low_stock_thresholds` — `inventory`’s table, ' +
        'reached with no import specifier, no gate, no declared edge and no audit row on the ' +
        'owner’s side. A second entry rather than a widening of `catalogExternalAvailability` ' +
        'above: that sentence describes a *read* degrade and must not be stretched over a write. ' +
        'Not `dependencies` (`inventory` declares this module) and not acknowledged either — an ' +
        'acknowledged edge sits in the refusal graph and would make `inventory` undeactivatable ' +
        'while a catalogue is present. The degrade is real: the duplicate falls back to the ' +
        'product- and warehouse-level chain, as on a deployment without the module.',
    },
    {
      // Issue #1624 — the admin products list's *Low stock* / *Out of stock* filter.
      moduleId: 'inventory',
      name: 'inventoryStockReadPort',
      kind: 'refuses-without',
      whenAbsent:
        'the products list offers no stock filter, and a list or select-all that names one is refused',
      reason:
        'Issue #1624. The stock filter is `inventory`’s SQL predicate over this module’s own ' +
        'stock settings, embedded in the list statement, and a bulk edit or delete started from "select all matching" acts ' +
        'on exactly what the filter resolves — so a filter silently dropped while `inventory` is ' +
        'off would select the whole catalogue. The list probes presence only to say whether the ' +
        'filter is offered; the predicate call is not probed, and its gate refuses. Not ' +
        '`dependencies`: `inventory` declares this module, and this module is non-deactivatable.',
    },
    {
      moduleId: 'search',
      // The full reindex an attribute's `searchable` flip runs, resolved by
      // this module since `specs/117-instance-bring-up/` Phase 6 — it was
      // `catalogSearchReindex`, a root's closure over this same port, and
      // nothing defaulted it. The degrade is the reason it is probed rather
      // than gated: with `search` off there is no index to rebuild, so
      // "nothing was indexed" is the honest answer and 503-ing an unrelated
      // attribute edit because an optional module is off is not.
      name: 'searchReindexPort',
      kind: 'degrades-without',
      whenAbsent: 'an attribute’s `searchable` flip, or an organization merge, rebuilds no search index',
      reason:
        'The same ground as `searchQueryPort` below and the same owner: PostgreSQL is the ' +
        'default backend for every catalogue read, so a switched-off `search` costs the ' +
        'index and nothing else. Declared rather than acknowledged, because an ' +
        'acknowledged edge keeps the bind and would make `search` undeactivatable for as ' +
        'long as the platform has a catalogue.',
    },
    {
      moduleId: 'search',
      name: 'searchQueryPort',
      kind: 'degrades-without',
      whenAbsent:
        'the storefront product listing is served from PostgreSQL instead of the search index',
      reason:
        'Issue #153. This module used to build its own `SearchQueryService` out of `search`\'s ' +
        'class, so a composition held two Meilisearch clients and the public product list ' +
        'reached the index through no gate at all: a switched-off `search` went on serving that ' +
        'listing out of an index whose maintenance subscribers had stopped with it. It resolves ' +
        'the port now, and the degrade stays what it was — PostgreSQL is this route\'s default ' +
        'backend, and 503-ing a public catalogue because an optional search module is off would ' +
        'take the storefront down for a capability it never required. Declared rather than ' +
        'caught: presence is decided in front of the query, and an unreachable index is an arm ' +
        'of the port\'s return type.',
    },
    {
      // Feature 163 (`specs/163-product-data-scopes/` research R12, R13). The
      // product page's metadata per sales channel × language, and — through the
      // same presence probe — whether old URL keys are served as redirects.
      moduleId: 'seo',
      name: 'seoProductMetaPort',
      kind: 'degrades-without',
      whenAbsent:
        'product pages show metadata derived from the name and description, and old URL keys answer not-found',
      reason:
        'Feature 163. The redirect rows and the URL-key invariant are this module’s (a takeover ' +
        'deletes another product’s redirect in the transaction that saves the key), so key writes ' +
        'never depend on `seo`; what `seo` owns is whether metadata overrides and redirects are ' +
        'served. Both reads probe `effectiveState.isPresent(\'seo\')` in front of the call, so an ' +
        'operator switching `seo` off gets derived metadata and not-found for old keys, and every ' +
        'row comes back when it is switched on. Not `dependencies`: `seo` declares this module, so ' +
        'the edge back would close a cycle, and this module is non-deactivatable.',
    },
    {
      // Feature 174 (T123, FR-091, SC-007; `contracts/scoped-values-api.md` §3 steps 4 and 8).
      moduleId: 'seo',
      name: 'seoProductMetaWritePort',
      kind: 'refuses-without',
      whenAbsent:
        'while SEO is off, a product save changing SEO fields is refused and a products import refuses its SEO cells, the rest applying; other saves and duplicates are unaffected',
      reason:
        'Feature 174. The editor saves the product and its SEO fields as one Command: the SEO rows ' +
        'are written on that Command\'s EntityManager, so an SEO refusal rolls the catalog rows back ' +
        'and no audit entry is written. The port is resolved only when a save names an SEO cell, ' +
        'and a duplicate probes `effectiveState.isPresent(\'seo\')` first and copies no metadata ' +
        'while `seo` is off. Not `dependencies`: `seo` declares this module, and this module is ' +
        'non-deactivatable.',
    },
    {
      // Spec 216 (`contracts/ports.md` §9, research R-5) — the products export's SEO columns.
      moduleId: 'seo',
      name: 'seoMetaOverrideReadPort',
      kind: 'degrades-without',
      whenAbsent: 'the products export carries no SEO columns',
      reason:
        'Spec 216. The products export lists each product\'s own SEO values beside its catalog ' +
        'values so a file round-trips. `exportScopedValues` probes `effectiveState.isPresent(\'seo\')` ' +
        'before resolving the port, so while `seo` is off the file is the catalog file it was, and ' +
        'the columns come back when it is switched on. Not `dependencies`: `seo` declares this ' +
        'module, and this module is non-deactivatable.',
    },
    {
      moduleId: 'url_redirects',
      name: 'urlAddressSourceRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the `product` and `category` ' +
        'address sources that URL redirects resolves entity targets through and, for categories, ' +
        'records automatic redirects from, built over its own URL keys, availability, former product ' +
        'keys and category paths. Nothing is read back: the registry lists only sources ' +
        'whose module is effectively present. Not `dependencies`: this module is ' +
        'non-deactivatable, so that would make `url_redirects.enabled` a dead switch.',
    },
    {
      moduleId: 'seo',
      name: 'seoSitemapSourceRegistry',
      kind: 'contributes-to',
      reason:
        'Lists this module’s pages in each channel’s sitemap: a push, from its contribution-only ' +
        'boot hook, of the `products` and `categories` sources. Nothing is read back. Not ' +
        '`dependencies`: `seo` declares this module, and this module is non-deactivatable.',
    },
    {
      moduleId: 'admin_search',
      name: 'adminSearchProviderRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the Product and Category ' +
        'providers for the admin global search, built over its own tables and attribute read. ' +
        'Nothing is read back: the registry enumerates only providers whose module is ' +
        'effectively present, so an absent contributor costs the host nothing and an absent host ' +
        'holds a table nobody walks. Not `dependencies`: this module is non-deactivatable, so ' +
        'that would make `admin_search.enabled` a dead switch.',
    },
    {
      moduleId: 'prompt_actions',
      name: 'promptActionToolRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s boot hook, of the six assistant tools built over its ' +
        'own admin services. It reads nothing back: the registry is a plain registration ' +
        'that drops every tool whose owner is not effectively present, so an absent ' +
        'contributor costs the host nothing and an absent host holds a table nobody walks. ' +
        'Declaring the edge would make an optional assistant undeactivatable for as long as ' +
        'the catalogue is present, which is a claim this contribution does not support.',
    },
    {
      moduleId: 'prompt_actions',
      name: 'promptActionBulkProgressRegistry',
      kind: 'contributes-to',
      reason:
        'The twin of the tool push above, and the last member of the D-44 family to leave a ' +
        'composition root (D-72 point 4). It folds live `catalog_bulk_operations` progress ' +
        'into a delegated request and finalizes it when the run ends, so it is built from ' +
        'this module’s own bulk services and belongs here — it stayed in the roots only ' +
        'because the host defaulted a single name for it and a module may not write a name ' +
        'another module owns. Reads nothing back: the registry is a plain registration that ' +
        'skips every resolver whose owner is not effectively present, and the absent ' +
        'behaviour was already the documented one — the request reports no progress, keeps ' +
        'its row and its audit trail, and expires on the assistant’s own TTL.',
    },
    {
      moduleId: 'api_keys',
      name: 'requireApiKey',
      kind: 'degrades-without',
      whenAbsent: 'the external catalog namespace stops accepting machine-to-machine callers',
      reason:
        'The two gates guard `/api/v1/external/catalog/*` and the by-SKU upsert. Declaring ' +
        '`api_keys` closes a cycle through `customer_accounts` → `price_lists` → `catalog`, ' +
        'and acknowledging it would bind the operator instead. The namespace has a defined ' +
        'behaviour without the module: the gate answers 401 rather than resolving a port ' +
        'whose owner is gone, so the catalogue keeps serving its own surfaces and only the ' +
        'machine-to-machine door closes.',
    },
    {
      moduleId: 'api_keys',
      name: 'requireBoundApiKey',
      kind: 'degrades-without',
      whenAbsent: 'the external catalog namespace stops accepting machine-to-machine callers',
      reason:
        'The organization-bound half of the gate above — same namespace, same cycle, same ' +
        '401, and it drains with it.',
    },
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent:
        'admin product reads and writes are not narrowed by role: every administrator sees and ' +
        'edits every product, exactly as before the feature',
      reason:
        'Spec 202 (R-7). The admin list, selection, batch read, variants, search, assistant tools ' +
        'and every by-id route ask the caller\'s scope per request. `product_visibility_rules` ' +
        'depends on this module (a `dependencies` edge back would close a cycle) and is ' +
        'deactivatable and off by default, so its absence is a normal state: presence is probed ' +
        'in front of the port (`index.ts`), absent reads as the system scope, and a call made ' +
        'while present is never caught (TM-3 (4)).',
    },
    {
      moduleId: 'product_visibility_rules',
      name: 'productRuleGovernancePort',
      kind: 'degrades-without',
      whenAbsent:
        'no sales channel is governed by a website rule: a scoped value for a non-member channel ' +
        'is refused (`SCOPE_INVALID`) and `admitRuleExcluded` admits nothing, as before the feature',
      reason:
        'Spec 202 T070 (FR-093, I-4). Scoped-value writers (the admin save, copy to channels, the ' +
        'scopes update, URL keys, the CSV import and a connector through `catalogProductCommandPort.applyScopedValues`) store values for a ' +
        'governed channel the rule has not admitted the product to yet. Spec 202 T091a (FR-090, ' +
        'FR-091): `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` asks ' +
        '`excludedOnlyByRule` which products only the rule leaves out. Presence is probed in front ' +
        'of the port (`index.ts`), absent reads as "nothing governed", and a call made while ' +
        'present is never caught.',
    },
  ],
  // Feature 074 (Constitution XVII), test C2 — functional base. This module had
  // no activation declaration at all, which resolved as "always activated" and
  // read as an omission; the lock says the same thing on purpose and with a
  // reason. Products, variants and categories are what a commerce platform is
  // for: their absence does not reduce it, it makes it something else.
  demo,
  /**
   * Feature 163 (FR-060, data-model §9, research R18) — the completeness gate's mode,
   * one value for the whole platform (read with no channel). `warn` saves a status
   * change that turns the product on where a name, URL key or required
   * language-scoped attribute is missing and shows what is missing; `refuse` does not
   * save it. Imports and connectors are never gated (A-6).
   */
  settings: {
    moduleCode: 'catalog',
    groups: [{ code: 'catalog', name: 'Catalog' }],
    settings: [
      {
        code: 'catalog.scope_completeness_gate',
        name: 'Completeness check when switching a product on',
        description:
          'Applies when a product is switched on with a missing name, URL key or required attribute in that language.',
        groupCode: 'catalog',
        valueType: 'string',
        enumOptions: ['warn', 'refuse'],
        defaultValue: 'warn',
      },
    ],
  },
  activation: {
    nonDeactivatable: true,
    reason:
      'Products, variants and categories. A commerce platform without a catalogue is a ' +
      'different product, not a reduced one.',
  },
  /**
   * The error codes this module owns, fifty-six in all — forty-seven from
   * feature 090 Phase 3
   * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md`
   * §1.1), six more from D-129's remaining sweep, MR 4, and three minted by
   * feature 155, both described at the end of this block. This is where the sentence for each is looked up from:
   * `errors.<CODE>` in this module's own `i18n/{en,pl}.json`. Every code with
   * no sentence there is an entry in `check-error-translations.ts`'s
   * `UNTRANSLATED_ERROR_CODES` ledger and stays one — declaring a code writes no
   * sentence (runbook §7 case 1).
   *
   * The Phase 3 forty-seven are answer-preserving, not a judgement (§6.2 and
   * §6.5), and that list was not written by hand: it is the output of the
   * runbook's step-1 derivation over the frozen capture at
   * `backend/test/fixtures/error-code-routing/chain-answers.ts`, which records
   * what the prefix chain that used to route error codes answered at
   * `49f3c6817`. That chain is deleted: routing is now built from these
   * declarations, and
   * `backend/test/unit/kernel/error-code-routing-equality.test.ts` holds them
   * to the capture. Re-routing a code to a better owner was
   * `specs/082-error-code-ownership/rulings.md` §9's remaining work, deliberately
   * not done in Phase 3; it is what the six additions below are.
   *
   * **Four codes are here because an earlier rule in that ordered chain
   * shadowed a later one that named them.** By their names they look like
   * somebody else's; by the capture, and by where their sentences are — this
   * module's `i18n/{en,pl}.json` hold all four — they are this module's:
   *
   * - `PRODUCT_UNMANAGED_STOCK` and `PRODUCT_IN_STOCK` were listed one by one
   *   among `inventory`'s codes, and the `PRODUCT_` prefix rule ahead of that
   *   list claimed both first. **Nothing in this package raises either**: both
   *   raise sites are `inventory`'s `availability-notification-service.ts`. The
   *   capture and the noun in the name are what keep them here, not a thrower.
   * - `ASSET_KIND_NOT_SUPPORTED` would have matched `assets_library`'s `ASSET_`
   *   prefix, and was named among this module's codes ahead of it. This
   *   module's `attachment.service.ts` and `gallery.service.ts` raise it.
   * - `UNKNOWN_OPTION` would have matched `sales_channels`' `UNKNOWN_` prefix,
   *   and was named among this module's codes ahead of it in the same way. This
   *   module's `bundle.service.ts` raises it.
   *
   * **Ten more are counter-intuitive without any shadow** — the prefix rule is
   * simply wider than the module that raises the code, which §6.5 leaves
   * standing: the five `PRODUCT_FEED_*` codes (raised by `product_feeds`),
   * `PRODUCT_NOT_IN_COMPARISON` (raised by `comparisons`),
   * `SKU_NOT_IN_ASSORTMENT` (raised by `orders`), and
   * `PRICE_ORDERING_UNAVAILABLE` / `PRICE_RANGE_INVALID`, which the chain names
   * one by one rather than by a `PRICE_` prefix precisely so that the
   * `PRICE_LIST_*` family stays with `price_lists`. `SKU_NOT_IN_ASSORTMENT` is
   * the one of those ten the sweep does **not** revisit: D-121 T1 puts it here
   * on the same reading the chain reached by accident, so there is nothing to
   * re-home.
   *
   * No `tokens`: no code here carries a refusal discriminator. Derived from the
   * raise sites rather than from this module's bundles, per the runbook's §5 —
   * the nine codes in the tree that reach the envelope's `refusalToken` are
   * `core`'s seven, `invoices`' two and `carts`' one, and none of them is here.
   *
   * **Six more arrived from `_i18n` in D-129's remaining sweep, MR 4**
   * (`specs/090-module-owned-error-codes/d129-sweep.md` §5.2, Appendix A) —
   * and unlike the forty-seven above these are a judgement rather than a
   * transcription. The three `PACKAGING_UNIT_*` codes and
   * `SYSTEM_ATTRIBUTE_SET_IMMUTABLE` are D-121 T1: a packaging unit is a row on
   * a Product and an Attribute Set is this module's entity, so the noun decides
   * and the raise site does not — `PACKAGING_UNIT_NOT_FOUND` is raised by
   * `carts` as well as by this module, resolving a unit before adding a line,
   * which makes `carts` the caller. `BULK_TOO_LARGE` and `SELECTION_TOO_LARGE`
   * are T2: "bulk" and "selection" name no entity anybody owns, so T1 does not
   * answer, and each names a mechanism this module implements and alone raises
   * — the 200-product ceiling on `POST /products/bulk-update` and the
   * 10 000-match ceiling on `POST /products/resolve-ids`.
   *
   * `SYSTEM_ATTRIBUTE_SET_IMMUTABLE` is the only one of the six that arrives
   * with a sentence, and it is a new one. It carried a placeholder in `_i18n`'s
   * bundle — `"System Attribute Set Immutable."` — which D-186 §2 deletes
   * rather than moves; §5.4 keeps writing the prose available, and here the
   * meaning is plain at both raise sites (the system set's `code` is immutable,
   * and the set itself cannot be deleted) and the reader is an operator on the
   * Attribute Sets screen. So it is written, and the code does not join
   * `UNTRANSLATED_ERROR_CODES`. The other five had no sentence in either
   * language before the move and have none after; they were ledgered under
   * `_i18n` and are ledgered under `catalog`.
   *
   * None of the six carries a token either, measured the same way: every raise
   * site's own arguments were extracted by balancing parentheses, and the two
   * that pass a `details` object pass `{ maxBatchSize, recommendedSplitInto }`
   * and `{ total, maxSelectionSize }` — neither holds a `code`, which is the
   * only key `refusalToken` reads.
   *
   * **Three were minted by feature 155** (`specs/155-catalog-order-constraints/`
   * `contracts/error-codes.md`): `PRODUCT_BELOW_MINIMUM_QUANTITY`,
   * `PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` and `PACKAGING_UNIT_MISMATCH`.
   * D-121 T1 again: the minimums are columns on this module's products and
   * packaging units, so the sentence lives here whichever module refuses the
   * line — `carts`, `orders` and `quote_requests` raise them, and none of them
   * owns the noun. Each arrives with its sentence in both bundles. No token:
   * their `details` carry the line's product, minimum and `lines[]`, no `code`.
   *
   * **Five were minted by feature 163** (`specs/163-product-data-scopes/`
   * `contracts/error-codes.md`): `SCOPE_INVALID`, `SCOPE_INCOMPLETE`,
   * `URL_KEY_TAKEN`, `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` and
   * `URL_REDIRECT_NOT_FOUND`. D-121 T1: the nouns are product scopes, URL keys
   * and URL redirects, all rows of this module, and every raise site is one of
   * its admin writes. Each arrives with a token-free sentence in both bundles —
   * their `details` carry channel ids, keys and product names, never a `code`.
   *
   * **Six were minted by feature 214** (`specs/214-category-url-keys/`
   * `contracts/admin-api.md` §3, §3a): `CATEGORY_URL_KEY_TAKEN`, `CATEGORY_NOT_FOUND`,
   * `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` (a key write that waited out a categories file holding the
   * key namespace), `CATEGORIES_IMPORT_IN_PROGRESS` (a categories file that waited out another one,
   * or key writes in flight), `CATEGORY_URL_KEY_WRITE_CONTENDED` (a key write that waited out
   * another save of the same category or key) and `CATEGORY_URL_KEY_SHADOWS_REDIRECT` (an admin key
   * save over a URL redirects rule's source, until confirmed — ruling OQ-4a), D-121 T1 — category
   * keys are rows of this module. Each arrives with a sentence in both bundles. The same
   * feature gives `SCOPE_INVALID` the token `category`, carried in the category key writer's
   * `details.code`, so a category refusal does not read as a product's.
   */
  errorCodes: [
    { code: 'ASSET_KIND_NOT_SUPPORTED' },
    { code: 'ATTACHMENT_NOT_FOUND' },
    { code: 'ATTACHMENT_TYPE_CODE_TAKEN' },
    { code: 'ATTACHMENT_TYPE_IN_USE' },
    { code: 'ATTACHMENT_TYPE_NOT_FOUND' },
    // Issue #624 (#86) — the attribute and option refusals the stored state
    // makes, which were `VALIDATION_FAILED`. The in-use refusals name what
    // still uses the attribute or option through their tokens.
    { code: 'ATTRIBUTE_DEFAULT_OPTION_TAKEN' },
    // Spec 202 (FR-031) — `products_uncounted`: the products refusal for a restricted caller, without a count.
    { code: 'ATTRIBUTE_IN_USE', tokens: ['attribute_sets', 'products', 'products_uncounted'] },
    { code: 'ATTRIBUTE_KEY_TAKEN' },
    { code: 'ATTRIBUTE_NOT_FOUND' },
    { code: 'ATTRIBUTE_NOT_MASS_EDITABLE' },
    { code: 'ATTRIBUTE_OPTION_IN_USE', tokens: ['products'] },
    { code: 'ATTRIBUTE_OPTION_VALUE_TAKEN' },
    { code: 'ATTRIBUTE_OPTIONS_NOT_SUPPORTED' },
    { code: 'ATTRIBUTE_SET_CODE_TAKEN' },
    { code: 'ATTRIBUTE_SET_IN_USE' },
    { code: 'ATTRIBUTE_SET_NOT_FOUND' },
    // Issue #624 (#86).
    { code: 'ATTRIBUTE_SLIDER_NOT_SUPPORTED' },
    // Issue #1223 — `page_builder_content`: a content attribute's key in
    // `attributeValues`; `not_content_attribute`: a content `PUT` for a key that
    // is not a content attribute of the product's set.
    { code: 'ATTRIBUTE_VALUE_REJECTED', tokens: ['page_builder_content', 'not_content_attribute', 'not_variant_axis', 'variant_value_not_allowed'] },
    // Issue #1218 (#86) — `page_builder`: a type change to or from Page Builder content.
    { code: 'ATTRIBUTE_VALUE_TYPE_LOCKED', tokens: ['page_builder'] },
    { code: 'ATTRIBUTE_VALUES_REQUIRED' },
    // Issue #501 — the three reasons an undo of a bulk operation is refused.
    { code: 'BULK_OPERATION_ALREADY_REVERTED' },
    { code: 'BULK_OPERATION_NOT_REVERSIBLE' },
    { code: 'BULK_OPERATION_RUNNING' },
    { code: 'BULK_TOO_LARGE' },
    { code: 'BUNDLE_SLOT_NOT_FOUND' },
    { code: 'BUNDLE_SLOT_OPTION_NOT_FOUND' },
    // A product listing or its filter counts that reached the 5 s statement time limit (issue #3576).
    { code: 'CATALOG_LISTING_TIMED_OUT' },
    // Issue #624 (#86) — the category refusals, which were `VALIDATION_FAILED`.
    { code: 'CATEGORY_HAS_CHILDREN' },
    { code: 'CATEGORY_MOVE_CYCLE' },
    // Issue #2811 — a move that waited its 30 s for a categories file, or another move, holding the tree.
    { code: 'CATEGORY_TREE_BUSY' },
    { code: 'CATEGORY_SLUG_TAKEN' },
    // Feature 214 — the category URL keys: a Channel or Channel × language key another category
    // holds, and an unknown category on the routes that name one apart from the Global key's.
    { code: 'CATEGORY_NOT_FOUND' },
    { code: 'CATEGORY_URL_KEY_TAKEN' },
    // Feature 214, ruling OQ-4a — an admin key save over a URL redirects rule's source, until confirmed.
    { code: 'CATEGORY_URL_KEY_SHADOWS_REDIRECT' },
    // Feature 214 — a key write that waited its 30 s for a categories file holding the key namespace.
    { code: 'CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS' },
    // Feature 214 — a categories file that waited its 30 s for the key namespace, refused whole.
    { code: 'CATEGORIES_IMPORT_IN_PROGRESS' },
    // Feature 214 — a key write that waited its 5 s for the category row or a key lock another save holds.
    { code: 'CATEGORY_URL_KEY_WRITE_CONTENDED' },
    // Issue #3268 — a product key write or a join that waited its 5 s for another one.
    { code: 'PRODUCT_URL_KEYS_BUSY' },
    // Issue #1218 (#86) — a capability a stored content attribute holds off.
    { code: 'CONTENT_ATTRIBUTE_CAPABILITY_LOCKED' },
    { code: 'FIELD_IMMUTABLE' },
    { code: 'FIELD_NOT_AT_SCOPE' },
    { code: 'FILTER_NOT_ALLOWED' },
    { code: 'GALLERY_ITEM_NOT_FOUND' },
    { code: 'GALLERY_LABEL_ALREADY_TAKEN' },
    { code: 'GALLERY_LABEL_LIMIT_EXCEEDED' },
    { code: 'GLOBAL_ONLY_FIELD' },
    // Issue #624 (#86).
    { code: 'GROUPED_ITEM_ALREADY_EXISTS' },
    { code: 'GROUPED_ITEM_NOT_FOUND' },
    { code: 'INVALID_QUANTITY_RANGE' },
    { code: 'LINK_ALREADY_EXISTS' },
    { code: 'MAX_EXCEEDED' },
    { code: 'MIN_NOT_MET' },
    // Issue #624 (#86) — a minimum on a product type that takes none.
    { code: 'MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE' },
    { code: 'NESTED_COMPOSITE_NOT_ALLOWED' },
    { code: 'OPTION_ALREADY_EXISTS' },
    { code: 'PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY' },
    { code: 'PACKAGING_UNIT_MISMATCH' },
    { code: 'PACKAGING_UNIT_NAME_CONFLICT' },
    { code: 'PACKAGING_UNIT_NOT_FOUND' },
    { code: 'PACKAGING_UNIT_NOT_SUPPORTED_FOR_TYPE' },
    { code: 'PRICE_ORDERING_UNAVAILABLE' },
    { code: 'PRICE_RANGE_INVALID' },
    // Feature 160 (FR-043): a product or variant write naming an old price field.
    { code: 'PRICE_SET_IN_PRICE_BOOKS' },
    { code: 'PRODUCT_ARCHIVED' },
    { code: 'PRODUCT_BELOW_MINIMUM_QUANTITY' },
    { code: 'PRODUCT_VARIANT_NOT_FOUND' },
    { code: 'PRODUCT_VARIANT_REQUIRED' },
    { code: 'PRODUCT_DELETE_BLOCKED' },
    { code: 'PRODUCT_FEED_CONFIRMATION_REQUIRED' },
    { code: 'PRODUCT_FEED_DISABLED' },
    { code: 'PRODUCT_FEED_TAXONOMY_CONFLICT' },
    { code: 'PRODUCT_FEED_TEMPLATE_CONFLICT' },
    { code: 'PRODUCT_FEED_TEMPLATE_UNBOUND' },
    { code: 'PRODUCT_IN_STOCK' },
    { code: 'PRODUCT_LINK_NOT_FOUND' },
    { code: 'PRODUCT_NOT_FOUND' },
    { code: 'PRODUCT_NOT_IN_COMPARISON' },
    // Spec 202 (FR-059) — a bulk edit refusing to switch on a product on a governed sales channel.
    // Raised with `{ channelId, rule }` (`governedMemberChannel`) as `details`, which carries no
    // `code`, so no raise selects a token: the base sentence (with `{rule}`) is the one read.
    { code: 'PRODUCT_REACTIVATION_GOVERNED', tokens: [] },
    { code: 'PRODUCT_SAVED_VIEW_NAME_TAKEN' },
    // Issue #624 (#86) — a variant for a product that is not configurable is
    // refused under this code, its token choosing the sentence.
    { code: 'PRODUCT_TYPE_MISMATCH', tokens: ['variants_need_configurable'] },
    { code: 'PRODUCT_UNMANAGED_STOCK' },
    { code: 'SCOPE_INCOMPLETE' },
    // Feature 214 — `category`: a category key write naming an unknown channel or a language the
    // channel does not offer (the base sentence speaks of a product's channels).
    { code: 'SCOPE_INVALID', tokens: ['category'] },
    // Spec 220 — a refused canonical page of a product save names its reason.
    {
      code: 'SCOPED_VALUE_INVALID',
      tokens: [
        'canonical_malformed',
        'canonical_unsafe_path',
        'canonical_has_query',
        'canonical_protected_path',
        'canonical_too_long',
        'canonical_target_self',
        'canonical_target_missing',
      ],
    },
    { code: 'SELECTION_TOO_LARGE' },
    // Issue #624 (#86) — a grouped product naming itself as a child, and a
    // SKU rename onto a SKU a product or a variant holds (was `400
    // VALIDATION_FAILED` `sku_in_use`), take these codes with a token.
    { code: 'SELF_LINK_NOT_ALLOWED', tokens: ['grouped'] },
    { code: 'SKU_ALREADY_EXISTS', tokens: ['held_by_product', 'held_by_variant'] },
    { code: 'SKU_NOT_IN_ASSORTMENT' },
    { code: 'SYSTEM_ATTRIBUTE_SET_IMMUTABLE' },
    { code: 'TARGET_PRODUCT_NOT_FOUND' },
    { code: 'UNKNOWN_OPTION' },
    { code: 'URL_KEY_REDIRECT_TAKEOVER_REQUIRED' },
    // Issue #3268 — a product that cannot join a sales channel; without a token, a key write.
    { code: 'CHANNEL_LANGUAGE_URL_KEY_CONFLICTS' },
    { code: 'URL_KEY_TAKEN', tokens: ['joins_channel', 'joins_channel_former', 'joins_channel_hidden', 'moves_to_default', 'moves_to_default_former', 'moves_to_default_hidden'] },
    { code: 'URL_REDIRECT_NOT_FOUND' },
    { code: 'VARIANT_AXIS_MISSING' },
    { code: 'VARIANT_COMBINATION_EXISTS' },
  ],
  /**
   * **One entry, and it declares a requirement rather than a code** (D-221).
   *
   * `catalog:read` and `catalog:write` are core rows — `PERMISSION_CATALOGUE`
   * in `packages/contracts/src/admin.ts` declares both under
   * `module: 'catalog'` — so this module already owns them and this array adds
   * neither. What it adds is the field a core row cannot carry:
   * `PermissionCatalogueService#merge` seeds every core row with an **empty**
   * `requires` and never reads that field off a core entry, so a requirement
   * written in the contracts package would be silently dropped. The manifest
   * path is the designed one (D-175) and unions across declarers.
   *
   * The label is the core row's, repeated because the field is required and a
   * second spelling would be a second answer waiting to disagree. The merge
   * keeps the first label it was given, which is the core one, and adds
   * `catalog` to an owner set it is already in — so `/admin-roles` renders
   * exactly what it rendered before, plus the shortfall.
   *
   * **Why `catalog:write` requires `catalog:read`.** Since D-221 the product
   * create form is a route of its own on `catalog:write`
   * (`packages/modules/catalog/src/admin/index.ts`), and `ProductEditor`'s
   * loader fetches `/catalog/categories` and `/catalog/attribute-sets`
   * unconditionally — before any `isNew` branch — with the create path *using*
   * the second to select the new product's default attribute set. Both are
   * `requireAdmin('catalog:read')`. So a role holding the write code alone
   * opens the form and watches both mount fetches refuse; one
   * `requiredPermission` field cannot say two codes, and this is the field
   * D-175 added for exactly that.
   *
   * It is **advisory**: no upsert is refused, nothing at runtime reads it, and
   * it is not a lifecycle edge — it puts no module in `dependencies`. The role
   * editor renders it as a one-click shortfall, which is what makes the
   * incomplete role visible where it is created instead of at the gate.
   * The requirement is attached to the **code** and not to this screen, so
   * every holder of `catalog:write` is advised to add `catalog:read` —
   * including the holders of the gates other modules enforce with it. How many
   * of those there are is not written here, because a count copied into a
   * comment goes stale in the merge request that changes it (D-100); a grep for
   * `catalog:write` under the other modules' `src/backend` answers it. That
   * breadth was weighed and accepted as correct rather than as collateral: a
   * role that may edit the catalogue through any surface and cannot read it is
   * incomplete wherever it was granted.
   *
   * Issue #177 adds the shared pickers the editing screens embed: the product
   * gallery, the attachments and a category's main image choose from the
   * assets library (`assets.read`), and a product restricted to organizations
   * names them with the organization picker (`customers:read`).
   */
  permissions: [
    {
      code: 'catalog:write',
      label: 'Edit catalog',
      requires: ['catalog:read', 'assets.read', 'customers:read'],
    },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  actions: [
    {
      id: 'new-product',
      labelKey: 'actions.newProduct.label',
      descriptionKey: 'actions.newProduct.description',
      icon: 'Plus',
      targetRoute: '/catalog/products/new',
      requiredPermission: 'catalog:write',
      keywords: ['product', 'new', 'add', 'create'],
      keywordsKey: 'actions.newProduct.keywords',
      weight: 100,
    },
    // The three below arrive with feature 091's Phase 4 batch 15, by the route
    // batch 10 established: `AppShell.tsx` carried a hand-written
    // `PALETTE_ITEMS` row for each of these destinations, and a hand-written
    // palette row is a copy the server was never asked about — it went on
    // advertising the screen after an operator withdrew the module. Each is a
    // manifest action now, which is the surface the effective enabled-set
    // filters. The destinations, codes and keywords are the rows'; the labels
    // and descriptions are the six strings they rendered, moved out of
    // `_i18n`'s bundle into this module's own.
    {
      id: 'open-products',
      labelKey: 'actions.openProducts.label',
      descriptionKey: 'actions.openProducts.description',
      icon: 'Package',
      targetRoute: '/catalog/products',
      requiredPermission: 'catalog:read',
      // Feature 163 (R23, FR-042) — the scope controls and overview are part of the
      // product editor, which a palette route cannot open by id; these find it.
      keywords: [
        'products',
        'catalog',
        // An action carries at most ten keywords (`adminActionSchema`) and the
        // palette matches a substring of the joined keywords, so the English
        // phrases share entries: "scope", "visibility" and "channel" all find
        // the first.
        'scope visibility per channel',
        'publication window',
        // The Archive / Restore actions live on the product list and editor:
        // "archive" and "restore" find them, and the Polish words are under
        // `keywordsKey` (issue #573). "archived" is deliberately not here: it
        // names the archived list, which `open-archived-products` opens, and
        // this row's lower weight would rank it first (issue #501).
        'archive restore',
        // Feature 174 (FR-108) — the one scope switcher sets the editor's channel and language:
        // "language" and "translation" find it; the Polish words are under `keywordsKey`.
        'language translation',
      ],
      keywordsKey: 'actions.openProducts.keywords',
      weight: 200,
    },
    // Feature 163, owner decision PAL-1 = B (2026-10-26) — the product list's
    // Archived tab as a palette row of its own. A `targetRoute` takes no query
    // string, so it opens a dedicated route the admin layer declares before the
    // editor's `/catalog/products/:id`. Polish keywords are in the bundle, under
    // `keywordsKey` (issue #573).
    {
      id: 'open-archived-products',
      labelKey: 'actions.openArchivedProducts.label',
      descriptionKey: 'actions.openArchivedProducts.description',
      icon: 'Archive',
      targetRoute: '/catalog/products/archived',
      requiredPermission: 'catalog:read',
      keywords: ['archived', 'archive', 'restore', 'archived products'],
      keywordsKey: 'actions.openArchivedProducts.keywords',
      weight: 210,
    },
    {
      id: 'open-categories',
      labelKey: 'actions.openCategories.label',
      descriptionKey: 'actions.openCategories.description',
      icon: 'Boxes',
      targetRoute: '/catalog/categories',
      requiredPermission: 'catalog:read',
      keywords: ['category', 'categories', 'tree'],
      keywordsKey: 'actions.openCategories.keywords',
      weight: 300,
    },
    {
      id: 'open-attributes',
      labelKey: 'actions.openAttributes.label',
      descriptionKey: 'actions.openAttributes.description',
      icon: 'Tag',
      targetRoute: '/catalog/attributes',
      requiredPermission: 'catalog:read',
      keywords: ['attribute', 'attributes'],
      keywordsKey: 'actions.openAttributes.keywords',
      weight: 400,
    },
    // Issue #516 (Principle XVI): the three remaining sidebar screens were
    // reachable from the sidebar alone. Each opens on `catalog:read`, the code
    // its route and its list `GET` enforce; writes stay gated on the screen.
    {
      id: 'open-attribute-sets',
      labelKey: 'actions.openAttributeSets.label',
      descriptionKey: 'actions.openAttributeSets.description',
      icon: 'Tag',
      targetRoute: '/catalog/attribute-sets',
      requiredPermission: 'catalog:read',
      keywords: ['attribute set', 'attribute sets', 'attributes'],
      keywordsKey: 'actions.openAttributeSets.keywords',
      weight: 410,
    },
    {
      id: 'open-attachment-types',
      labelKey: 'actions.openAttachmentTypes.label',
      descriptionKey: 'actions.openAttachmentTypes.description',
      icon: 'FileText',
      targetRoute: '/catalog/attachment-types',
      requiredPermission: 'catalog:read',
      keywords: ['attachment', 'attachments', 'attachment type', 'certificate'],
      keywordsKey: 'actions.openAttachmentTypes.keywords',
      weight: 420,
    },
    {
      id: 'open-bulk-operations',
      labelKey: 'actions.openBulkOperations.label',
      descriptionKey: 'actions.openBulkOperations.description',
      icon: 'ListChecks',
      targetRoute: '/catalog/bulk-operations',
      requiredPermission: 'catalog:read',
      keywords: ['bulk', 'bulk edit', 'bulk actions', 'operations'],
      keywordsKey: 'actions.openBulkOperations.keywords',
      weight: 430,
    },
  ],
  /**
   * The eight Page Builder blocks this module owns — five in the CMS palette
   * and three in the e-mail one (feature 096, §7.1 and §7.2) — and the two
   * palette sections they sit in.
   *
   * `catalog` (CMS) is this module's own section: `cms` hand-writes it today
   * and owns no block in it. `content` (e-mail) is a **joining** declaration —
   * `transactional_emails` names that section and its nine blocks populate it,
   * these three have sat in it since they shipped, and they stay there. It
   * carries **no `weight` and no `visible`** on purpose: under
   * `contracts/block-definition.md` §1.1's total order a declaration that
   * states neither cannot take a presentation its author did not intend, so
   * `transactional_emails` keeps naming the section while this module is only
   * asking to be in it. `titleKey` stays required, and is this module's own
   * key, because the fold runs over the **present** modules: whichever
   * declaration survives has to be able to title the section on its own.
   *
   * The e-mail blocks declare `contexts: ['email']` and not
   * `['email', 'newsletter']`, which is what `emailComponent` writes into the
   * Puck config. They keep appearing in the newsletter palette regardless:
   * `filterConfigByContext` admits an `email` block into the `newsletter`
   * context by construction, and there is no newsletter section for a category
   * declaration to name.
   */
  blocks: [
    {
      name: 'catalog.ProductCard',
      translatable: [{ path: 'ctaLabel' }],
      labelKey: 'blocks.productCard.label',
      descriptionKey: 'blocks.productCard.description',
      category: 'catalog',
      contexts: ['cms'],
      fields: { productSlug: { type: 'text', label: 'Product slug' } },
      responsiveFields: ['maxWidthPx', 'imageHeightPx', 'margin', 'padding', 'border'],
      weight: 10,
    },
    {
      name: 'catalog.ProductGrid',
      // Feature 163 (T071, contracts/blocks.md): the header, the card link and the footer button.
      translatable: [
        { path: 'header.heading', format: 'tiptap' },
        { path: 'header.lead' },
        { path: 'header.button.label' },
        { path: 'ctaLabel' },
        { path: 'footerButton.label' },
      ],
      labelKey: 'blocks.productGrid.label',
      descriptionKey: 'blocks.productGrid.description',
      category: 'catalog',
      contexts: ['cms'],
      fields: {},
      responsiveFields: ['headingSize', 'headingSizePx', 'headingMaxWidth', 'headingMaxWidthPx', 'columns', 'gap', 'view', 'margin', 'padding', 'border', 'equalItemHeight', 'gapPx', 'headingWeight', 'leadSize', 'leadSizePx', 'headingLineHeight'],
      weight: 20,
    },
    {
      name: 'catalog.ProductSlider',
      // Feature 163 (T071, contracts/blocks.md): the header, the card link and the footer button.
      translatable: [
        { path: 'header.heading', format: 'tiptap' },
        { path: 'header.lead' },
        { path: 'header.button.label' },
        { path: 'ctaLabel' },
        { path: 'footerButton.label' },
      ],
      labelKey: 'blocks.productSlider.label',
      descriptionKey: 'blocks.productSlider.description',
      category: 'catalog',
      contexts: ['cms'],
      fields: {},
      responsiveFields: [
        'headingSize',
        'headingSizePx',
        'headingMaxWidth',
        'headingMaxWidthPx',
        'slidesPerView',
        'gap',
        'gapPx',
        'controlsPlacement',
        'controlsAlign',
        'margin',
        'padding',
        'border',
        'headingWeight', 'leadSize', 'leadSizePx',
        // R22I.
        'headingLineHeight',
      ],
      weight: 30,
    },
    {
      name: 'catalog.CategoryList',
      translatable: [],
      labelKey: 'blocks.categoryList.label',
      descriptionKey: 'blocks.categoryList.description',
      category: 'catalog',
      contexts: ['cms'],
      fields: {},
      responsiveFields: ['margin', 'padding', 'border'],
      weight: 40,
    },
    {
      name: 'catalog.CategoryGrid',
      translatable: [],
      labelKey: 'blocks.categoryGrid.label',
      descriptionKey: 'blocks.categoryGrid.description',
      category: 'catalog',
      contexts: ['cms'],
      fields: {},
      responsiveFields: ['columns', 'gap', 'margin', 'padding', 'border', 'equalItemHeight', 'gapPx'],
      weight: 50,
    },
    {
      name: 'catalog.EmailProductCard',
      labelKey: 'blocks.emailProductCard.label',
      descriptionKey: 'blocks.emailProductCard.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 70,
    },
    {
      name: 'catalog.EmailProductGrid',
      labelKey: 'blocks.emailProductGrid.label',
      descriptionKey: 'blocks.emailProductGrid.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 80,
    },
    {
      name: 'catalog.EmailCategoryGrid',
      labelKey: 'blocks.emailCategoryGrid.label',
      descriptionKey: 'blocks.emailCategoryGrid.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 90,
    },
  ],
  blockCategories: [
    { key: 'catalog', titleKey: 'blocks.category.catalog', contexts: ['cms'], weight: 40 },
    { key: 'content', titleKey: 'blocks.category.content', contexts: ['email'] },
  ],
  /**
   * `specs/193-admin-form-extensions/` FR-112 – FR-114 — the four Product writes a
   * command hook may take part in: the create, the global update (the admin
   * `PATCH`, the aggregate port's `update` and `setCustomFieldValues`), the
   * editor's scoped save and the integration's scoped import. The refs are `PRODUCT_HOOKABLE_ACTIONS` in
   * `@endora-commerce/contracts`, and each Command's tests hold it to its ref
   * with `expectHookableCommand`.
   *
   * None of the four is reversible. The bulk edit is the reversible write (its
   * undo is `product.bulk_update.undo`), and 176 §6 keeps hooks off it (FR-113):
   * neither its summary entry `product.bulk_update` nor the action each of its
   * product writes runs under, `product.bulk_update.item`, is declared, so a
   * `product.update` hook never sees a bulk edit (D-300.8,
   * `specs/193-admin-form-extensions/contracts/hookable-writers.md` §3.1).
   */
  /*
   * `specs/202-product-visibility-rules/` T049 (research R-11) adds every other Command that can
   * move a product's status (global, archive, or a channel-scoped status cell), hookable
   * `beforeCommit` with `ProductStatusHookData` (`CATALOG_HOOKABLE_ACTIONS`;
   * `hookable-status-writers.test.ts` holds the list). Three actions are in both lists, with one
   * declaration each — the registry refuses an action declared twice: their hook data is both
   * shapes at once.
   */
  hookableActions: [
    ...new Map(
      [...Object.values(PRODUCT_HOOKABLE_ACTIONS), ...Object.values(CATALOG_HOOKABLE_ACTIONS)].map((ref) => [
        ref.action,
        toHookableActionDeclaration(ref),
      ]),
    ).values(),
  ],
  // `specs/193-admin-form-extensions/` field-rules.md §2 (issue #2030) — the
  // rule-check-only writers of the product set: the bulk edit's per-product
  // write and its per-product channel status, the duplicate, the copy of scoped
  // values to channels and the URL key update. `product.scopes.update` is not
  // listed: `specs/202-product-visibility-rules/` T049 declares it hookable
  // (above), and the bulk edit's reversible channel status runs under
  // `product.bulk_update.scoped_status` instead (FR-113).
  ruleCheckActions: [
    'product.bulk_update.item',
    'product.bulk_update.scoped_status',
    'product.duplicate',
    'product.scoped_values.copy_to_channels',
    'product.url_keys.update',
  ],
  /**
   * `specs/193-admin-form-extensions/` WP-P1 (FR-120, R-23) — the product field
   * set: the backend registers its writers with `ctx.fieldSets` — the four
   * `PRODUCT_HOOKABLE_ACTIONS` and the scopes write `product.scopes.update`,
   * hookable (D-300.36, amended by `specs/202-product-visibility-rules/` T049),
   * and as rule-check-only writers the bulk edit's `product.bulk_update.item`
   * and `product.bulk_update.scoped_status`, the duplicate, the copy to other
   * channels and the URL-key write.
   */
  fieldSets: [PRODUCT_FIELD_SET],
  /**
   * WP-P2 (T111, D-300.37) — `product.edit`, listed from the merge request whose
   * editor first renders it through `DeclaredFormProvider`: the Details tab's
   * *Content* section. The other sections adopt one merge request at a time.
   */
  adminForms: [PRODUCT_FORMS.edit],

  /**
   * `specs/192-organization-merge/` T064 (`contracts/participant-dispositions.md`
   * §A) — product audience allow-lists, global and per channel, name the
   * survivor instead of the loser of an Organization merge (union), in the
   * `configuration` phase, through `catalog.product.merge_reassign`.
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'organization-audiences',
        // FR-047: a reference is also set in SQL, each site asking the freeze first.
        freeze: 'guarded',
        phase: 'configuration',
        references: [
          { entity: 'Product', property: 'allowedOrganizationIds', disposition: 'union' },
          { entity: 'ProductChannelScope', property: 'allowedOrganizationIds', disposition: 'union' },
        ],
      },
    ],
  },
});

/**
 * What this module offers the admin home dashboard's Recent Activity card —
 * feature 080, T042j / D-163.1.
 *
 * The **declaration** axis: eligibility, never a decision. Whether these rows
 * actually appear is the operator's, held in `catalog.recent_activity_visible`
 * and defaulting to visible, flipped on `/platform/modules` beside this
 * module's activation control.
 *
 * These six tokens were four entries in four hand-maintained host tables —
 * `RECENT_ACTIVITY_ACTIONS`, the `product.` prefix row of `PREFIX_TO_MODULE`,
 * the route's `module` enum and the admin's `ACTIVITY_RENDERING`. All four are
 * derived from this now, which is what lets a packaged module reach the card at
 * all (D-163: `RecentActivityModule` was a closed union of four core ids).
 *
 * `product.delete` is deliberately not here and was not in `ACTIVITY_RENDERING`
 * either: the allow-list carried it, the renderer did not, so it drew the
 * unknown-verb fallback. One declaration cannot hold that disagreement.
 */
export const recentActivity = defineModuleRecentActivity({
  entries: [
    { action: 'product.create', icon: 'Plus', labelKey: 'activity.verb.product.create' },
    { action: 'product.update', icon: 'Edit', labelKey: 'activity.verb.product.update' },
    { action: 'product.archive', icon: 'Archive', labelKey: 'activity.verb.product.archive' },
    { action: 'product.restore', icon: 'Box', labelKey: 'activity.verb.product.restore' },
    // Spec 202 (FR-059) and `specs/193-admin-form-extensions/` FR-113 — a bulk edit's Restore runs
    // as its own, unhookable Command; on the card it reads as the restore it is.
    { action: 'product.bulk_update.restore', icon: 'Box', labelKey: 'activity.verb.product.restore' },
    {
      action: 'product.bulk_update',
      icon: 'Edit',
      labelKey: 'activity.verb.product.bulk_update',
    },
  ],
});
