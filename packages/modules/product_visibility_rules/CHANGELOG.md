# @endora-commerce/mod-product-visibility-rules

## 0.117.0

### Patch Changes

- Updated dependencies [52ff837]
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [334a426]
- Updated dependencies [ed3136a]
- Updated dependencies [8bc3c27]
- Updated dependencies [5a0ebd4]
- Updated dependencies [cdb5750]
- Updated dependencies [c05a398]
- Updated dependencies [544f9ef]
- Updated dependencies [0192828]
- Updated dependencies [8f69932]
- Updated dependencies [ea3b990]
- Updated dependencies [5651d98]
- Updated dependencies [5beb916]
- Updated dependencies [3bee2d4]
- Updated dependencies [6da0df0]
- Updated dependencies [d992447]
- Updated dependencies [f4db2ce]
- Updated dependencies [f4db2ce]
- Updated dependencies [09e352b]
- Updated dependencies [71cb327]
- Updated dependencies [78b7002]
- Updated dependencies [9192f49]
- Updated dependencies [2d74e2e]
- Updated dependencies [e559439]
- Updated dependencies [1b36f88]
- Updated dependencies [f4db2ce]
- Updated dependencies [b76747f]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [3bf88ff]
- Updated dependencies [20ae0f3]
- Updated dependencies [a6cbea7]
- Updated dependencies [f4367cd]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [b1d363e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [9fa8af2]
- Updated dependencies [f160c0a]
- Updated dependencies [b65fdbf]
- Updated dependencies [e42de28]
- Updated dependencies [32cab32]
- Updated dependencies [058e1fd]
- Updated dependencies [00fed78]
- Updated dependencies [62074c4]
- Updated dependencies [5aa6ae0]
- Updated dependencies [e1ed942]
- Updated dependencies [5181a5a]
- Updated dependencies [bed8a2e]
- Updated dependencies [342e48a]
- Updated dependencies [77e1d33]
- Updated dependencies [52c8a1b]
- Updated dependencies [cd58730]
- Updated dependencies [c23145e]
- Updated dependencies [09527c1]
- Updated dependencies [572b331]
- Updated dependencies [dd80c03]
- Updated dependencies [02f3921]
- Updated dependencies [76c7bfd]
- Updated dependencies [4974914]
- Updated dependencies [faf4824]
- Updated dependencies [6f0a2f9]
- Updated dependencies [55d9e7d]
- Updated dependencies [738cd2a]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [c4331bf]
- Updated dependencies [1eb9eaf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [9af5fc7]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0

## 0.116.0

### Minor Changes

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` gains its Admin UI (`specs/202-product-visibility-rules/`): an `./admin` layer with the configuration screen at `/product-visibility` (visibility categories, the price book designated for each currency's catalogue price, each admin role's mapping — read-only without `product_visibility:manage` or for a caller who is not unrestricted) and the website rules screen at `/product-visibility/website-rules` (product rules; attaching a rule to a sales channel through a preview the administrator confirms; detaching), a sidebar entry under _Access_, and a second palette action `open-website-rules`. The module's description on `/platform/modules` now says that switching it on applies at once to unmapped quote-handling roles and that switching it off lifts every product restriction. `@endora-commerce/contracts` adds two read-only zones, `admin_users.roles.list.columns` and `admin_users.roles.editor.aside` (props `AdminRoleZoneProps { roleId }`), which `@endora-commerce/mod-admin-users`' role screen now mounts; the visibility module contributes each role's effect to both. `@endora-commerce/mod-catalog`'s product list shows a banner when the list answer carries `visibility` (a restricted role's category, or that a role with no category sees no products); with the module off the field is absent and nothing changes.

  `@endora-commerce/mod-admin-users` refuses the start of an impersonation to an administrator whose product visibility is restricted — their role is mapped to a visibility category, or fail-closed (`specs/202-product-visibility-rules/` FR-099, FR-100): `403 FORBIDDEN` with `details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' }`, asked after the caller's own checks and before any customer is looked up, naming no category. With `product_visibility_rules` absent, disabled or switched off nobody is refused. Sessions already running are not ended. `GET /api/v1/admin/me` answers `productVisibilityRestricted: true` for such an administrator and leaves the field out otherwise, so an Admin UI can disable the actions the server refuses; a failure to read it omits the field and never blocks sign-in.

  For implementers and compositions:

  - `ImpersonationPort` in `@endora-commerce/contracts` gains `assertMayStart({ adminUserId }): Promise<void>` — the same refusal alone, for a route that looks the target up itself. An implementation of the port outside `admin_users` must add it.
  - `ImpersonationService`'s constructor takes two new required parameters after `auditLog`: before, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog)`; now, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog, restriction, log)`, where `restriction` is an `AdminProductVisibilityRestriction` (`{ isRestricted(adminUserId): Promise<boolean> }`) and `log` the module logger. It also gains `assertMayStart(adminUserId)`.
  - `AdminModuleOptions` gains the required `productVisibilityRestriction: AdminProductVisibilityRestriction`. The module's own composition answers it from `adminProductVisibilityPort` through `createDegradingAdminProductVisibility` and `isRestrictedAdmin`; a composition that builds the module itself passes the same, never a constant.
  - `adminMeResponseSchema` in `@endora-commerce/contracts` gains `productVisibilityRestricted: z.literal(true).optional()`.

  For the product visibility rules (`product-visibility-rules`), `@endora-commerce/mod-orders`' **Create order** and `@endora-commerce/mod-quote-requests`' **Create quote request** and quote **Modify** show a line refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`: the server's sentence once (the order preview's polite status region, or the alert beside the actions, which drops it once no marked line would still be sent; any other refusal stays), and under each line the refusal names "Outside your visibility category. Remove this line to continue." (pl "Poza Twoją kategorią widoczności. Usuń pozycję, aby kontynuować.", `visibility.line.outside`) with an icon, tied to the line's field (`aria-invalid`, `aria-describedby`). After a refused save the focus moves to the first marked line, scrolled clear of the sticky action bar; a refused order preview moves nothing. Save and Create stay disabled while a marked line remains on the form, with the always-visible reason "Remove the marked lines to continue." (pl "Usuń oznaczone pozycje, aby kontynuować.", `visibility.refused.hint` in both modules) as the bar's note describing the button; **Modify**'s save cannot be started from elsewhere (the leave dialog) either. Removing the line (or, in **Modify**, choosing another product or setting its quantity to 0, which leaves it out of the request) lifts the mark; on **Create order** the next preview decides. The order preview's message — its failure or a refusal — is now said in a `role="status"` region mounted from the first render instead of an interrupting alert. Nothing else changes for an administrator the server does not refuse.

- f3c2d7c: A saved product rule can be read and its conditions edited (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules` adds `GET /api/v1/admin/product-visibility/product-rules/:id` (`product_visibility:read`; the rule's definition, version as `ETag`, and the sales channels it governs). `POST …/website-rules/previews` now honours `If-Match`: a preview of a rule that changed since the version read answers `409 VERSION_CONFLICT`. The website rules screen opens a saved rule in the rule editor: a rule that governs no channel saves directly; one that governs a channel changes only through a preview of each channel's joining and leaving products, confirmed by the administrator. Choice options show by their label in the admin's language. `@endora-commerce/contracts`: `productRuleAttributesResponseSchema` (new in this release) answers `options` as `Array<{ key, labelDefault, label }>` rather than option keys, and `productRuleDetailSchema` / `ProductRuleDetail` are added.
- f3c2d7c: Order and quote lines are checked against an administrator's visibility category (`specs/202-product-visibility-rules/`). `AdminProductVisibilityPort` in `@endora-commerce/contracts` gains `assertLinesInCategory(scope, lines)`, the one raise site of the new `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` (its `details` are `[{ path: 'items.<i>' }]`, one entry per refused line and nothing else), and `noFixedPrice(scope, productIds)`, the read behind the "no fixed price" marker; `createDegradingAdminProductVisibility` answers both and `checkLines` without the port for an absent module or a scope that narrows nothing. `@endora-commerce/mod-orders` refuses such a line on the admin create, preview, reorder and clone-to-quote before anything is written; the buyer's reorder and clone and the API-key order intake are unchanged. `@endora-commerce/mod-quote-requests` refuses it on the operator's create (before the business id is numbered) and on a modify for a new line or a line whose variant changes, through the admin route and `quoteRequestCommandPort` alike, and the share re-checks nothing. `quoteRequestCommandPort` now decides its caller as the first step of every method, before its input is parsed: an administrator — an impersonating one as the real administrator, never as the customer — is checked against their own category; an API key, a worker or another system context acts with the explicit system scope and is not checked; an administrator context with no administrator id fails; and a customer context that is not an impersonating administrator is refused `403 FORBIDDEN` (no `details`) for every method — create on behalf, line changes, approve, cancel, assign, send a document, custom fields — with nothing read or written, whatever the state of `product_visibility_rules`. A caller that used the port from a customer context must move that call to an administrator or system context. Both modules declare `adminProductVisibilityPort` `degrades-without`: with `product_visibility_rules` off nothing is checked. `@endora-commerce/contracts` adds `AdminLineCheckOperator` (`{ kind: 'system' }` or `{ kind: 'admin', adminUserId }`) and `lineCheckScope(shell, operator)`: a line check names the system scope explicitly and never infers it from a missing administrator id. An admin order route, an operator's reorder or clone-to-quote, or a `quoteRequestCommandPort` call made in an administrator's context without an administrator id fails rather than being checked as the system. For a restricted administrator the category refusal (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`) now comes before `404 PRODUCT_NOT_FOUND` and `409 PRODUCT_ARCHIVED` on the operator's quote create and modify and on the admin order create, so a missing, hidden or hidden archived product answers alike; those codes stay for products the administrator may see and for lines already on a quote. `OrderCreationAdminService.create` in `@endora-commerce/mod-orders` now requires `adminUserId: string` (no `null`). A composition that builds the modules' services itself passes the new required `productVisibility` option: `OrdersModuleOptions.productVisibility: OrderLineVisibility` (`commerceModule(options)`) and `QuoteRequestsModuleOptions.productVisibility: QuoteLineVisibility` (`quoteRequestsModule(options)`), each built over the `degrades-without` shell — leaving it out does not turn the check off, it fails to compile. `OrderReorderService.reorder` and `OrderCloneToQuoteService.clone` take a required `lineCheck` option — `{ kind: 'admin', adminUserId }`, `{ kind: 'system' }` or `{ kind: 'buyer' }` — that says whose lines are checked; `operatorAdminUserId` is removed, `notifyCustomer` no longer decides the check, and a clone with `actor: 'operator'` and the buyer's line check is refused.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` publishes `adminProductVisibilityPort` (`AdminProductVisibilityPort` in `@endora-commerce/contracts`, `specs/202-product-visibility-rules/`): `resolveScope(adminUserId)` per request — `unrestricted`, `no_category` or `restricted` to the conditions that can be met now (active currency, catalogue-price flags built for the designation that holds, designation in force) — `systemScope()`, `productPredicate` / `variantPredicate` (a `none` / `sql` / `deny` union; the SQL fragment uses `?` placeholders over the module's own tables and accepts only `"alias"."column"` identifiers), `filterVisible` and the live `checkLines` with `noFixedPrice`. Behind it, per currency, the catalogue-price flags: built whole by generation and swapped only when complete, refreshed per product from `price_lists.catalogue_prices_changed`, by the `product_visibility_rules.flags` queue with a two-minute drift poll on `price_lists`' change watermark and a nightly reconcile. A designation change asks for its currency's rebuild. The admin reads it narrows are each named in their own package's changeset of this release (`mod-catalog`, `mod-inventory`, `mod-price-lists`, `mod-import-export`).
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` serves its configuration API under `/api/v1/admin/product-visibility` (while the module is on; `specs/202-product-visibility-rules/`): `GET /overview` (currencies with their designation and its status, visibility categories, every admin role's effect — `unrestricted`, `mapped_unrestricted`, `mapped`, `unmappable_unrestricted`, `mapping_without_effect`, `sees_no_products` — with the `audit_logs_read` warning), `POST /categories`, `PATCH /categories/:id` and `DELETE /categories/:id` (`If-Match` on the version), `PUT /role-mappings/:roleId` (`{ target: { kind: 'category', categoryId } | { kind: 'unrestricted' } | null }`), `PUT` and `DELETE /designations/:currencyCode` and `GET /designations/:currencyCode/options`. Reads need the new permission `product_visibility:read`; writes need `product_visibility:manage` and a caller who sees every product. `platform_admin` and roles holding `*`, `product_visibility:manage`, `platform.modules.activate` or `admin_users:manage` are never mapped. Every write is one audited Command (`product_visibility.category.*`, `product_visibility.role_mapping.set`, `product_visibility.designation.*`). The command palette gains _Product visibility rules_. What a mapping narrows is named in each consuming package's changeset of this release.

  `@endora-commerce/contracts` adds `VISIBILITY_CATEGORY_IN_USE`, `ROLE_NOT_MAPPABLE` and `DESIGNATION_INVALID` to `ERROR_CODES`. `@endora-commerce/mod-audit-logs` labels `product_visibility.*` audit rows from that module's bundle.

  The overview also warns, per role, when a role mapped to a category or fail-closed holds `integrations:manage` or `customers:impersonate`, whose actions its users are refused while restricted — creating an API key and starting an impersonation (`specs/202-product-visibility-rules/` FR-103). `roles[].warnings` takes `integrations_manage` and `customers_impersonate` beside `audit_logs_read`, always in that order; the configuration screen shows each on the role's row in English and Polish. `@endora-commerce/contracts`' `productVisibilityRoleWarningSchema` widens from `['audit_logs_read']` to `['audit_logs_read', 'integrations_manage', 'customers_impersonate']`, and the union is exported as `ProductVisibilityRoleWarning`. A consumer with an exhaustive map or `switch` over the warning must add the two values: before, `{ audit_logs_read: … }`; now, `{ audit_logs_read: …, integrations_manage: …, customers_impersonate: … }`.

- f3c2d7c: New module `@endora-commerce/mod-product-visibility-rules` (`product_visibility_rules`, `specs/202-product-visibility-rules/`): limits which products an administrator role sees by the products' catalogue prices, and lets a sales channel's products follow a named product rule. This release ships its schema (configuration tables and the derived catalogue-price flag and website-rule tables, all platform-global) and its activation control `product_visibility_rules.module_enabled`, which defaults to **off** — installing it changes nothing.

  `@endora-commerce/contracts` exports the module's vocabulary and shapes from `product-visibility.ts` (`AdminProductVisibilityScope`, `VisibilityPredicate`, `AdminProductVisibilityPort`, `ProductRuleGovernancePort`, `ProductRuleDefinitionSchema`, the configuration API request and response schemas, `PRODUCT_VISIBILITY_SETTING_CODES`, `PRODUCT_VISIBILITY_PERMISSIONS`, `PRODUCT_VISIBILITY_ERROR_CODES`) and, from `price-lists.ts`, the catalogue reference price port type `CatalogueReferencePricePort`, `designationStatusSchema` / `DesignationStatus` and the event `price_lists.catalogue_prices_changed` (`CATALOGUE_PRICES_CHANGED_EVENT`, `CataloguePricesChangedEventSchema`). All additions; nothing existing changes.

- f961fae: `@endora-commerce/mod-product-visibility-rules` keeps website-rule membership passes exclusive past an idle-transaction timeout and a lost lock connection (`specs/202-product-visibility-rules/` FR-108). One migration adds `website_rule_pass_epochs`, one row seeded `(1, 0)`. The transaction holding the pass lock switches off its own `idle_in_transaction_session_timeout` (and `transaction_timeout` on PostgreSQL 17+) and shows in `pg_stat_activity` as `application_name = 'product_visibility_rules:website-rule-pass'`. Each pass bumps the epoch after taking the lock, and every membership batch reads it first: a pass whose lock lapsed mid-pass writes nothing more once a newer pass has taken over, logs a `warn` naming the job and both epochs, and is retried (an evaluation at the next poll, a snapshot apply or a reconcile after 15 s), so its work is not lost.

  For operators: no server setting needs changing. A pooler or proxy that ends idle transactions on its own (for example PgBouncer's `idle_transaction_timeout`) and monitoring that kills long idle-in-transaction sessions should exempt that connection or allow the longest pass; if the holder is ended, correctness holds, but the pass's work is repeated. Use a pooler in session or transaction mode, not statement mode.

  For implementers: `WebsiteRuleService.applyPreview(previewId, fence)`, `evaluateMarked(fence)` and `reconcileAll(fence)` take a required `WebsiteRulePassFence`, and `WebsiteRulePassLock.exclusive(work)` hands `work` that fence; `WebsiteRuleWork` follows. `WebsiteRulePassFencedError` is new.

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` registers a `beforeCommit` hook on every catalog status writer (`CATALOG_HOOKABLE_ACTIONS`, `specs/202-product-visibility-rules/`): a product that becomes active again — its global status to active or un-archived, or its channel status (scope level `channel`, never a per-language one) moving to active on a channel a website rule governs — leaves that channel in the same transaction, its admission is deleted and it is marked, so it is back only once the rule re-admits it (FR-092, SC-005). The first channel-status write after the product's admission is exempt and only sets `post_admission_status_seen` (FR-093). While the module is off the hook does not run.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` removes the website-rule attachment and admissions rows of a deleted sales channel through one Command with one audit entry (`specs/202-product-visibility-rules/` FR-070): `product_visibility.website_rule.sweep_deleted_channels`, recorded with no administrator, its `stateBefore` naming the swept channels, their rules and rule versions and the number of admissions removed. The sweep runs on `sales_channels.lifecycle_changed` and at the start of the hourly reconcile, as before; a sweep that removes nothing records nothing. `WebsiteRuleService.sweepDeletedChannels()` now runs on the Command Bus, so a caller needs a tenant context — the lifecycle subscriber and the reconcile worker already open a system scope; a direct caller wraps it in `enterSystemScope`. `@endora-commerce/contracts`: `PRODUCT_VISIBILITY_AUDIT_ACTIONS.WEBSITE_RULE_SWEEP_DELETED_CHANNELS` is added.
- f3c2d7c: The website rule (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules` saves named product rules (`POST|PATCH|DELETE /api/v1/admin/product-visibility/product-rules`; boolean and choice attributes that are neither channel- nor language-scoped, listed by `GET …/attributes`, and catalogue-price conditions) and lets one rule govern a sales channel's product membership. Attaching a rule, or changing an attached rule's definition, goes through a preview (`POST …/website-rules/previews`, polled with `GET …/previews/:id`): a job evaluates it over every product and stores the join / leave snapshot, only its creator can confirm it (`POST …/previews/:id/confirm`) within 15 minutes, and the apply job writes exactly that snapshot through the kernel's membership governor, attributed `website_rule:<ruleId>`. Inactive, archived and deleted products never join. `DELETE …/website-rules/attachments/:salesChannelId` detaches a rule and keeps the membership. The steady state re-evaluates products marked by catalogue events every 30 s, reconciles every governed channel hourly and at the window boundaries of a designated book. New error codes in `@endora-commerce/contracts`: `PRODUCT_RULE_ATTACHED`, `WEBSITE_RULE_PREVIEW_REQUIRED`, `WEBSITE_RULE_PREVIEW_LIMIT`, `WEBSITE_RULE_PREVIEW_STALE`, `CHANNEL_ALREADY_GOVERNED`, and the schemas `productRuleSchema`, `productRuleAttributesResponseSchema`, `websiteRulePreviewCreatedSchema` with `websiteRuleAuditSource`.
- f3c2d7c: The "no fixed price" marker of the product visibility rules (`product-visibility-rules`) reaches the admin API. An administrator restricted to a visibility category sees `noFixedPrice: true` on a product they see only because a "≥ 0" condition of their category is met at price 0 — no condition of the category is met with a price above 0. The field is additive and optional, and it is **absent** for every unrestricted administrator (their answers are unchanged byte for byte), with `product_visibility_rules` off or absent, and in every customer reply.

  - `@endora-commerce/mod-product-visibility-rules`: `adminProductVisibilityPort.noFixedPrice(scope, productIds)` now answers the marked products in one read of the catalogue-price flags at the generations the scope is narrowed by (in-force designations only); it was an empty set. It is empty for every scope that is not restricted, and for a category with no "≥ 0" condition.
  - `@endora-commerce/mod-catalog`: `GET /api/v1/admin/catalog/products` rows and `GET /api/v1/admin/catalog/products/:id` carry `noFixedPrice: true` on a marked product, read once per page. Variant rows, `batch-by-id` and the write answers do not carry it. The detail, like the list, is now sent `Cache-Control: private, no-store`.
  - `@endora-commerce/mod-quote-requests`: every admin answer of the full quote — `GET`, `POST` and `PATCH /api/v1/admin/quote-requests[/:id]`, `PATCH /api/v1/admin/quote-requests/:id/parties`, the share, approve, cancel and assign answers — carries `noFixedPrice: true` on a line whose product (or its variant) is marked for the requesting administrator, read live, whatever the line's agreed price. It never affects `QUOTE_INCOMPLETE` or the share. When the read fails after a write has committed (create, modify, parties change, share, approve, cancel, assign), the write answers the quote without the field instead of an error, and the failure is logged in full at error level; `GET` still fails. `RfqAdminServiceDeps` gains the required `log: PlatformLogger`: a composition that constructs `RfqAdminService` itself must pass one (before: `new RfqAdminService({ …, productVisibility })`; now: `new RfqAdminService({ …, productVisibility, log })`). `quoteRequestsModule(options)` passes `options.log`, or a console logger when it is absent, so the failure is never swallowed. `QuoteLineVisibility` gains `noFixedPriceLines(operator, lines)`; a composition that builds `quoteRequestsModule(options)` with its own `productVisibility` must implement it (one built with `createQuoteLineVisibility` already does). `QuoteRequestAdminCommandDeps.productVisibility` now asks only for `assertLinesInCategory`.
  - `@endora-commerce/contracts`: `quoteRequestItemSchema` gains the optional `noFixedPrice: true` (admin replies only), and `adminProductNoFixedPriceSchema` / `AdminProductNoFixedPrice` describe the field on the admin product row and detail.

  The Admin UI shows the marker. A restricted administrator sees the words "no fixed price" (pl "brak ustalonej ceny", `productBrowser.marker.noFixedPrice` in `@endora-commerce/mod-i18n`) as a neutral outline badge under a marked product in the product picker and the product browser of the quote screens, and on a quote line — **Create quote request** and the quote's overview and **Modify** — while the line has no agreed price above 0; typing a price above 0 hides it. On **Modify** a kept or split line follows its stored agreed price until the operator edits the field (the field opens with the customer's desired price, which is not agreed); an added or switched line follows the typed price. The badge carries a small decorative tag icon and a darker border, so it is not read as the _Inactive_ outline badge. The order create screen never shows it. An unrestricted administrator sees nothing new.

- f3c2d7c: The quick order on behalf of a customer answers for the administrator's visibility category (`product-visibility-rules`). Nothing changes for an unrestricted administrator, for the buyer's own quick order (also when an administrator impersonating the buyer uses it), or while `product_visibility_rules` is absent or off.

  - `@endora-commerce/mod-quick-order`: `POST /api/v1/admin/quick-order/build` checks every line, for both targets, before the customer's basket or a new quote request is asked. When any line is outside the administrator's category, the whole build is refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` and `details: [{ path: 'items.<i>' }]`, and nothing is written. A line naming a product or variant that does not exist is refused the same way for a restricted administrator. `POST /api/v1/admin/quick-order/import` answers a row whose product or variant the administrator cannot see — by its SKU or a variant SKU — exactly as an unknown SKU (`product_not_found`, counted as one); attribute columns are matched against the visible variants only, so columns naming a hidden variant answer as a combination no variant has (`variant_not_resolved`) and a hidden variant never makes a row ambiguous. The administrator is the request's; the visibility scope read is not caught, so a scope that cannot be read answers 5xx. The manifest declares `degrades-without` on `product_visibility_rules` (`adminProductVisibilityPort`). The "Quick order on behalf" screen shows the refusal once, marks the refused preview rows and keeps both builds disabled, with the reason beside them, until a new preview. The package gains the optional `lucide-react` peer dependency for the row mark's icon.
  - `@endora-commerce/mod-product-visibility-rules`: the documentation page (en and pl) lists the quick order on behalf of a customer among the admin surfaces: its import is narrowed, its build refused per line.

- f3c2d7c: The sales team's purchase paths of the product visibility rules (`product-visibility-rules`): a product that a sales channel's website rule alone leaves out of the channel stays purchasable through an accepted quote and the administrator's order paths, judged as if it were on the channel. Its publication window, its audience and its channel status still apply; a status set for one language of the channel does not count. Nothing changes while `product_visibility_rules` is off, or for a channel no rule governs.

  - `@endora-commerce/contracts`: `ProductAvailabilityScope` gains the optional `admitRuleExcluded?: true`. `CartWritePort.addItems` options gain `admitRuleExcluded?: true`, and `CreateForCustomerOptions` gains `admitRuleExcluded?: true`. All additive.
  - `@endora-commerce/mod-catalog`: `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` also answers the products that `productRuleGovernancePort.excludedOnlyByRule` names for that channel. Those products are re-judged without the membership clause, with the channel status (the channel cell, else the global status) in place of the per-language one. Without the flag, the answer is unchanged.
  - `@endora-commerce/mod-product-visibility-rules`: `productRuleGovernancePort.excludedOnlyByRule` now reads each product's stored channel status through `catalogProductReadPort.listChannelStatuses`. A product whose stored channel status is `inactive` stays `false`. A product with an `active` stored status, or with none, can answer `true`.
  - `@endora-commerce/mod-carts`: the cart view (`GET /api/v1/cart`) and submit-for-approval keep a line seeded from an accepted quote whose product only the rule leaves out, while the line is bound to the basket's own source quote. The line reads available and is judged on its minimums, and its `productSlug` is `null`, because the product page still answers 404. `addItems` passes `admitRuleExcluded` to its availability read.
  - `@endora-commerce/mod-orders`: placement and the checkout total preview keep such a line when it is bound to the basket's source quote, and only once that quote vouches for the basket. The quote is now vouched before the basket's products are read. Admin order create accepts such a product, and so do the admin preview (`POST /api/v1/admin/orders/preview`) and the admin clone to a quote request. The option stays internal to placement: `OrderPlaceOptions`, `OrderPlacementPort` and `orderCommandPort.place` do not carry it.
  - `@endora-commerce/mod-quote-requests`: `createForCustomer` honours `CreateForCustomerOptions.admitRuleExcluded` on its create path only. It is never read from `minimums: 'warn'`.

  The buyer's own add, listings, search, the product page, `POST /api/v1/cart/from-quote-request/:id`, the one-click buy and the API order intake answer as before.

### Patch Changes

- f3c2d7c: Admin UI fixes to the product visibility screens (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules`: a second sidebar entry, _Website rules_, after _Product visibility_ (same permission; absent while the module is off); threshold labels read "catalogue price above zero" and "has a catalogue price, including zero (“no fixed price”)"; a role mapping stays focusable while it saves, asks before a mapped role is left with no mapping, and says what the role now sees; the website-rule preview moves focus to Confirm when ready, says refusals in its live region, offers a new preview after about 75 s and retries once after a transport error; the rule editor starts with one condition and offers "Load the current version" after a conflict; only active currencies are offered in the category and rule dialogs; the configuration screen re-reads while catalogue prices are rebuilt, says when sales channels could not be loaded, and focuses the role row a role-editor link points at. `@endora-commerce/mod-catalog`: the product list's visibility banner names the category in one sentence, or says it without a name.
- f3c2d7c: `productVisibilityOverviewResponseSchema`: each role gains `handlesQuoteRequests: boolean` — the role holds `rfqs:handle` (`PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION`) as the platform resolves a permission, the code itself or the wildcard `*` (`specs/202-product-visibility-rules/` FR-024). Additive: a reader of the overview may ignore it. `@endora-commerce/mod-product-visibility-rules`: the configuration overview reports it, and removing a role's mapping asks first only for a role that handles quote requests, in definite words ("This role handles quote requests. Until it is mapped again it will see no products."); removing any other role's mapping applies at once.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the visibility category dialog is as wide as the rule editor and gives a condition's catalogue price threshold the rest of the row next to a narrow currency field, so the longer threshold option is no longer clipped. The module guide now says what an administrator without `sales_channels:read` sees and cannot do, and when a governed channel's products show on the storefront.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the product visibility screens no longer report an error to an administrator whose role may not read sales channels (no `sales_channels:read`). Both screens say once that channel names are hidden; a governed channel reads "Sales channel 1 (name hidden)" on the website rules screen and a designation's channel "Sales channel (name hidden)" on the configuration screen, never its id; the attach and designation dialogs offer no choice among hidden names and say why, and a price book on exactly one channel is designated on that channel. Any other failure to load the channels still shows "Sales channels could not be loaded." In the rule editor the price threshold takes the rest of the row next to a narrow currency field, so its longer option is no longer clipped.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules`' documentation page (en and pl) is now the operator and integrator guide (`specs/202-product-visibility-rules/`): the module ships off and nothing changes until it is switched on; configure it right after the first enable, because an unmapped role holding `rfqs:handle` sees no products from then; switching it off lifts every restriction and keeps the configuration; a role holding `*`, `product_visibility:manage`, `platform.modules.activate` or `admin_users:manage` is always unrestricted and cannot be mapped; catalogue price books, visibility categories, role mappings and the configuration API; website rules, what a governed channel refuses and what a connector needs (nothing); when each change takes effect; every admin surface that returns product data with its treatment — narrowed, absent, refused `403` or accepted — and why; the accepted oracles; and that order and quote lines are not checked against a category in this release.
- 530ef9e: Fixes to the product visibility rules (`specs/202-product-visibility-rules/`):

  - `@endora-commerce/mod-product-visibility-rules`: the website-rule worker runs its membership passes (`apply`, `evaluate`, `reconcile`) one at a time across processes, under a Postgres advisory lock. A pass that finds another running does not wait: an evaluation is skipped until the next 30 s poll, an apply or a reconcile is put back on the queue for 15 s. Each is logged at info. `startWebsiteRuleWorker` takes a required `lock` (`createWebsiteRulePassLock(emFactory, log)`), and `runWebsiteRuleJob` takes it as a sixth argument and answers `'ran' | 'skipped' | 'deferred'`. The steady-state evaluation no longer clears a product's mark when a flags generation swap or a flag refresh re-marked the product while the evaluation ran, so such a product no longer keeps a stale channel membership until the hourly reconcile.
  - `@endora-commerce/mod-price-lists` and `@endora-commerce/mod-inventory`: a composition that passes `productVisibility` without `resolveAdminUserId` is refused on the first admin request that needs the caller's product scope, as `@endora-commerce/mod-catalog` already refuses it, instead of answering with the system's unrestricted scope. The modules' own compositions pass both and are unaffected.
  - `@endora-commerce/mod-catalog`: a bulk edit's Restore (`product.bulk_update.restore`) shows on the dashboard's Recent Activity card again, as "restored product". The restricted bulk-operation list matches selections to products by primary key, and a bulk edit reads the requester's product visibility and a channel status's governance once per 25 products instead of once per product.

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the website rule's admissions ledger records the product's effective channel status at admission (`website_rule_admissions.admitted_channel_status`, migration `Migration20261130T111117ProductVisibilityRulesAdmittedChannelStatus`). The first channel-status write after admission is exempt from the reactivation hook only while it starts from that status, so a bulk channel status change in between (not hooked) no longer hands the product editor's next change to active the exemption: it evicts the product and the rule re-admits it. Rows admitted before this release read `null` and are never exempt.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): a website rule's apply and evaluation write a channel's joins and leaves per batch through the kernel's set-based membership writes, with the admissions ledger and the admitted channel status read once per batch instead of per product. Every product still gets its own membership audit row and event.
- f3c2d7c: Website rule fixes (`specs/202-product-visibility-rules/`). The evaluation poll reconciles every governed channel after the module was switched off or on — on either axis, however short the pause — and no longer after a mere worker stall: every process records a change of the module's presence it observes in a shared epoch (through `effectiveState.onPresenceInstalled`), and the poll reconciles when the epoch moved since its last such reconcile, storing it only once the reconcile succeeded. `governedChannels()` and the deleted-channel sweep resolve every attached channel in one read instead of one lookup per attachment, and a single channel's questions (`meetsRule`, `excludedOnlyByRule`) read that channel alone. `WebsiteRuleService.limits` is frozen at composition; `withLimits()` answers a sibling service with some limits replaced.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [7ee8d55]
- Updated dependencies [5831227]
- Updated dependencies [12847a1]
- Updated dependencies [9e65edd]
- Updated dependencies [e511c7a]
- Updated dependencies [e511c7a]
- Updated dependencies [abbf2c1]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [b1ee0f1]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [2c3993f]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
